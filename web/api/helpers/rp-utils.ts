import "server-only";

/**
 * Utilities for RP (Relying Party) operations.
 */

import { generateRpId, generateRpIdString } from "@/lib/rp";
import { RpRegistrationStatus } from "@/lib/rp-registration-status";
import crypto from "crypto";
import { keccak256, toUtf8Bytes } from "ethers";
import { GraphQLClient } from "graphql-request";
import { getSdk as getFetchRpRegistrationSdk } from "./graphql/fetch-rp-registration.generated";
import { resolveManagerAddress } from "./rp-manager";
import { USER_OP_MAX_VALIDITY_MS } from "./user-operation";

/**
 * Grace period on top of the UserOp validity window before an unsettled
 * operation is treated as dead. Mirrors the pending timeout the status endpoint
 * applies to registrations that never made it on-chain.
 */
export const PENDING_TIMEOUT_MS = 5 * 60 * 1000;

// =============================================================================
// Types
// =============================================================================

export { RpRegistrationStatus } from "@/lib/rp-registration-status";

// =============================================================================
// RP ID Utilities
// =============================================================================

export { generateRpId, generateRpIdString };

/** Generates a non-zero random uint64 in the protocol's transport format. */
export function generateRandomRpIdString(): `rp_${string}` {
  let hex: string;
  do {
    hex = crypto.randomBytes(8).toString("hex");
  } while (hex === "0000000000000000");

  return `rp_${hex}`;
}

export function isValidRpId(rpId: string): boolean {
  if (typeof rpId !== "string" || !rpId.startsWith("rp_")) {
    return false;
  }
  const hexPart = rpId.slice(3);
  return hexPart.length === 16 && /^[0-9a-f]+$/i.test(hexPart);
}

/**
 * Converts rp_id string back to numeric rpId for contract calls.
 */
export function parseRpId(rpIdString: string): bigint {
  const hexPart = rpIdString.slice(3);
  return BigInt("0x" + hexPart);
}

/**
 * Maps on-chain RP state to DB status.
 */
export function mapOnChainToDbStatus(
  initialized: boolean,
  active: boolean,
): RpRegistrationStatus {
  if (!initialized) {
    return RpRegistrationStatus.Pending;
  }
  return active
    ? RpRegistrationStatus.Registered
    : RpRegistrationStatus.Deactivated;
}

// =============================================================================
// Address Utilities
// =============================================================================

/** Normalizes an Ethereum address by adding 0x prefix if missing. */
export function normalizeAddress(address: string): string {
  if (address.startsWith("0x")) {
    return address;
  }
  return `0x${address}`;
}

/** The zero address. `isAddress` accepts it, but it is never a usable role. */
export const ZERO_ADDRESS = `0x${"0".repeat(40)}`;

/**
 * Whether an address is the zero address. A zero signer or manager is always a
 * mistake: the contract would accept it, but no one could then sign proof
 * requests (signer) or ever update the RP again (manager).
 */
export function isZeroAddress(address: string): boolean {
  return normalizeAddress(address).toLowerCase() === ZERO_ADDRESS;
}

function addressesEqual(a: string, b: string): boolean {
  return (
    normalizeAddress(a).toLowerCase() === normalizeAddress(b).toLowerCase()
  );
}

/**
 * How far an on-chain RP reading may be trusted as authoritative for the
 * Portal's stored registration.
 *
 * - `trusted`   — safe to adopt the on-chain status.
 * - `untrusted` — provably not ours; preserve the stored status.
 * - `unknown`   — cannot prove either way (we could not resolve our own manager
 *                 address). Preserve the stored status, but callers must NOT
 *                 treat this as a takeover: a KMS outage lands here, and
 *                 failing registrations on it would be a self-inflicted outage.
 */
export type OnChainTrust = "trusted" | "untrusted" | "unknown";

