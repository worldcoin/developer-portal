import { errorResponse, ErrorResponseBody } from "@/api/helpers/errors";
import { logPortalEvent } from "@/api/helpers/portal-events";
import { parseRpId } from "@/api/helpers/rp-utils";
import { logger } from "@/lib/logger";
import { captureEvent } from "@/services/posthogClient";
import { Nullifier } from "@worldcoin/idkit-server/nullifier";
import { GraphQLClient } from "graphql-request";
import { NextRequest, NextResponse } from "next/server";
import { getSdk as getCheckNullifierV4Sdk } from "../graphql/check-nullifier-v4.generated";
import { getSdk as getCreateActionV4Sdk } from "../graphql/create-action-v4.generated";
import { getSdk as getFetchActionV4Sdk } from "../graphql/fetch-action-v4.generated";
import { getSdk as getInsertNullifierV4Sdk } from "../graphql/insert-nullifier-v4.generated";
import {
  UniquenessProofResponseV3,
  UniquenessProofResponseV4,
} from "../request-schema";
import { processUniquenessProofV3 } from "./verify-v3";
import { processUniquenessProofV4 } from "./verify-v4";

// Unified result type for both v3 and v4
export interface UniquenessResult {
  identifier: string;
  success: boolean;
  nullifier?: Nullifier;
  code?: string;
  detail?: string;
  attribute?: string;
  // HTTP status of a verifier failure (not a rejection); never sent to clients.
  server_status?: number;
}

// Response types
type UniquenessProofSuccessResponse = {
  success: true;
  action: string;
  nullifier: string; // Hex format `0x` prefixed
  created_at?: string;
  environment: string;
  // The protocol the accepted proof was actually verified under. Only 4.0
  // binds `nonce` as a circuit public input, so a relying party that has
  // migrated must check this to reject a proof it cannot bind to a session.
  protocol_version: "3.0" | "4.0";
  results: Array<Omit<UniquenessResult, "nullifier"> & { nullifier?: string }>;
  message: string;
};

type UniquenessProofErrorResponse = {
  success: false;
  code: string;
  detail: string;
  results?: Array<Omit<UniquenessResult, "nullifier"> & { nullifier?: string }>;
};

type UniquenessProofResponse =
  | UniquenessProofSuccessResponse
  | UniquenessProofErrorResponse;

/**
 * Handle uniqueness proof verification flow.
 * Supports both v3 (cloud/sequencer) and v4 (on-chain) proofs.
 */
