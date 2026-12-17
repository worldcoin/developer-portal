import { Nullifier as StoredNullifier } from "@/graphql/graphql";
import { LegacyVerificationLevel } from "@/lib/idkit";
import { logger } from "@/lib/logger";
import { IInternalError } from "@/lib/types";
import { sequencerMapping } from "@/lib/utils";
import { Nullifier } from "@worldcoin/idkit-server/nullifier";
import { AbiCoder, toBeHex } from "ethers";
import * as yup from "yup";

// Default maximum root age in seconds (7 days)
const DEFAULT_MAX_ROOT_AGE = 60 * 60 * 24 * 7;
const PROVEKIT_VERIFY_TIMEOUT_MS = 10_000;

// Define the nested proof format type
type NestedProof = [
  [string, string],
  [[string, string], [string, string]],
  [string, string],
];

const KNOWN_ERROR_CODES_V2 = [
  // V2 API error mapping
  // errorId from v2 API -> code returned to client
  {
    errorId: "invalid_root",
    code: "invalid_merkle_root",
    detail:
      "The provided Merkle root is invalid. User appears to be unverified.",
  },
  {
    errorId: "root_too_old",
    code: "root_too_old",
    detail:
      "The provided merkle root is too old. Please generate a new proof and try again.",
  },
  {
    errorId: "decompressing_proof_error",
    code: "invalid_proof",
    detail:
      "The provided proof is invalid and it cannot be verified. Please check all inputs and try again.",
  },
  {
    errorId: "prover_error",
    code: "prover_error",
    detail:
      "The prover encountered an error while verifying the proof. Please try again.",
  },
  {
    errorId: "unsupported_tree_depth",
    code: "unsupported_tree_depth",
    detail:
      "The verifier does not support this ProveKit proof. Please try again later.",
  },
  {
    errorId: "overloaded",
    code: "service_unavailable",
    detail:
      "The verifier is temporarily unavailable. Please try again shortly.",
  },
];

export interface IInputParams {
  merkle_root: string;
  signal_hash: string;
  nullifier_hash: Nullifier;
  external_nullifier: string;
  proof: string;
  // Sent to the sequencer's v4 route, which verifies it alongside `proof`.
  provekit_proof?: string;
}

export interface IVerifyParams {
  is_staging: boolean;
  verification_level: LegacyVerificationLevel;
  max_age?: number;
  // Opt in to detecting proofs from the opposite environment.
  detect_environment_mismatch?: boolean;
}

/**
 * Define a Yup schema for the proof structure
 */
const proofSchema = yup
  .array()
  .length(3)
  .test("is-valid-proof-structure", "Invalid proof structure", (value) => {
    if (!value) return false;
    // Check first level [a, b]
    if (!Array.isArray(value[0]) || value[0].length !== 2) return false;
    // Check second level [[c, d], [e, f]]
    if (!Array.isArray(value[1]) || value[1].length !== 2) return false;
    if (!Array.isArray(value[1][0]) || value[1][0].length !== 2) return false;
    if (!Array.isArray(value[1][1]) || value[1][1].length !== 2) return false;
    // Check third level [g, h]
    return !(!Array.isArray(value[2]) || value[2].length !== 2);
  });

/**
 * Converts a flat Semaphore proof array to the nested format expected by the tests
 * @param flatProof The flat Semaphore proof array (8 elements)
 * @returns The nested proof format (3 elements)
 */
function convertToNestedFormat(flatProof: string[]): NestedProof {
  return [
    [flatProof[0], flatProof[1]],
    [
      [flatProof[2], flatProof[3]],
      [flatProof[4], flatProof[5]],
    ],
    [flatProof[6], flatProof[7]],
  ];
}