/** Resolve once per status request. Both registries use the same approved keys. */
export async function resolveExpectedRpKeys(registration: {
  mode: unknown;
  initial_manager_address?: string | null;
  initial_signer_address?: string | null;
  manager_kms_key_id?: string | null;
  signer_address?: string | null;
}) {
  if (registration.mode === "self_managed") {
    return {
      expectedManager: registration.initial_manager_address,
      expectedSigner: registration.initial_signer_address,
    };
  }

  // The KMS key may live outside the application's default AWS region.
  const expectedManager = registration.manager_kms_key_id
    ? await resolveManagerAddress(
        registration.manager_kms_key_id,
        process.env.RP_REGISTRY_KMS_REGION,
      )
    : null;
  return { expectedManager, expectedSigner: registration.signer_address };
}

/**
 * Decides whether an on-chain RP reading describes *our* registration.
 *
 * On-chain `register()` is permissionless and first-come. Legacy RP IDs are
 * also derived from public app IDs, so ownership has to be proven rather than
 * inferred from an initialized record.
 *
 * The **manager** is the root of that proof: it is the only role the contract
 * lets update an RP, and only the Portal can sign for its KMS manager key. The
 * signer alone is NOT sufficient — a Portal registration publishes its intended
 * signer in the (possibly failed) `register` calldata, so an attacker can
 * re-register the same rp_id with that same signer but their own manager. A
 * signer-only check would call that "ours" and promote the row to `registered`,
 * after which the attacker's manager calls `updateRp` to swap the signer in;
 * the later mismatch only *preserves* the already-`registered` status, so
 * proof-context would keep serving the app's verified branding over the
 * attacker's OPRF signer. Both roles must match.
 *
 * Self-managed RPs must match the approved pair on first adoption, even
 * when inactive. Once this registry has been bound, only its manager can
 * change the keys. Production and staging establish that trust independently.
 */
export function evaluateOnChainTrust({
  mode,
  currentStatus,
  onChainManager,
  onChainSigner,
  expectedSigner,
  expectedManager,
}: {
  mode: unknown;
  currentStatus: string | null;
  onChainManager: string;
  onChainSigner: string;
  expectedSigner: string | null | undefined;
  expectedManager: string | null | undefined;
}): OnChainTrust {
  if (mode === "self_managed") {
    if (
      currentStatus === RpRegistrationStatus.Registered ||
      currentStatus === RpRegistrationStatus.Deactivated
    ) {
      return "trusted";
    }

    // Legacy pending registrations have no approved addresses.
    if (!expectedManager || !expectedSigner) {
      return "unknown";
    }
  }

  if (!expectedManager) {
    return "unknown";
  }

  if (!addressesEqual(onChainManager, expectedManager)) {
    return "untrusted";
  }

  // A managed row always has a signer — register_rp requires one for managed
  // mode. If it is somehow absent, the manager match above already proved the
  // registration is ours.
  if (!expectedSigner) {
    return "trusted";
  }

  return addressesEqual(onChainSigner, expectedSigner)
    ? "trusted"
    : "untrusted";
}

/**
 * Whether a managed row that is initialized on-chain but not provably ours has to
 * be failed so it stops polling `pending` forever.
 *
 * A managed RP initialized on-chain by a manager/signer pair the Portal does not
 * own can never become a trusted `registered` — either a foreign party won the
 * permissionless `register()` for this rp_id, or a signer rotation never settled.
 * The "not initialized on-chain" timeout cannot catch it, because it IS
 * initialized. Only fail once the UserOp validity window has elapsed: before
 * that an in-flight rotation could still land, and failing early would cache
 * `failed` over what then becomes a trusted `registered`.
 *
 * `unknown` is normally excluded — it means we could not resolve our own manager
 * address, i.e. a KMS outage, which is not evidence of a takeover, and failing
 * healthy registrations because our own dependency is down turns a KMS blip into
 * a self-inflicted incident. The exception is a managed row with no
 * `manager_kms_key_id` at all: that is a durable data defect rather than an
 * outage (submitManagedRpRegistration deliberately keeps the claimed row when the
 * DB write after a successful on-chain submission throws), and such a row can
 * never resolve to `trusted`.
 *
 * Shared by `/api/v4/rp-status` and the MCP status tool deliberately. Those two
 * reconcile the same rows, and the original vulnerability here was two copies of
 * one rule drifting apart.
 */
