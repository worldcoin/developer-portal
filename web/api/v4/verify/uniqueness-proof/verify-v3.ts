import { verifyProof } from "@/api/helpers/verify";
import { generateExternalNullifier } from "@/lib/hashing";
import { LegacyVerificationLevel } from "@/lib/idkit";
import { logger } from "@/lib/logger";
import ddTrace from "dd-trace";
import { UniquenessProofResponseV3 } from "../request-schema";
import { UniquenessResult } from "./handler";

/**
 * Processes World ID 3.0 uniqueness proofs by verifying them via the sequencer (cloud-based).
 * Verifies proofs in parallel and returns results for each response item.
 */
export async function processUniquenessProofV3(
  appId: string,
  action: string,
  responses: UniquenessProofResponseV3[],
  isStaging: boolean,
): Promise<UniquenessResult[]> {
  const externalNullifier = generateExternalNullifier(appId, action).digest;
  const provekitEnabled = process.env.PROVEKIT_VERIFY_ENABLED === "true";

  const results = await Promise.all(
    responses.map(async (item): Promise<UniquenessResult> => {
      const provekitProof = provekitEnabled ? item.provekit_proof : undefined;
      try {
        const { error, success } = await verifyProof(
          {
            signal_hash: item.signal_hash,
            proof: item.proof,
            provekit_proof: provekitProof,
            merkle_root: item.merkle_root,
            nullifier_hash: item.nullifier,
            external_nullifier: externalNullifier,
          },
          {
            is_staging: isStaging,
            detect_environment_mismatch: true,
            // identifier uses VerificationLevel values (legacy term for credential type)
            verification_level: item.identifier as LegacyVerificationLevel,
            max_age: item.max_age,
          },
        );

        if (error || !success) {
          const serverStatus =
            provekitProof !== undefined && (error?.statusCode ?? 400) >= 500
              ? error?.statusCode
              : undefined;
          if (serverStatus) {
            logger.error("Sequencer failed to verify ProveKit proof", {
              appId,
              identifier: item.identifier,
              upstream_status: serverStatus,
              code: error?.code,
            });
          }
          return {
            identifier: item.identifier,
            success: false,
            // Defaulting to "generic_error" for backwards compatibility.
            code: error?.code || "generic_error",
            detail:
              error?.message || "There was an error verifying this proof.",
            attribute: error?.attribute || undefined,
            server_status: serverStatus,
          };
        }

        return {
          identifier: item.identifier,
          success: true,
          nullifier: item.nullifier,
        };
      } catch (e: unknown) {
        const errorMessage = e instanceof Error ? e.message : String(e);
        const code =
          e instanceof Error && e.name === "TimeoutError"
            ? "sequencer_timeout"
            : "verification_error";
        logger.error("Error verifying v3 proof", {
          error: errorMessage,
          appId,
          identifier: item.identifier,
          code,
          provekit: provekitProof !== undefined,
        });
        return {
          identifier: item.identifier,
          success: false,
          code,
          detail: errorMessage,
          attribute: undefined,
          server_status: provekitProof !== undefined ? 500 : undefined,
        };
      }
    }),
  );

  results.forEach((result, i) => {
    if (responses[i].provekit_proof !== undefined) {
      recordProvekit(provekitEnabled, result);
    }
  });

  return results;
}

function recordProvekit(enabled: boolean, result: UniquenessResult): void {
  let outcome = "skipped";
  if (enabled) {
    outcome = result.success
      ? "valid"
      : result.server_status
        ? "server_error"
        : "rejected";
  }
  ddTrace.dogstatsd.increment("developer_portal.verify.provekit", 1, {
    outcome,
    code: result.code ?? "valid",
  });
}