export async function handleUniquenessProofVerification(
  client: GraphQLClient,
  rpId: string,
  appId: string,
  parsedParams: {
    action: string;
    session_id?: string;
    action_description?: string;
    nonce?: string;
    protocol_version: "3.0" | "4.0";
    responses: UniquenessProofResponseV3[] | UniquenessProofResponseV4[];
    environment?: "production" | "staging" | "sandbox";
  },
  req: NextRequest,
): Promise<NextResponse<UniquenessProofResponse | ErrorResponseBody>> {
  // Resolve sandbox to staging for verifier/storage while preserving the
  // requested environment for API responses.
  const requestedEnvironment = parsedParams.environment ?? "production";
  const verificationEnvironment =
    requestedEnvironment === "sandbox" ? "staging" : requestedEnvironment;

  // Fetch existing action filtered by environment
  let existingActionV4 = null;

  if (parsedParams.action) {
    const existingActionResult = await getFetchActionV4Sdk(
      client,
    ).FetchActionV4({
      rp_id: rpId,
      action: parsedParams.action,
      environment: verificationEnvironment,
    });
    existingActionV4 = existingActionResult.action_v4[0] ?? null;
  }

  // Verify all proofs in parallel
  let verificationResults: UniquenessResult[] = [];

  const protocolVersion = parsedParams.protocol_version;
  if (protocolVersion === "3.0") {
    // World ID 3.0 proofs - verify via sequencer in parallel
    verificationResults = await processUniquenessProofV3(
      appId,
      parsedParams.action!,
      parsedParams.responses as UniquenessProofResponseV3[],
      verificationEnvironment === "staging",
    );
  } else {
    // Select verifier contract address based on environment
    const verifierAddress =
      verificationEnvironment === "staging"
        ? process.env.VERIFIER_CONTRACT_ADDRESS_STAGING
        : process.env.VERIFIER_CONTRACT_ADDRESS;

    if (!verifierAddress) {
      return NextResponse.json<UniquenessProofErrorResponse>(
        {
          success: false,
          code: "configuration_error",
          detail: `Verifier contract address not configured for ${verificationEnvironment} environment.`,
        },
        { status: 400 },
      );
    }

    // World ID 4.0 uniqueness proofs - verify via on-chain Verifier in parallel
    const numericRpId = parseRpId(rpId);
    verificationResults = await processUniquenessProofV4(
      numericRpId,
      parsedParams.nonce!,
      parsedParams.action!,
      parsedParams.responses as UniquenessProofResponseV4[],
      verifierAddress,
      parsedParams.session_id,
    );
  }

  // Find first successful result
  const responseResults = verificationResults.map(
    ({ nullifier, server_status: _serverStatus, ...result }) => ({
      ...result,
      ...(nullifier ? { nullifier: nullifier.toHex() } : {}),
    }),
  );
  const firstSuccess = verificationResults.find((r) => r.success);
  const anySuccess = Boolean(firstSuccess);

  // If no successful verifications, return 400 (5xx if a verifier failed) with all results
  if (!anySuccess) {
    const firstEnvironmentMismatch = verificationResults.find(
      (result) => result.code === "environment_mismatch",
    );
    // A mismatch is the definitive answer, so it is not reported as retryable.
    const serverStatus = firstEnvironmentMismatch
      ? undefined
      : verificationResults.find((r) => r.server_status)?.server_status;

    await captureEvent({
      event: "action_verify_v4_failed",
      distinctId: rpId,
      properties: {
        rp_id: rpId,
        app_id: appId,
        protocol_version: protocolVersion,
        results: responseResults,
      },
    });

    logger.warn("All proof verifications failed", {
      rp_id: rpId,
      app_id: appId,
      results: responseResults,
    });

    return NextResponse.json<UniquenessProofErrorResponse>(
      {
        success: false,
        code: firstEnvironmentMismatch
          ? "environment_mismatch"
          : "all_verifications_failed",
        detail: firstEnvironmentMismatch
          ? firstEnvironmentMismatch?.detail ||
            "The proof was generated for a different environment."
          : "All proof verifications failed.",
        results: responseResults,
      },
      { status: serverStatus ?? 400 },
    );
  }

  // Encode the verified number only at the API and GraphQL boundaries.
  const normalizedNullifier = firstSuccess!.nullifier!.toHex();
  const nullifierForStorage = firstSuccess!.nullifier!.toBigInt().toString();

  // At least one proof is valid - now handle action creation and nullifier

  // Use existing action or create new one for the resolved environment
  let actionV4 = existingActionV4;

  // If action doesn't exist, create it with the resolved environment
  if (!actionV4) {
    const createResult = await getCreateActionV4Sdk(client).CreateActionV4({
      rp_id: rpId,
      action: parsedParams.action!,
      // A valid user proof does not authorize configuring RP-owned metadata.
      // Keep dynamic actions, but let authenticated app management set the description.
      description: "",
      environment: verificationEnvironment,
    });

    actionV4 = createResult.insert_action_v4_one!;

    if (!actionV4) {
      return errorResponse({
        statusCode: 500,
        code: "internal_error",
        detail: "Failed to create action.",
        attribute: null,
        req,
        app_id: appId,
      });
    }

    logger.info("Created new action_v4", {
      actionId: actionV4.id,
      rpId,
      action: parsedParams.action,
    });
  }

  // Check if nullifier already exists
  const checkNullifierResult = await getCheckNullifierV4Sdk(
    client,
  ).CheckNullifierV4({
    nullifier: nullifierForStorage,
  });

  const existingNullifier = checkNullifierResult.nullifier_v4[0];

  if (existingNullifier) {
    // Nullifier already exists — skip saving and return success
    logger.info("Nullifier already exists, skipping save", {
      rpId,
      action: parsedParams.action,
      protocol_version: protocolVersion,
    });

    await captureEvent({
      event: "action_verify_v4_success",
      distinctId: rpId,
      properties: {
        rp_id: rpId,
        app_id: appId,
        action: parsedParams.action,
        environment: requestedEnvironment,
        nullifier_reused: true,
        protocol_version: protocolVersion,
      },
    });

    logPortalEvent({
      event: "action_verification",
      actor: "human",
      app_id: appId,
      action: parsedParams.action,
      metadata: {
        rp_id: rpId,
        environment: requestedEnvironment,
        nullifier_reused: true,
        protocol_version: protocolVersion,
      },
    });

    return NextResponse.json<UniquenessProofSuccessResponse>(
      {
        success: true,
        action: actionV4.action,
        nullifier: normalizedNullifier,
        created_at: existingNullifier.created_at,
        environment: requestedEnvironment,
        protocol_version: protocolVersion,
        results: responseResults,
        message: "Proof verified successfully (nullifier reuse)",
      },
      { status: 200 },
    );
  }

  // Save the new nullifier
  try {
    const insertResult = await getInsertNullifierV4Sdk(
      client,
    ).InsertNullifierV4({
      action_v4_id: actionV4.id,
      nullifier: nullifierForStorage,
      // The version whose verifier accepted this proof: the request's
      // protocol_version selects the verifier above, so it cannot mislabel a proof.
      protocol_version: protocolVersion,
    });

    if (!insertResult.insert_nullifier_v4_one) {
      return errorResponse({
        statusCode: 500,
        code: "internal_error",
        detail: "Failed to save nullifier.",
        attribute: null,
        req,
        app_id: appId,
      });
    }

    await captureEvent({
      event: "action_verify_v4_success",
      distinctId: rpId,
      properties: {
        rp_id: rpId,
        app_id: appId,
        action: parsedParams.action,
        environment: requestedEnvironment,
        nullifier_reused: false,
        protocol_version: protocolVersion,
      },
    });

    logPortalEvent({
      event: "action_verification",
      actor: "human",
      app_id: appId,
      action: parsedParams.action,
      metadata: {
        rp_id: rpId,
        environment: requestedEnvironment,
        nullifier_reused: false,
        protocol_version: protocolVersion,
      },
    });

    return NextResponse.json<UniquenessProofSuccessResponse>(
      {
        success: true,
        action: actionV4.action,
        nullifier: normalizedNullifier,
        created_at: insertResult.insert_nullifier_v4_one.created_at,
        environment: requestedEnvironment,
        protocol_version: protocolVersion,
        results: responseResults,
        message: "Proof verified successfully",
      },
      { status: 200 },
    );
  } catch (e: unknown) {
    const errorMessage = e instanceof Error ? e.message : String(e);

    // Race condition: another request inserted the same nullifier — treat as success
    if (errorMessage.includes("unique") || errorMessage.includes("duplicate")) {
      logPortalEvent({
        event: "action_verification",
        actor: "human",
        app_id: appId,
        action: parsedParams.action,
        metadata: {
          rp_id: rpId,
          environment: requestedEnvironment,
          nullifier_reused: true,
          protocol_version: protocolVersion,
        },
      });

      return NextResponse.json<UniquenessProofSuccessResponse>(
        {
          success: true,
          action: actionV4.action,
          nullifier: normalizedNullifier,
          environment: requestedEnvironment,
          protocol_version: protocolVersion,
          results: responseResults,
          message: "Proof verified successfully (nullifier reuse)",
        },
        { status: 200 },
      );
    }

    logger.error("Error inserting nullifier", { error: errorMessage, rpId });

    return NextResponse.json<UniquenessProofErrorResponse>(
      {
        success: false,
        code: "internal_error",
        detail: "Failed to save nullifier.",
      },
      { status: 500 },
    );
  }
}
