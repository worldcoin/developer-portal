import { errorRequiredAttribute, errorResponse } from "@/api/helpers/errors";
import { getAPIServiceGraphqlClient } from "@/api/helpers/graphql";
import {
  generateRpIdString,
  resolveRpRegistration,
  RpRegistrationStatus,
} from "@/api/helpers/rp-utils";
import { validateRequestSchema } from "@/api/helpers/validate-request-schema";
import { BOT_PREVENTION_ACTION_PATTERN } from "@/lib/constants";
import { logger } from "@/lib/logger";
import { NextRequest, NextResponse } from "next/server";
import {
  isProtocolVersionBelowMinimum,
  schema,
  SessionProofRequest,
  UniquenessProofResponseV3,
  UniquenessProofResponseV4,
} from "./request-schema";
import {
  INTEGRITY_VERIFICATION_ERROR_CODE,
  verifyIntegrityBundle,
} from "./integrity-bundle";
import { handleSessionProofVerification } from "./session-proof/handler";
import { handleUniquenessProofVerification } from "./uniqueness-proof/handler";
import { SandboxVerifyDiagnostics } from "./sandbox-diagnostics";

const SELFIE_INTEGRITY_PARAM = "selfie_integrity";

type SelfieIntegrity = "required" | "optional";

/** Reads `selfie_integrity`; `null` means the value is invalid. */
function parseSelfieIntegrity(values: string[]): SelfieIntegrity | null {
  if (values.length === 0) {
    return "required";
  }
  if (values.length > 1) {
    return null;
  }
  return values[0] === "required" || values[0] === "optional"
    ? values[0]
    : null;
}

/**
 * POST /api/v4/verify/:id
 *
 * Verifies World ID 4.0 proofs. Supports both app_id and rp_id as the route parameter.
 * Only works for migrated apps (those with rp_registration).
 *
 * Query `selfie_integrity`: `required` (default) or `optional`. With `optional`,
 * a Self Check 4.0 response is accepted without a World App integrity bundle,
 * so its `sybil_score` is not attested. Bot Prevention actions always require
 * a v2 integrity bundle for Self Check 4.0.
 */
export async function POST(
  req: NextRequest,
  props: { params: Promise<{ app_id: string }> },
) {
  const diagnostics = new SandboxVerifyDiagnostics();
  const response = await verify(req, props, diagnostics);
  await diagnostics.finish(response);
  return response;
}

