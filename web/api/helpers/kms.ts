import "server-only";

/**
 * Contains all functions for interacting with Amazon KMS
 */

import { logger } from "@/lib/logger";
import {
  DescribeKeyCommand,
  KMSClient,
  ScheduleKeyDeletionCommand,
} from "@aws-sdk/client-kms";

export const getKMSClient = async (region?: string) => {
  return new KMSClient({
    region: region ?? process.env.AWS_REGION_NAME,
  });
};

/**
 * Resolves a KMS key reference to a full ARN for cross-account access.
 *
 * - Full ARN (`arn:aws:kms:...`): returned as-is (new keys or already resolved)
 * - Bare key ID (UUID): if `KMS_LEGACY_ACCOUNT_ID` is set, constructs a full
 *   ARN pointing to the legacy account; otherwise returns as-is
 *
 * This enables a seamless migration period where the application runs in a new
 * AWS account but still uses KMS keys that remain in the old account.
 */
export function resolveKeyId(keyId: string, region?: string): string {
  if (keyId.startsWith("arn:")) {
    return keyId;
  }

  const legacyAccountId = process.env.KMS_LEGACY_ACCOUNT_ID;
  if (!legacyAccountId) {
    return keyId;
  }

  const resolvedRegion = region ?? process.env.AWS_REGION_NAME ?? "eu-west-1";
  return `arn:aws:kms:${resolvedRegion}:${legacyAccountId}:key/${keyId}`;
}

export const getKMSKeyStatus = async (client: KMSClient, keyId: string) => {
  try {
    const { KeyMetadata } = await client.send(
      new DescribeKeyCommand({
        KeyId: resolveKeyId(keyId),
      }),
    );
    return KeyMetadata?.Enabled;
  } catch (error) {
    logger.error("Error describing key.", { error });
  }
};

export const scheduleKeyDeletion = async (client: KMSClient, keyId: string) => {
  try {
    await client.send(
      new ScheduleKeyDeletionCommand({
        KeyId: resolveKeyId(keyId),
        PendingWindowInDays: 7, // Note: 7 is the minimum allowed value
      }),
    );
  } catch (error) {
    logger.error("Error scheduling key deletion:", { error });
  }
};
