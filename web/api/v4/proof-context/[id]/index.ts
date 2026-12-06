import { errorResponse } from "@/api/helpers/errors";
import { getAPIServiceGraphqlClient } from "@/api/helpers/graphql";
import { parseRequestBody } from "@/api/helpers/parse-request-body";
import {
  resolveRpRegistration,
  RpRegistrationStatus,
} from "@/api/helpers/rp-utils";
import { corsHandler } from "@/api/helpers/utils";
import { validateRequestSchema } from "@/api/helpers/validate-request-schema";
import { getCDNImageUrl } from "@/lib/utils";
import { NextRequest, NextResponse } from "next/server";
import * as yup from "yup";
import { getSdk as getFetchActionV4Sdk } from "./graphql/fetch-action-v4.generated";
import { getSdk as getFetchAppMetadataSdk } from "./graphql/fetch-app-metadata.generated";

/**
 * Request body schema for v4 proof-context
 * - action: optional action identifier (not provided for session proofs)
 */
const schema = yup
  .object()
  .shape({
    action: yup.string().strict().optional(),
    environment: yup
      .string()
      .oneOf(["production", "staging"])
      .default("production"),
  })
  .noUnknown();

const corsMethods = ["POST", "OPTIONS"];

/**
 * Response type for v4 proof-context endpoint
 */
type ProofContextResponse = {
  app_id: string;
  rp_id: string;
  name: string;
  is_verified: boolean;
  verified_app_logo: string;
  unverified_app_logo: string;
  integration_url: string;
  action?: {
    action: string;
    description: string;
    environment: "staging" | "production";
  };
};

// Whitelist some partner demo apps, that are not verified but we want to show their logos
const APPS_TO_SHOW_UNVERIFIED_LOGO = [
  "app_staging_c8137371ceac59890774ccc932e11dcf",
  "app_staging_79640e8c674aedb3f5969a30f80ff6f9",
];

/**
 * V4 Proof Context Endpoint
 *
 * Fetches public metadata for an app & action for World ID 4.0.
 * Called by authenticators before rendering proof request modals.
 *
 * Key features:
 * - Accepts both app_id (app_xxx) and rp_id (rp_xxx) formats in URL
 * - Simplified request body (only action required)
 * - Returns app metadata (name, logo, verification status)
 * - Returns action environment ("staging" | "production")
 * - If action doesn't exist, returns synthetic action (not saved to DB)
 */
export async function POST(
  req: NextRequest,
  props: { params: Promise<{ id: string }> },
): Promise<
  NextResponse<
    | ProofContextResponse
    | { code: string; detail: string; attribute: string | null }
  >
> {
  const routeParams = await props.params;

  const parseResult = await parseRequestBody(req);
  if (!parseResult.isValid) {
    return corsHandler(parseResult.error, corsMethods);
  }

  const { isValid, parsedParams, handleError } = await validateRequestSchema({
    schema,
    value: parseResult.body,
  });

  if (!isValid) {
    return corsHandler(handleError(req), corsMethods);
  }

  const id = routeParams.id;
  const action = parsedParams.action;
  const environment = parsedParams.environment;

  if (!id) {
    return corsHandler(
      errorResponse({
        statusCode: 400,
        code: "invalid_request",
        detail: "App ID or RP ID is required.",
        attribute: "id",
        req,
      }),
      corsMethods,
    );
  }

  const client = await getAPIServiceGraphqlClient();

  // Resolve app_id/rp_id to rp_registration
  const resolveResult = await resolveRpRegistration(client, id);

  if (!resolveResult.success) {
    if (resolveResult.error === "invalid_format") {
      return corsHandler(
        errorResponse({
          statusCode: 400,
          code: "invalid_request",
          detail:
            "Invalid ID format. Expected app_id (app_xxx) or rp_id (rp_xxx).",
          attribute: "id",
          req,
        }),
        corsMethods,
      );
    }
    // error === "not_found"
    return corsHandler(
      errorResponse({
        statusCode: 400,
        code: "not_registered",
        detail: "This app has not been registered for World ID 4.0.",
        attribute: null,
        req,
      }),
      corsMethods,
    );
  }

  const rpRegistration = resolveResult.registration;

  // Check if RP registration is active
  if (rpRegistration.status !== RpRegistrationStatus.Registered) {
    return corsHandler(
      errorResponse({
        statusCode: 400,
        code: "rp_not_active",
        detail: `RP registration is not active. Current status: ${rpRegistration.status}`,
        attribute: null,
        req,
      }),
      corsMethods,
    );
  }

  // Validate app status
  const app = rpRegistration.app;
  if (
    app.status !== "active" ||
    app.is_archived ||
    app.deleted_at ||
    app.is_banned
  ) {
    return corsHandler(
      errorResponse({
        statusCode: 404,
        code: "not_found",
        detail: "App not found. App may be inactive or archived.",
        attribute: null,
        req,
      }),
      corsMethods,
    );
  }

  // Fetch app metadata for display
  const metadataResult = await getFetchAppMetadataSdk(client).FetchAppMetadata({
    app_id: rpRegistration.app_id,
  });
  const appMetadata = metadataResult.app_by_pk;

  const unverified_app_metadata = appMetadata?.app_metadata[0];
  const verified_app_metadata = appMetadata?.verified_app_metadata[0];

  // Build logo URL
  let logo_img_url = verified_app_metadata?.logo_img_url
    ? getCDNImageUrl(rpRegistration.app_id, verified_app_metadata.logo_img_url)
    : "";

  const unverified_logo_url = unverified_app_metadata?.logo_img_url
    ? getCDNImageUrl(
        rpRegistration.app_id,
        unverified_app_metadata?.logo_img_url,
        false,
      )
    : "";

  // If the app doesn't have a verified logo yet, but it's in our whitelist we want to show the unverified logo if it exists
  if (
    APPS_TO_SHOW_UNVERIFIED_LOGO.includes(rpRegistration.app_id) &&
    !logo_img_url &&
    unverified_logo_url
  ) {
    logo_img_url = unverified_logo_url;
  }

  // Build response
  const response: ProofContextResponse = {
    app_id: rpRegistration.app_id,
    rp_id: rpRegistration.rp_id,
    name: verified_app_metadata?.name ?? unverified_app_metadata?.name ?? "",
    is_verified: Boolean(verified_app_metadata),
    verified_app_logo: logo_img_url,
    unverified_app_logo: unverified_logo_url,
    integration_url:
      verified_app_metadata?.integration_url ??
      unverified_app_metadata?.integration_url ??
      "",
  };

  // Only fetch and include action if provided (not needed for session proofs)
  if (action) {
    const actionResult = await getFetchActionV4Sdk(client).FetchActionV4({
      rp_id: rpRegistration.rp_id,
      action,
      environment,
    });
    const existingAction = actionResult.action_v4[0];

    response.action = existingAction
      ? {
          action: existingAction.action,
          description: existingAction.description,
          environment: existingAction.environment as "staging" | "production",
        }
      : {
          // Synthetic action - not saved to DB, will be created in /verify endpoint
          action: action,
          description: "",
          environment,
        };
  }

  return corsHandler(NextResponse.json(response, { status: 200 }), corsMethods);
}

export async function OPTIONS(req: NextRequest) {
  return corsHandler(new NextResponse(null, { status: 204 }), corsMethods);
}