async function verify(
  req: NextRequest,
  props: { params: Promise<{ app_id: string }> },
  diagnostics: SandboxVerifyDiagnostics,
): Promise<NextResponse> {
  const params = await props.params;
  const routeId = params.app_id;

  if (!routeId) {
    return errorRequiredAttribute("app_id", req);
  }

  const selfieIntegrity = parseSelfieIntegrity(
    req.nextUrl.searchParams.getAll(SELFIE_INTEGRITY_PARAM),
  );
  if (!selfieIntegrity) {
    return errorResponse({
      statusCode: 400,
      code: "invalid_request",
      detail: `${SELFIE_INTEGRITY_PARAM} must be "required" or "optional".`,
      attribute: SELFIE_INTEGRITY_PARAM,
      req,
      app_id: routeId,
    });
  }

  let body;
  try {
    body = await req.json();
  } catch (error) {
    logger.warn("Invalid JSON in request body", {
      error,
      app_id: routeId,
    });

    return errorResponse({
      statusCode: 400,
      code: "invalid_request",
      detail: "Invalid JSON in request body",
      attribute: null,
      req,
      app_id: routeId,
    });
  }

  const { isValid, parsedParams, handleError } = await validateRequestSchema({
    schema,
    value: body,
  });

  if (!isValid) {
    return handleError(req);
  }

  // Only validated requests can safely be classified as Sandbox diagnostics.
  diagnostics.start(routeId, parsedParams);

  // `protocol_version` describes the proof that was supplied, not the
  // integration that asked for it, so a relying party forwarding an IDKit
  // result verbatim forwards whichever version the credential holder chose to
  // mint. `min_protocol_version` is the RP's own floor. It is enforced before
  // any verification work so a rejected downgrade costs no sequencer or RPC
  // call.
  if (
    parsedParams.min_protocol_version &&
    isProtocolVersionBelowMinimum(
      parsedParams.protocol_version,
      parsedParams.min_protocol_version,
    )
  ) {
    diagnostics.failGuard("protocol_version_guard");
    logger.warn("Rejected proof below the relying party's minimum protocol", {
      app_id: routeId,
      protocol_version: parsedParams.protocol_version,
      min_protocol_version: parsedParams.min_protocol_version,
    });

    return errorResponse({
      statusCode: 400,
      code: "protocol_version_not_allowed",
      detail: `This proof uses protocol version ${parsedParams.protocol_version}, but this request requires at least ${parsedParams.min_protocol_version}.`,
      attribute: "protocol_version",
      req,
      app_id: routeId,
    });
  }

  let client;
  try {
    diagnostics.mark("graphql_client");
    client = await getAPIServiceGraphqlClient();
  } catch (error) {
    logger.error("Failed to initialize GraphQL client", {
      error: error instanceof Error ? error.message : String(error),
      app_id: routeId,
    });

    return errorResponse({
      statusCode: 500,
      code: "internal_error",
      detail: "Internal server error.",
      attribute: null,
      req,
      app_id: routeId,
    });
  }

  try {
    // Resolve app_id/rp_id to rp_registration
    diagnostics.mark("rp_registration");
    const resolveResult = await resolveRpRegistration(client, routeId);

    if (!resolveResult.success) {
      if (resolveResult.error === "invalid_format") {
        return errorResponse({
          statusCode: 400,
          code: "invalid_request",
          detail:
            "Invalid ID format. Expected app_id (app_xxx) or rp_id (rp_xxx).",
          attribute: "app_id",
          req,
          app_id: routeId,
        });
      }
      // error === "not_found"
      return errorResponse({
        statusCode: 400,
        code: "app_not_migrated",
        detail:
          "This app has not been migrated to World ID 4.0. Please use the v2 verify endpoint.",
        attribute: null,
        req,
        app_id: routeId,
      });
    }

    const rpRegistration = resolveResult.registration;

    // Check if RP registration is active
    if (rpRegistration.status !== RpRegistrationStatus.Registered) {
      diagnostics.failGuard("rp_status_guard");
      return errorResponse({
        statusCode: 400,
        code: "rp_not_active",
        detail: "RP registration is not active.",
        attribute: null,
        req,
        app_id: routeId,
      });
    }

    // Validate app status
    const app = rpRegistration.app;
    if (
      app.status !== "active" ||
      app.is_archived ||
      app.deleted_at ||
      app.is_banned
    ) {
      diagnostics.failGuard("app_status_guard");
      return errorResponse({
        statusCode: 404,
        code: "not_found",
        detail: "App not found. App may be no longer active.",
        attribute: null,
        req,
        app_id: routeId,
      });
    }

    const rpId = rpRegistration.rp_id;
    const appId = rpRegistration.app_id;

    const verifierEnvironment =
      parsedParams.environment === "sandbox"
        ? "staging"
        : parsedParams.environment;

    const isBotPreventionAction = BOT_PREVENTION_ACTION_PATTERN.test(
      parsedParams.action ?? "",
    );
    const requiresSelfieCheckIntegrity =
      (selfieIntegrity === "required" || isBotPreventionAction) &&
      parsedParams.protocol_version === "4.0" &&
      (parsedParams.responses as Array<{ issuer_schema_id?: unknown }>).some(
        (response) => Number(response.issuer_schema_id) === 11,
      );

    if (
      requiresSelfieCheckIntegrity &&
      (!parsedParams.integrity_bundle ||
        parsedParams.integrity_bundle.version !== 2)
    ) {
      diagnostics.failGuard("selfie_integrity_requirement");
      return errorResponse({
        statusCode: 403,
        code: INTEGRITY_VERIFICATION_ERROR_CODE,
        detail:
          "Self Check 4.0 responses require an integrity bundle signed with version 2.",
        attribute: "integrity_bundle",
        req,
        app_id: appId,
      });
    }

    if (parsedParams.integrity_bundle) {
      diagnostics.mark("integrity_verification");
      // Sandbox shares the staging verifier, but has its own attestation issuer.
      const integrityResult = await verifyIntegrityBundle({
        environment: parsedParams.environment,
        integrityBundle: parsedParams.integrity_bundle,
        nonce: parsedParams.nonce!,
        protocolVersion: parsedParams.protocol_version as "3.0" | "4.0",
        responses: parsedParams.responses as
          | SessionProofRequest["responses"]
          | UniquenessProofResponseV3[]
          | UniquenessProofResponseV4[],
        rpId,
        legacyRpId:
          parsedParams.protocol_version === "3.0"
            ? generateRpIdString(appId)
            : undefined,
      });

      if (!integrityResult.success) {
        return errorResponse({
          statusCode: 403,
          code: INTEGRITY_VERIFICATION_ERROR_CODE,
          detail: "Integrity bundle verification failed.",
          attribute: "integrity_bundle",
          req,
          app_id: appId,
        });
      }
    }

    // A uniqueness proof can create a session; only session-only proofs use this handler.
    if (parsedParams.session_id && !parsedParams.action) {
      diagnostics.mark("session_verification");
      return await handleSessionProofVerification(rpId, appId, {
        session_id: parsedParams.session_id,
        nonce: parsedParams.nonce!,
        protocol_version: parsedParams.protocol_version,
        responses: parsedParams.responses as SessionProofRequest["responses"],
        environment: parsedParams.environment,
      });
    }

    // Handle uniqueness proofs
    diagnostics.mark("uniqueness_verification");
    return await handleUniquenessProofVerification(
      client,
      rpId,
      appId,
      {
        action: parsedParams.action!,
        session_id: parsedParams.session_id,
        action_description: parsedParams.action_description,
        nonce: parsedParams.nonce,
        protocol_version: parsedParams.protocol_version as "3.0" | "4.0",
        responses: parsedParams.responses as
          | UniquenessProofResponseV3[]
          | UniquenessProofResponseV4[],
        environment: parsedParams.environment,
      },
      req,
    );
  } catch (error) {
    logger.error("Unhandled error in v4/verify", {
      error: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
      app_id: routeId,
    });

    return errorResponse({
      statusCode: 500,
      code: "internal_error",
      detail: "Internal server error.",
      attribute: null,
      req,
      app_id: routeId,
    });
  }
}