export function decodeProof(proof: string): NestedProof {
  // Handle the case where the proof might be a JSON string with escaped quotes
  let cleanedProof = proof;

  // If the proof contains escaped quotes, unescape them
  if (proof.includes('\\"')) {
    try {
      // Try to unescape the JSON string
      cleanedProof = JSON.parse(`"${proof.replace(/^"|"$/g, "")}"`);
    } catch (error) {
      logger.debug("Failed to unescape proof string", { error });
      // If unescaping fails, continue with the original proof
      cleanedProof = proof;
    }
  }

  // Check if the proof is a JSON-encoded nested array
  if (cleanedProof.startsWith("[") && cleanedProof.endsWith("]")) {
    try {
      // Try to parse the JSON
      const parsedProof = JSON.parse(cleanedProof) as any[];

      // Validate using the Yup schema
      if (proofSchema.isValidSync(parsedProof)) {
        return [
          [
            ensureHexString(parsedProof[0][0]),
            ensureHexString(parsedProof[0][1]),
          ],
          [
            [
              ensureHexString(parsedProof[1][0][0]),
              ensureHexString(parsedProof[1][0][1]),
            ],
            [
              ensureHexString(parsedProof[1][1][0]),
              ensureHexString(parsedProof[1][1][1]),
            ],
          ],
          [
            ensureHexString(parsedProof[2][0]),
            ensureHexString(parsedProof[2][1]),
          ],
        ];
      }
    } catch (error) {
      // Pass error.message, not the Error: logger.ts tags the active span as errored when data.error is an Error.
      logger.debug("Error processing JSON-encoded proof", {
        error: error instanceof Error ? error.message : String(error),
      });
      // If there's an error processing the JSON-encoded proof, fall through to try decoding it as ABI
    }
  }

  // If we couldn't parse it as a nested array JSON, try decoding it as an ABI-encoded proof
  try {
    const flatProof = decodeAbiEncodedProof(cleanedProof);
    return convertToNestedFormat(flatProof);
  } catch (error) {
    logger.warn("Error decoding ABI-encoded proof", {
      error: error instanceof Error ? error.message : String(error),
    });
    throw new Error("Invalid proof format");
  }
}

/**
 * Ensures a value is a hex string
 * @param value The value to convert to a hex string
 * @returns The hex string representation of the value
 */
function ensureHexString(value: any): string {
  if (typeof value === "string") {
    // If it's already a hex string, return it
    if (value.startsWith("0x")) {
      return value;
    }
    // If it's a string representation of a number, convert it to a hex string
    if (/^\d+$/.test(value)) {
      return toBeHex(BigInt(value));
    }
    return value;
  }
  // If it's a number or BigInt, convert it to a hex string
  return toBeHex(BigInt(value));
}

/**
 * Decodes an ABI-encoded proof
 * @param encodedProof The ABI-encoded proof
 * @returns The decoded proof array
 */
function decodeAbiEncodedProof(encodedProof: string): string[] {
  const binArray = AbiCoder.defaultAbiCoder().decode(
    ["uint256[8]"],
    encodedProof,
  )[0] as BigInt[];

  return binArray.map((item) => toBeHex(item as bigint));
}

/**
 * Decodes a parameter to a hex string
 * @param value The value to decode
 * @returns The decoded hex string
 */
export function decodeToHexString(value: string): string {
  const normalized = value.toLowerCase().trim().replace(/^0x/, "");

  return toBeHex(
    AbiCoder.defaultAbiCoder().decode(
      ["uint256"],
      `0x${normalized.padStart(64, "0")}`,
    )[0],
  );
}

/**
 * Parses and validates the inputs to verify a proof
 * @param body
 * @param res
 * @returns
 */