export function shouldFailUntrustedRegistration({
  trust,
  dbStatus,
  mode,
  managerKmsKeyId,
  isInitializedOnChain,
  updatedAt,
  isAppDeleted,
}: {
  trust: OnChainTrust;
  dbStatus: RpRegistrationStatus | string | null;
  mode: unknown;
  managerKmsKeyId: string | null | undefined;
  isInitializedOnChain: boolean;
  /** `rp_registration.updated_at`; anything unparseable counts as too recent. */
  updatedAt: unknown;
  isAppDeleted: boolean;
}): { shouldFail: boolean; missingManagerKey: boolean } {
  const missingManagerKey =
    trust === "unknown" && mode === "managed" && !managerKmsKeyId;

  // A registration or rotation UserOp stays includable for
  // USER_OP_MAX_VALIDITY_MS, so an unsettled op is only provably dead once that
  // window plus the settlement margin has passed. Failing sooner races an op that
  // can still land. An unparseable timestamp yields NaN, and every comparison
  // against NaN is false, so the row is left alone — the safe direction.
  const updatedAgeMs =
    Date.now() -
    new Date(typeof updatedAt === "string" ? updatedAt : NaN).getTime();
  const isPastUserOpValidityWindow =
    updatedAgeMs > USER_OP_MAX_VALIDITY_MS + PENDING_TIMEOUT_MS;

  const shouldFail =
    !isAppDeleted &&
    isInitializedOnChain &&
    (trust === "untrusted" || missingManagerKey) &&
    dbStatus === RpRegistrationStatus.Pending &&
    isPastUserOpValidityWindow &&
    mode === "managed";

  return { shouldFail, missingManagerKey };
}

// =============================================================================
// Configuration
// =============================================================================

/** World Chain ID for RP Registry operations. */
export const WORLD_CHAIN_ID = 480;

/** WLD ERC-20 token address on World Chain. */
export const WLD_TOKEN_ADDRESS = "0x2cFc85d8E48F8EAB294be644d9E25C3030863003";

/** Required environment variables for RP Registry operations. */
export interface RpRegistryConfig {
  safeOwnerKmsKeyId: string;
  contractAddress: string;
  safeAddress: string;
  entryPointAddress: string;
  safe4337ModuleAddress: string;
  kmsRegion: string;
  /** EIP-712 domain separator (fixed once contract is deployed) */
  domainSeparator: string;
  /** UPDATE_RP_TYPEHASH constant from contract */
  updateRpTypehash: string;
  /** CredentialSchemaIssuerRegistry contract that pulls WLD from the Safe */
  credentialSchemaIssuerRegistryAddress: string;
}

/**
 * Validates and returns RP Registry configuration from environment variables.
 * Returns null if any required variable is missing.
 */
export function getRpRegistryConfig(): RpRegistryConfig | null {
  const config = {
    safeOwnerKmsKeyId: process.env.RP_REGISTRY_SAFE_OWNER_KMS_KEY_ID,
    contractAddress: process.env.RP_REGISTRY_CONTRACT_ADDRESS,
    safeAddress: process.env.RP_REGISTRY_SAFE_ADDRESS,
    entryPointAddress: process.env.RP_REGISTRY_ENTRYPOINT_ADDRESS,
    safe4337ModuleAddress: process.env.RP_REGISTRY_SAFE_4337_MODULE_ADDRESS,
    kmsRegion: process.env.RP_REGISTRY_KMS_REGION,
    domainSeparator: process.env.RP_REGISTRY_DOMAIN_SEPARATOR,
    updateRpTypehash: process.env.RP_REGISTRY_UPDATE_RP_TYPEHASH,
    credentialSchemaIssuerRegistryAddress:
      process.env.CREDENTIAL_SCHEMA_ISSUER_REGISTRY_ADDRESS,
  };

  if (Object.values(config).some((v) => !v)) {
    return null;
  }

  return config as RpRegistryConfig;
}

// =============================================================================
// Staging Configuration (for transaction duplication in production)
// =============================================================================

/**
 * Returns a full staging RpRegistryConfig by merging staging-specific env vars
 * (contract address, domain separator, typehash) with the primary config
 * (Safe, KMS, entry point).
 *
 * Returns null if either primary config or staging env vars are missing.
 */
export function getStagingRpRegistryConfig(): RpRegistryConfig | null {
  const primaryConfig = getRpRegistryConfig();
  if (!primaryConfig) {
    return null;
  }

  const stagingContractAddress =
    process.env.RP_REGISTRY_STAGING_CONTRACT_ADDRESS;
  const stagingDomainSeparator =
    process.env.RP_REGISTRY_STAGING_DOMAIN_SEPARATOR;
  const stagingUpdateRpTypehash =
    process.env.RP_REGISTRY_STAGING_UPDATE_RP_TYPEHASH;

  if (
    !stagingContractAddress ||
    !stagingDomainSeparator ||
    !stagingUpdateRpTypehash
  ) {
    return null;
  }

  return {
    ...primaryConfig,
    contractAddress: stagingContractAddress,
    domainSeparator: stagingDomainSeparator,
    updateRpTypehash: stagingUpdateRpTypehash,
  };
}

// =============================================================================
// RP Registration Resolution
// =============================================================================

/**
 * Resolved RP registration with app details.
 */
export interface ResolvedRpRegistration {
  rp_id: string;
  app_id: string;
  status: string;
  app: {
    id: string;
    status: string;
    is_archived: boolean;
    is_banned: boolean;
    deleted_at?: string | null;
    app_mode: string | null;
  };
}

/**
 * Result of resolving an app_id or rp_id to an RP registration.
 */
export type ResolveRpRegistrationResult =
  | { success: true; registration: ResolvedRpRegistration }
  | { success: false; error: "invalid_format" | "not_found" };

/**
 * Resolves an app_id (app_xxx) or rp_id (rp_xxx) to an RP registration.
 * Returns the registration with normalized app data, or an error if not found.
 */
export async function resolveRpRegistration(
  client: GraphQLClient,
  routeId: string,
): Promise<ResolveRpRegistrationResult> {
  let registration: ResolvedRpRegistration | null = null;

  if (isValidRpId(routeId)) {
    const response = await getFetchRpRegistrationSdk(
      client,
    ).FetchRpRegistrationByRpId({
      rp_id: routeId,
    });
    const reg = response.rp_registration[0];
    if (reg) {
      registration = {
        rp_id: reg.rp_id,
        app_id: reg.app_id,
        status: reg.status as string,
        app: {
          ...reg.app,
          app_mode: reg.app.app_metadata?.[0]?.app_mode ?? null,
        },
      };
    }
  } else if (routeId.startsWith("app_")) {
    const response = await getFetchRpRegistrationSdk(
      client,
    ).FetchRpRegistration({
      app_id: routeId,
    });
    const reg = response.rp_registration[0];
    if (reg) {
      registration = {
        rp_id: reg.rp_id,
        app_id: reg.app_id,
        status: reg.status as string,
        app: {
          ...reg.app,
          app_mode: reg.app.app_metadata?.[0]?.app_mode ?? null,
        },
      };
    }
  } else {
    return { success: false, error: "invalid_format" };
  }

  if (!registration) {
    return { success: false, error: "not_found" };
  }

  return { success: true, registration };
}