export const parseProofInputs = (params: IInputParams) => {
  let proof,
    nullifier_hash,
    external_nullifier,
    signal_hash,
    merkle_root = null;

  try {
    proof = decodeProof(params.proof);
  } catch {
    return {
      error: {
        message:
          "This attribute is improperly formatted. Expected either an ABI-encoded uint256[8] string or a JSON-encoded array string in the correct format.",
        code: "invalid_format",
        statusCode: 400,
        attribute: "proof",
      },
    };
  }

  if (!(params.nullifier_hash instanceof Nullifier)) {
    return {
      error: {
        message:
          "This attribute is improperly formatted. Expected a hex-encoded World ID field element.",
        code: "invalid_format",
        statusCode: 400,
        attribute: "nullifier_hash",
      },
    };
  }
  nullifier_hash = params.nullifier_hash;

  try {
    merkle_root = decodeToHexString(params.merkle_root);
  } catch (error) {
    logger.error("Error create merkle root", { error });
    return {
      error: {
        message:
          "This attribute is improperly formatted. Expected an ABI-encoded uint256.",
        code: "invalid_format",
        statusCode: 400,
        attribute: "merkle_root",
      },
    };
  }

  try {
    external_nullifier = decodeToHexString(params.external_nullifier);
  } catch (error) {
    logger.error("Error create external nullifier", { error });
    return {
      error: {
        message:
          "This attribute is improperly formatted. Expected an ABI-encoded uint256.",
        code: "invalid_format",
        statusCode: 400,
        attribute: "external_nullifier",
      },
    };
  }

  try {
    signal_hash = decodeToHexString(params.signal_hash);
  } catch (error) {
    logger.error("Error create signal hash", { error });
    return {
      error: {
        message:
          "This attribute is improperly formatted. Expected an ABI-encoded uint256 or a string.",
        code: "invalid_format",
        statusCode: 400,
        attribute: "signal",
      },
    };
  }

  return {
    params: {
      proof,
      nullifier_hash,
      external_nullifier,
      signal_hash,
      merkle_root,
    },
  };
};

/**
 * Checks whether the person can be verified for a particular action based on the max number of verifications
 */
export const canVerifyForAction = (
  nullifier: Pick<StoredNullifier, "uses" | "nullifier_hash"> | undefined,
  max_verifications_per_person: number,
): boolean => {
  if (!nullifier) {
    // Person has not verified before, can always verify for the first time
    return true;
  } else if (max_verifications_per_person <= 0) {
    // `0` or `-1` means unlimited verifications
    return true;
  }

  // Else, can only verify if the max number of verifications has not been met
  return nullifier.uses < max_verifications_per_person;
};

export const normalizeNullifierHash = (nullifierHash: string): string => {
  const normalized = nullifierHash.toLowerCase().trim().replace(/^0x/, "");

  return `0x${normalized}`;
};

/**
 * Canonicalizes a proof into a single deterministic string that depends only on
 * the eight field elements it carries, not on the wire encoding it arrived in.
 *
 * `decodeProof` intentionally accepts many byte-distinct encodings of the same
 * proof — ABI blob in either hex case or with trailing padding, nested JSON,
 * escaped JSON, decimal or zero-padded leaves, embedded whitespace — so
 * anything that identifies a proof (an anti-replay lock, a dedup key) must key
 * off this value. Keying off the raw request string instead gives one distinct
 * key per encoding, which defeats the check entirely.
 *
 * Throws when the proof cannot be decoded, or when a leaf is not a number or
 * does not fit in 32 bytes — all cases the sequencer would reject anyway, so
 * callers should surface them as an invalid-proof 400.
 */
export const canonicalizeProof = (proof: string): string =>
  decodeProof(proof)
    .flat(2)
    .map((leaf) => toBeHex(BigInt(leaf), 32))
    .join(",");

export const verifyProof = async (
  proofParams: IInputParams,
  verifyParams: IVerifyParams,
): Promise<{
  success?: true;
  status?: string;
  error?: IInternalError;
}> => {
  // Parse the inputs
  const parsed = parseProofInputs(proofParams);
  if (parsed.error || !parsed.params) {
    return { error: parsed.error };
  }

  const { params: parsedParams } = parsed;
  const provekitProof = proofParams.provekit_proof;
  const route =
    provekitProof === undefined
      ? "v2/semaphore-proof/verify"
      : "v4/semaphore-proof/verify";
  const signal =
    provekitProof === undefined
      ? undefined
      : AbortSignal.timeout(PROVEKIT_VERIFY_TIMEOUT_MS);

  const groth16Request = {
    root: parsedParams.merkle_root,
    nullifierHash: toBeHex(parsedParams.nullifier_hash.toBigInt()),
    externalNullifierHash: parsedParams.external_nullifier,
    signalHash: parsedParams.signal_hash,
    proof: parsedParams.proof,
    maxRootAgeSeconds: verifyParams.max_age ?? DEFAULT_MAX_ROOT_AGE,
  };
  const groth16Body = JSON.stringify(groth16Request);
  const body =
    provekitProof === undefined
      ? groth16Body
      : JSON.stringify({ ...groth16Request, provekitProof });

  const sequencerUrl =
    sequencerMapping[verifyParams.verification_level]?.[
      verifyParams.is_staging.toString()
    ];

  const response = await fetch(`${sequencerUrl}/${route}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body,
    signal,
  });

  if (!response.ok) {
    // The v4 route's 422 comes from body deserialization and has no JSON error body.
    if (provekitProof !== undefined && response.status === 422) {
      // Also what a portal/sequencer contract drift looks like, so keep it visible.
      logger.warn("Sequencer rejected the ProveKit request body", {
        upstream_status: response.status,
        verification_level: verifyParams.verification_level,
      });
      return {
        error: {
          message: "The provided ProveKit proof is improperly formatted.",
          code: "invalid_provekit_proof",
          statusCode: 400,
          attribute: "provekit_proof",
        },
      };
    }
    try {
      // V2 API returns JSON error responses
      const errorResponse = await response.json();

      // Check whether the root belongs to the opposite environment.
      if (
        verifyParams.detect_environment_mismatch &&
        errorResponse.errorId === "invalid_root"
      ) {
        const proofEnvironment = verifyParams.is_staging
          ? "production"
          : "staging";
        const oppositeSequencerUrl =
          sequencerMapping[verifyParams.verification_level]?.[
            (!verifyParams.is_staging).toString()
          ];

        // Groth16 alone tells which environment the root belongs to.
        try {
          const oppositeResponse = await fetch(
            `${oppositeSequencerUrl}/v2/semaphore-proof/verify`,
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
              },
              body: groth16Body,
              signal,
            },
          );

          if (
            oppositeResponse.ok &&
            (await oppositeResponse.json()).valid === true
          ) {
            return {
              error: {
                message: `This proof was generated for the ${proofEnvironment} environment, but this request uses ${verifyParams.is_staging ? "staging" : "production"}. Set environment to \"${proofEnvironment}\" or generate a new ${verifyParams.is_staging ? "staging" : "production"} proof.`,
                code: "environment_mismatch",
                statusCode: 400,
                attribute: "environment",
              },
            };
          }
        } catch (error) {
          // A diagnostic lookup must not replace the original verifier error.
          logger.warn(
            "Unable to check proof against the opposite environment",
            {
              error,
              verificationLevel: verifyParams.verification_level,
            },
          );
        }
      }

      const knownError = KNOWN_ERROR_CODES_V2.find(
        ({ errorId }) => errorId === errorResponse.errorId,
      );
      const isServerError =
        provekitProof !== undefined && response.status >= 500;
      return {
        error: {
          message:
            knownError?.detail ||
            errorResponse.errorMessage ||
            `We couldn't verify the provided proof (error code ${errorResponse.errorId}).`,
          code:
            knownError?.code ||
            (isServerError ? "internal_error" : "invalid_proof"),
          statusCode: isServerError ? response.status : 400,
          attribute: null,
        },
      };
    } catch {
      return {
        error: {
          message: "There was an internal issue verifying this proof.",
          code: "internal_error",
          statusCode: 500,
        },
      };
    }
  }

  // V2 API returns { valid: boolean }
  try {
    const result = await response.json();
    if (result.valid === true) {
      return { success: true };
    } else {
      return {
        error: {
          message: "The provided proof is invalid.",
          code: "invalid_proof",
          statusCode: 400,
          attribute: null,
        },
      };
    }
  } catch {
    return {
      error: {
        message:
          "There was an internal issue processing the verification response.",
        code: "internal_error",
        statusCode: 500,
      },
    };
  }
};
