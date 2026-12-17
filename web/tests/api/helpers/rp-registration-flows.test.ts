import { retryRpRegistration } from "@/api/helpers/rp-retry";
import {
  allocateRpRegistration,
  submitManagedRpDeactivation,
  submitManagedRpRegistration,
  submitManagedSignerRotation,
} from "@/api/helpers/rp-registration-flows";
import { scheduleKeyDeletion } from "@/api/helpers/kms";
import { createManagerKey, getEthAddressFromKMS } from "@/api/helpers/kms-eth";
import { generateRpId } from "@/lib/rp";

// #region Mocks
const GetRpRegistration = jest.fn();
jest.mock(
  "@/api/hasura/rotate-signer-key/graphql/get-rp-registration.generated",
  () => ({ getSdk: () => ({ GetRpRegistration }) }),
);

const GetRpRegistrationForRetry = jest.fn();
jest.mock(
  "@/api/hasura/rp-retry/graphql/get-rp-registration.generated",
  () => ({ getSdk: () => ({ GetRpRegistrationForRetry }) }),
);

const ClaimRpRegistration = jest.fn();
jest.mock(
  "@/api/hasura/register-rp/graphql/claim-rp-registration.generated",
  () => ({ getSdk: () => ({ ClaimRpRegistration }) }),
);

const DeleteRpRegistration = jest.fn();
jest.mock(
  "@/api/hasura/register-rp/graphql/delete-rp-registration.generated",
  () => ({ getSdk: () => ({ DeleteRpRegistration }) }),
);

const PrepareRpRegistration = jest.fn();
jest.mock(
  "@/api/hasura/register-rp/graphql/prepare-rp-registration.generated",
  () => ({ getSdk: () => ({ PrepareRpRegistration }) }),
);

const UpdateRpRegistration = jest.fn();
jest.mock(
  "@/api/hasura/register-rp/graphql/update-rp-registration.generated",
  () => ({ getSdk: () => ({ UpdateRpRegistration }) }),
);

const VerifyManagerKeySchema = jest.fn();
jest.mock(
  "@/api/hasura/register-rp/graphql/verify-manager-key-schema.generated",
  () => ({ getSdk: () => ({ VerifyManagerKeySchema }) }),
);

const ClaimToggleSlot = jest.fn();
jest.mock(
  "@/api/hasura/toggle-rp-active/graphql/claim-toggle-slot.generated",
  () => ({ getSdk: () => ({ ClaimToggleSlot }) }),
);

const ResetStalePendingRp = jest.fn();
jest.mock(
  "@/api/hasura/toggle-rp-active/graphql/reset-stale-pending-rp.generated",
  () => ({ getSdk: () => ({ ResetStalePendingRp }) }),
);

const RevertToggleStatus = jest.fn();
jest.mock(
  "@/api/hasura/toggle-rp-active/graphql/revert-toggle-status.generated",
  () => ({ getSdk: () => ({ RevertToggleStatus }) }),
);

const UpdateToggleResult = jest.fn();
jest.mock(
  "@/api/hasura/toggle-rp-active/graphql/update-toggle-result.generated",
  () => ({ getSdk: () => ({ UpdateToggleResult }) }),
);

const UpdateRpStatus = jest.fn();
jest.mock(
  "@/api/v4/rp-status/[rp_id]/graphql/update-rp-status.generated",
  () => ({
    getSdk: () => ({ UpdateRpStatus }),
  }),
);

const UpdateStagingStatus = jest.fn();
jest.mock(
  "@/api/v4/rp-status/[rp_id]/graphql/update-staging-status.generated",
  () => ({
    getSdk: () => ({ UpdateStagingStatus }),
  }),
);

// Rotation slot mutation — only needed to confirm it is NOT reached by the
// app-state guard.
const ClaimRotationSlot = jest.fn();
jest.mock(
  "@/api/hasura/rotate-signer-key/graphql/claim-rotation-slot.generated",
  () => ({ getSdk: () => ({ ClaimRotationSlot }) }),
);

const RevertRotationStatus = jest.fn();
jest.mock(
  "@/api/hasura/rotate-signer-key/graphql/revert-rotation-status.generated",
  () => ({ getSdk: () => ({ RevertRotationStatus }) }),
);

const getRpFromContractMock = jest.fn();
jest.mock("@/api/helpers/temporal-rpc", () => ({
  getRpFromContract: (...args: unknown[]) => getRpFromContractMock(...args),
}));

const submitToggleRpActiveTransactionMock = jest.fn();
const submitRegisterRpTransactionMock = jest.fn();
jest.mock("@/api/helpers/rp-transactions", () => ({
  submitToggleRpActiveTransaction: (...args: unknown[]) =>
    submitToggleRpActiveTransactionMock(...args),
  submitRegisterRpTransaction: (...args: unknown[]) =>
    submitRegisterRpTransactionMock(...args),
  submitRotateSignerTransaction: jest.fn(),
}));

jest.mock("@/api/helpers/kms", () => ({
  getKMSClient: jest.fn().mockResolvedValue({}),
  scheduleKeyDeletion: jest.fn(),
}));

jest.mock("@/api/helpers/kms-eth", () => ({
  createManagerKey: jest.fn(),
  getEthAddressFromKMS: jest.fn(),
}));

const mockGetRpRegistryConfig = jest.fn();
const mockGetStagingRpRegistryConfig = jest.fn();
const mockGenerateRandomRpIdString = jest.fn();
jest.mock("@/api/helpers/rp-utils", () => {
  const actual = jest.requireActual("@/api/helpers/rp-utils");
  return {
    ...actual,
    getRpRegistryConfig: () => mockGetRpRegistryConfig(),
    getStagingRpRegistryConfig: () => mockGetStagingRpRegistryConfig(),
    generateRandomRpIdString: () => mockGenerateRandomRpIdString(),
  };
});

jest.mock("@/lib/logger", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
// #endregion

// #region Test Data
const clientRequestMock = jest.fn();
const client = { request: clientRequestMock } as never;
const appId = "app_00000000000000000000000000000001";
const rpId = "rp_0123456789abcdef";
const numericRpId = 0x0123456789abcdefn;

const makeRegistration = (overrides: Record<string, unknown> = {}) => ({
  rp_id: rpId,
  app_id: appId,
  mode: "managed",
  status: "registered",
  signer_address: "0x1111111111111111111111111111111111111111",
  manager_kms_key_id: "kms-key-123",
  is_unique_manager_key: true,
  operation_hash: null,
  staging_status: null,
  // Stale by default; pending-specific tests override to a fresh timestamp.
  updated_at: "2020-01-01T00:00:00.000Z",
  app: {
    team_id: "team_00000000000000000000000000000001",
    deleted_at: null,
    status: "active",
    is_archived: false,
  },
  ...overrides,
});

const signerAddress = "0x1111111111111111111111111111111111111111";
const managerAddress = "0x2222222222222222222222222222222222222222";
const sharedManagerKeyArn =
  "arn:aws:kms:eu-west-1:000000000000:key/shared-manager";
const sharedManagerOnChainAddress =
  "0x3333333333333333333333333333333333333333";
const dedicatedManagerKeyId = "dedicated-kms-key";

beforeEach(async () => {
  jest.clearAllMocks();
  GetRpRegistrationForRetry.mockReset();
  await global.RedisClient?.flushall();
  clientRequestMock.mockResolvedValue({
    update_rp_registration: {
      affected_rows: 1,
      returning: [{ updated_at: "2026-09-30T12:00:00Z" }],
    },
  });
  // Non-production by default so the staging mirror is out of scope; the
  // staging suite opts in explicitly.
  process.env.NEXT_PUBLIC_APP_ENV = "test";
  process.env.RP_REGISTRY_CONTRACT_ADDRESS = "0xcontract";
  delete process.env.RP_REGISTRY_STAGING_CONTRACT_ADDRESS;
  delete process.env.RP_REGISTRY_MANAGER_KMS_KEY_ID;
  delete process.env.ENABLE_SHARED_KEY_RP_REGISTRATION;
  mockGetRpRegistryConfig.mockReturnValue({
    contractAddress: "0xcontract",
    kmsRegion: "us-east-1",
  });
  mockGetStagingRpRegistryConfig.mockReturnValue(null);
  GetRpRegistration.mockResolvedValue({
    rp_registration: [makeRegistration()],
  });
  getRpFromContractMock.mockResolvedValue({
    initialized: true,
    active: true,
    signer: "0x1111111111111111111111111111111111111111",
    manager: "0x4444444444444444444444444444444444444444",
  });
  ClaimToggleSlot.mockResolvedValue({
    update_rp_registration: { affected_rows: 1 },
  });
  ResetStalePendingRp.mockResolvedValue({
    update_rp_registration: { affected_rows: 1 },
  });
  submitToggleRpActiveTransactionMock.mockResolvedValue("0xophash");
  UpdateToggleResult.mockResolvedValue({
    update_rp_registration_by_pk: { rp_id: rpId },
  });
  UpdateRpStatus.mockResolvedValue({
    update_rp_registration_by_pk: { rp_id: rpId },
  });
  UpdateStagingStatus.mockResolvedValue({
    update_rp_registration_by_pk: { rp_id: rpId },
  });
  ClaimRpRegistration.mockResolvedValue({
    insert_rp_registration_one: { rp_id: rpId },
  });
  mockGenerateRandomRpIdString.mockReturnValue(rpId);
  DeleteRpRegistration.mockResolvedValue({
    delete_rp_registration: { affected_rows: 1 },
  });
  PrepareRpRegistration.mockResolvedValue({
    update_rp_registration: { affected_rows: 1 },
  });
  UpdateRpRegistration.mockResolvedValue({
    update_rp_registration_by_pk: { rp_id: rpId },
  });
  VerifyManagerKeySchema.mockResolvedValue({
    rp_registration_by_pk: { rp_id: rpId, is_unique_manager_key: false },
  });
  submitRegisterRpTransactionMock.mockResolvedValue("0xregophash");
  (createManagerKey as jest.Mock).mockResolvedValue({
    keyId: dedicatedManagerKeyId,
    address: managerAddress,
    createdAt: new Date(),
  });
  (getEthAddressFromKMS as jest.Mock).mockResolvedValue(managerAddress);
});

// #region submitManagedRpRegistration
describe("submitManagedRpRegistration", () => {
  const registrationArgs = {
    client,
    appId,
    signerAddress,
    appName: "Test App",
    isStaging: false,
  };

  // A first-time registration means the rp_id is still free on-chain. The
  // top-level default models an already-registered RP for the rotation and
  // deactivation suites, which the allocation collision check would reject.
  beforeEach(() => {
    getRpFromContractMock.mockResolvedValue({
      initialized: false,
      active: false,
      manager: `0x${"0".repeat(40)}`,
      signer: `0x${"0".repeat(40)}`,
    });
  });

  it("persists the shared manager key without creating a dedicated key", async () => {
    process.env.ENABLE_SHARED_KEY_RP_REGISTRATION = "true";
    process.env.RP_REGISTRY_MANAGER_KMS_KEY_ID = sharedManagerKeyArn;

    const res = await submitManagedRpRegistration(registrationArgs);

    expect(res).toMatchObject({
      ok: true,
      managerAddress,
      operationHash: "0xregophash",
      status: "pending",
    });
    // The registry's own KMS region is passed through, so a bare key ID expands
    // to an ARN in the region the key actually lives in — and so this address
    // matches the one resolveManagerAddress derives for the trust check.
    expect(getEthAddressFromKMS).toHaveBeenCalledWith(
      expect.anything(),
      sharedManagerKeyArn,
      "us-east-1",
    );
    expect(createManagerKey).not.toHaveBeenCalled();
    expect(UpdateRpRegistration).toHaveBeenCalledWith({
      rp_id: expect.stringMatching(/^rp_/),
      manager_kms_key_id: sharedManagerKeyArn,
      is_unique_manager_key: false,
      operation_hash: "0xregophash",
      staging_operation_hash: null,
      staging_status: null,
    });
    expect(PrepareRpRegistration).toHaveBeenCalledWith({
      rp_id: rpId,
      app_id: appId,
      manager_kms_key_id: sharedManagerKeyArn,
      is_unique_manager_key: false,
    });
    expect(PrepareRpRegistration.mock.invocationCallOrder[0]).toBeLessThan(
      submitRegisterRpTransactionMock.mock.invocationCallOrder[0],
    );
    expect(scheduleKeyDeletion).not.toHaveBeenCalled();
  });

  it("does not schedule shared key deletion when registration submission fails", async () => {
    process.env.ENABLE_SHARED_KEY_RP_REGISTRATION = "true";
    process.env.RP_REGISTRY_MANAGER_KMS_KEY_ID = sharedManagerKeyArn;
    submitRegisterRpTransactionMock.mockRejectedValue(new Error("boom"));

    const res = await submitManagedRpRegistration(registrationArgs);

    expect(res).toEqual({
      ok: false,
      code: "submission_error",
      detail: "Failed to submit registration transaction.",
      retainedRegistration: { rpIdString: rpId },
    });
    expect(scheduleKeyDeletion).not.toHaveBeenCalled();
    expect(DeleteRpRegistration).not.toHaveBeenCalled();
    expect(PrepareRpRegistration).toHaveBeenCalledWith(
      expect.objectContaining({ manager_kms_key_id: sharedManagerKeyArn }),
    );
  });

  it("aborts before any KMS or on-chain work when is_unique_manager_key is missing", async () => {
    VerifyManagerKeySchema.mockRejectedValue(
      new Error("field 'is_unique_manager_key' not found in type"),
    );

    const res = await submitManagedRpRegistration(registrationArgs);

    expect(res).toEqual({
      ok: false,
      code: "db_error",
      detail: "Registration schema is not ready.",
    });
    expect(DeleteRpRegistration).toHaveBeenCalledWith({
      rp_id: expect.stringMatching(/^rp_/),
      app_id: appId,
    });
    expect(createManagerKey).not.toHaveBeenCalled();
    expect(getEthAddressFromKMS).not.toHaveBeenCalled();
    expect(submitRegisterRpTransactionMock).not.toHaveBeenCalled();
  });

  it("returns kms_error when shared mode is enabled but the shared key ARN is missing", async () => {
    process.env.ENABLE_SHARED_KEY_RP_REGISTRATION = "true";
    delete process.env.RP_REGISTRY_MANAGER_KMS_KEY_ID;

    const res = await submitManagedRpRegistration(registrationArgs);

    expect(res).toEqual({
      ok: false,
      code: "kms_error",
      detail: "Shared manager key is not configured.",
    });
    expect(DeleteRpRegistration).toHaveBeenCalledWith({
      rp_id: expect.stringMatching(/^rp_/),
      app_id: appId,
    });
    expect(createManagerKey).not.toHaveBeenCalled();
    expect(submitRegisterRpTransactionMock).not.toHaveBeenCalled();
  });

  it("returns kms_error and releases the slot when dedicated key creation fails", async () => {
    (createManagerKey as jest.Mock).mockResolvedValue(undefined);

    const res = await submitManagedRpRegistration(registrationArgs);

    expect(res).toEqual({
      ok: false,
      code: "kms_error",
      detail: "Failed to create manager key.",
    });
    expect(DeleteRpRegistration).toHaveBeenCalledWith({
      rp_id: expect.stringMatching(/^rp_/),
      app_id: appId,
    });
    expect(scheduleKeyDeletion).not.toHaveBeenCalled();
    expect(submitRegisterRpTransactionMock).not.toHaveBeenCalled();
  });

  it("preserves a dedicated key and RP ID when submission is uncertain", async () => {
    submitRegisterRpTransactionMock.mockRejectedValue(new Error("boom"));

    const res = await submitManagedRpRegistration(registrationArgs);

    expect(res).toEqual({
      ok: false,
      code: "submission_error",
      detail: "Failed to submit registration transaction.",
      retainedRegistration: { rpIdString: rpId },
    });
    expect(PrepareRpRegistration).toHaveBeenCalledWith(
      expect.objectContaining({
        rp_id: rpId,
        manager_kms_key_id: dedicatedManagerKeyId,
        is_unique_manager_key: true,
      }),
    );
    expect(scheduleKeyDeletion).not.toHaveBeenCalled();
    expect(DeleteRpRegistration).not.toHaveBeenCalled();
  });

  it("persists is_unique_manager_key true for a dedicated key", async () => {
    const res = await submitManagedRpRegistration(registrationArgs);

    expect(res).toMatchObject({ ok: true });
    expect(createManagerKey).toHaveBeenCalledTimes(1);
    expect(UpdateRpRegistration).toHaveBeenCalledWith(
      expect.objectContaining({
        manager_kms_key_id: dedicatedManagerKeyId,
        is_unique_manager_key: true,
      }),
    );
  });

  it("returns recovery state when the post-submission DB write fails", async () => {
    UpdateRpRegistration.mockRejectedValue(new Error("db unavailable"));

    const res = await submitManagedRpRegistration(registrationArgs);

    expect(res).toEqual({
      ok: false,
      code: "db_error",
      detail: "Failed to update registration record.",
      retainedRegistration: {
        rpIdString: rpId,
        operationHash: "0xregophash",
      },
    });
    expect(DeleteRpRegistration).not.toHaveBeenCalled();
  });

  it("retains the RP ID and dedicated key after an ambiguous preparation failure", async () => {
    PrepareRpRegistration.mockRejectedValueOnce(new Error("mutation timeout"));
    const res = await submitManagedRpRegistration(registrationArgs);
    expect(res).toMatchObject({
      ok: false,
      code: "db_error",
      retainedRegistration: { rpIdString: rpId },
    });
    expect(scheduleKeyDeletion).not.toHaveBeenCalled();
    expect(DeleteRpRegistration).not.toHaveBeenCalled();
    expect(submitRegisterRpTransactionMock).not.toHaveBeenCalled();
  });

  it("adopts a competing recovery key instead of overwriting it", async () => {
    PrepareRpRegistration.mockResolvedValueOnce({
      update_rp_registration: { affected_rows: 0 },
    });
    GetRpRegistrationForRetry.mockResolvedValueOnce({
      rp_registration_by_pk: makeRegistration({
        manager_kms_key_id: "winner-key",
      }),
    });
    const res = await submitManagedRpRegistration(registrationArgs);
    expect(res).toMatchObject({ ok: true });
    expect(getEthAddressFromKMS).toHaveBeenCalledWith(
      expect.anything(),
      "winner-key",
      "us-east-1",
    );
    expect(scheduleKeyDeletion).toHaveBeenCalledWith(
      expect.anything(),
      dedicatedManagerKeyId,
    );
    expect(DeleteRpRegistration).not.toHaveBeenCalled();
    expect(UpdateRpRegistration).toHaveBeenCalledWith(
      expect.objectContaining({ manager_kms_key_id: "winner-key" }),
    );
  });

  it("does not delete a shared key adopted from a competing preparation", async () => {
    process.env.ENABLE_SHARED_KEY_RP_REGISTRATION = "true";
    process.env.RP_REGISTRY_MANAGER_KMS_KEY_ID = sharedManagerKeyArn;
    PrepareRpRegistration.mockResolvedValueOnce({
      update_rp_registration: { affected_rows: 0 },
    });
    GetRpRegistrationForRetry.mockResolvedValueOnce({
      rp_registration_by_pk: makeRegistration({
        manager_kms_key_id: sharedManagerKeyArn,
        is_unique_manager_key: false,
      }),
    });
    const res = await submitManagedRpRegistration(registrationArgs);
    expect(res.ok).toBe(true);
    expect(scheduleKeyDeletion).not.toHaveBeenCalled();
    expect(createManagerKey).not.toHaveBeenCalled();
  });

  it("retains a competing saved key when its KMS address cannot be read", async () => {
    PrepareRpRegistration.mockResolvedValueOnce({
      update_rp_registration: { affected_rows: 0 },
    });
    GetRpRegistrationForRetry.mockResolvedValueOnce({
      rp_registration_by_pk: makeRegistration({
        manager_kms_key_id: "winner-key",
      }),
    });
    (getEthAddressFromKMS as jest.Mock).mockRejectedValueOnce(
      new Error("KMS unavailable"),
    );
    const res = await submitManagedRpRegistration(registrationArgs);
    expect(res).toMatchObject({
      ok: false,
      code: "kms_error",
      retainedRegistration: { rpIdString: rpId },
    });
    expect(DeleteRpRegistration).not.toHaveBeenCalled();
    expect(submitRegisterRpTransactionMock).not.toHaveBeenCalled();
    expect(scheduleKeyDeletion).toHaveBeenCalledWith(
      expect.anything(),
      dedicatedManagerKeyId,
    );
  });

  it("converges initial preparation and recovery on the same saved key", async () => {
    let row = makeRegistration({
      status: "failed",
      manager_kms_key_id: null,
      staging_operation_hash: null,
    });
    GetRpRegistrationForRetry.mockImplementation(async () => ({
      rp_registration_by_pk: row,
    }));
    PrepareRpRegistration.mockImplementation(async (args) => {
      if (row.manager_kms_key_id)
        return { update_rp_registration: { affected_rows: 0 } };
      row = {
        ...row,
        manager_kms_key_id: args.manager_kms_key_id,
        is_unique_manager_key: args.is_unique_manager_key,
      };
      return { update_rp_registration: { affected_rows: 1 } };
    });
    let releaseInitial!: (value: unknown) => void;
    let signalStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      signalStarted = resolve;
    });
    (createManagerKey as jest.Mock)
      .mockImplementationOnce(() => {
        signalStarted();
        return new Promise((resolve) => {
          releaseInitial = resolve;
        });
      })
      .mockResolvedValueOnce({
        keyId: "recovery-key",
        address: managerAddress,
      });
    const initial = submitManagedRpRegistration(registrationArgs);
    await started;
    const retry = await retryRpRegistration({
      client,
      registration: row as never,
      environment: "production",
    });
    expect(retry.ok).toBe(true);
    releaseInitial({ keyId: "initial-loser-key", address: signerAddress });
    expect((await initial).ok).toBe(true);
    expect(row.manager_kms_key_id).toBe("recovery-key");
    expect(scheduleKeyDeletion).toHaveBeenCalledWith(
      expect.anything(),
      "initial-loser-key",
    );
    expect(DeleteRpRegistration).not.toHaveBeenCalled();
    expect(submitRegisterRpTransactionMock).toHaveBeenCalledTimes(2);
    for (const [, args] of submitRegisterRpTransactionMock.mock.calls) {
      expect(args).toMatchObject({
        rpId: numericRpId,
        managerAddress,
        signerAddress,
      });
    }
  });

  it("keeps creating dedicated keys when ENABLE is unset even if ARN is present", async () => {
    process.env.RP_REGISTRY_MANAGER_KMS_KEY_ID = sharedManagerKeyArn;

    const res = await submitManagedRpRegistration(registrationArgs);

    expect(res).toMatchObject({ ok: true });
    expect(createManagerKey).toHaveBeenCalledTimes(1);
    expect(getEthAddressFromKMS).not.toHaveBeenCalled();
    expect(UpdateRpRegistration).toHaveBeenCalledWith(
      expect.objectContaining({
        manager_kms_key_id: dedicatedManagerKeyId,
        is_unique_manager_key: true,
      }),
    );
  });

  it("uses one ID across registries and keeps production when staging submit fails", async () => {
    process.env.NEXT_PUBLIC_APP_ENV = "production";
    process.env.RP_REGISTRY_STAGING_CONTRACT_ADDRESS = "0xstaging";
    mockGetStagingRpRegistryConfig.mockReturnValue({
      contractAddress: "0xstaging",
      kmsRegion: "us-east-1",
    });
    submitRegisterRpTransactionMock
      .mockResolvedValueOnce("0xproduction")
      .mockRejectedValueOnce(new Error("staging unavailable"));

    const res = await submitManagedRpRegistration(registrationArgs);

    expect(res).toMatchObject({
      ok: true,
      operationHash: "0xproduction",
      stagingOperationHash: null,
      stagingStatus: "failed",
    });
    expect(submitRegisterRpTransactionMock).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ contractAddress: "0xcontract" }),
      expect.objectContaining({ rpId: numericRpId }),
    );
    expect(submitRegisterRpTransactionMock).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ contractAddress: "0xstaging" }),
      expect.objectContaining({ rpId: numericRpId }),
    );
    expect(getRpFromContractMock).toHaveBeenCalledWith(
      numericRpId,
      "0xcontract",
    );
    expect(getRpFromContractMock).toHaveBeenCalledWith(
      numericRpId,
      "0xstaging",
    );
  });

  it.each([false, true])(
    "keeps production after a staging read failure when staging submission succeeds: %s",
    async (stagingSubmitSucceeds) => {
      process.env.NEXT_PUBLIC_APP_ENV = "production";
      process.env.RP_REGISTRY_STAGING_CONTRACT_ADDRESS = "0xstaging";
      mockGetStagingRpRegistryConfig.mockReturnValue({
        contractAddress: "0xstaging",
        kmsRegion: "us-east-1",
      });
      getRpFromContractMock
        .mockResolvedValueOnce({ initialized: false })
        .mockRejectedValueOnce(new Error("staging read unavailable"));
      submitRegisterRpTransactionMock.mockResolvedValueOnce("0xproduction");
      if (stagingSubmitSucceeds) {
        submitRegisterRpTransactionMock.mockResolvedValueOnce("0xstaging");
      } else {
        submitRegisterRpTransactionMock.mockRejectedValueOnce(
          new Error("staging submit unavailable"),
        );
      }

      const res = await submitManagedRpRegistration(registrationArgs);

      expect(res).toMatchObject({
        ok: true,
        rpIdString: rpId,
        operationHash: "0xproduction",
        stagingOperationHash: stagingSubmitSucceeds ? "0xstaging" : null,
        stagingStatus: stagingSubmitSucceeds ? "pending" : "failed",
      });
      expect(UpdateRpRegistration).toHaveBeenCalledWith(
        expect.objectContaining({
          rp_id: rpId,
          operation_hash: "0xproduction",
          staging_status: stagingSubmitSucceeds ? "pending" : "failed",
        }),
      );
      expect(DeleteRpRegistration).not.toHaveBeenCalled();
      expect(mockGenerateRandomRpIdString).toHaveBeenCalledTimes(1);
      expect(submitRegisterRpTransactionMock).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({ contractAddress: "0xcontract" }),
        expect.objectContaining({ rpId: numericRpId }),
      );
      expect(submitRegisterRpTransactionMock).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({ contractAddress: "0xstaging" }),
        expect.objectContaining({ rpId: numericRpId }),
      );
    },
  );
});
// #endregion

// #region submitManagedRpDeactivation
describe("submitManagedRpDeactivation", () => {
  it("returns config_error when RP Registry config is missing", async () => {
    mockGetRpRegistryConfig.mockReturnValue(null);

    const res = await submitManagedRpDeactivation({ client, appId });

    expect(res).toEqual({
      ok: false,
      code: "config_error",
      detail: expect.any(String),
    });
    expect(GetRpRegistration).not.toHaveBeenCalled();
  });

  it("skips when the app has no RP registration", async () => {
    GetRpRegistration.mockResolvedValue({ rp_registration: [] });

    const res = await submitManagedRpDeactivation({ client, appId });

    expect(res).toEqual({ ok: true, outcome: "skipped", reason: "no_rp" });
    expect(getRpFromContractMock).not.toHaveBeenCalled();
    expect(ClaimToggleSlot).not.toHaveBeenCalled();
  });

  it("skips self-managed RPs (the developer owns the on-chain lifecycle)", async () => {
    GetRpRegistration.mockResolvedValue({
      rp_registration: [
        makeRegistration({ mode: "self_managed", manager_kms_key_id: null }),
      ],
    });

    const res = await submitManagedRpDeactivation({ client, appId });

    expect(res).toMatchObject({
      ok: true,
      outcome: "skipped",
      reason: "self_managed",
    });
    expect(getRpFromContractMock).not.toHaveBeenCalled();
    expect(submitToggleRpActiveTransactionMock).not.toHaveBeenCalled();
  });

  it("does not submit a tx when the RP is already inactive on-chain, and converges the DB", async () => {
    getRpFromContractMock.mockResolvedValue({
      initialized: true,
      active: false,
      signer: "0x0",
    });

    const res = await submitManagedRpDeactivation({ client, appId });

    expect(res).toMatchObject({
      ok: true,
      outcome: "skipped",
      reason: "already_inactive",
    });
    expect(UpdateRpStatus).toHaveBeenCalledWith({
      rp_id: rpId,
      status: "deactivated",
    });
    expect(ClaimToggleSlot).not.toHaveBeenCalled();
    expect(submitToggleRpActiveTransactionMock).not.toHaveBeenCalled();
  });

  it("does not rewrite the DB when an inactive RP is already marked deactivated", async () => {
    GetRpRegistration.mockResolvedValue({
      rp_registration: [makeRegistration({ status: "deactivated" })],
    });
    getRpFromContractMock.mockResolvedValue({
      initialized: true,
      active: false,
      signer: "0x0",
    });

    const res = await submitManagedRpDeactivation({ client, appId });

    expect(res).toMatchObject({
      ok: true,
      outcome: "skipped",
      reason: "already_inactive",
    });
    expect(UpdateRpStatus).not.toHaveBeenCalled();
  });

  it("submits an on-chain deactivation when the RP is active", async () => {
    const res = await submitManagedRpDeactivation({ client, appId });

    expect(res).toMatchObject({
      ok: true,
      outcome: "submitted",
      rpIdString: rpId,
      operationHash: "0xophash",
    });
    expect(ClaimToggleSlot).toHaveBeenCalledWith({
      rp_id: rpId,
      current_status: "registered",
    });
    expect(submitToggleRpActiveTransactionMock).toHaveBeenCalledTimes(1);
    expect(UpdateToggleResult).toHaveBeenCalledWith({
      rp_id: rpId,
      operation_hash: "0xophash",
      staging_operation_hash: null,
    });
    expect(RevertToggleStatus).not.toHaveBeenCalled();
  });

  it("skips a freshly-pending RP without submitting a second toggle", async () => {
    GetRpRegistration.mockResolvedValue({
      rp_registration: [
        makeRegistration({
          status: "pending",
          updated_at: new Date().toISOString(),
        }),
      ],
    });

    const res = await submitManagedRpDeactivation({ client, appId });

    expect(res).toMatchObject({
      ok: true,
      outcome: "skipped",
      reason: "in_flight",
    });
    // Must not read on-chain or submit while a toggle is genuinely in flight.
    expect(getRpFromContractMock).not.toHaveBeenCalled();
    expect(submitToggleRpActiveTransactionMock).not.toHaveBeenCalled();
  });

  it("skips a pending RP still inside its on-chain validity window (op not provably dead yet)", async () => {
    // Older than a naive settle window but younger than the 30-min UserOp
    // validity: the in-flight op can still land, so we must not read chain
    // state or act on it yet.
    GetRpRegistration.mockResolvedValue({
      rp_registration: [
        makeRegistration({
          status: "pending",
          updated_at: new Date(Date.now() - 20 * 60 * 1000).toISOString(),
        }),
      ],
    });

    const res = await submitManagedRpDeactivation({ client, appId });

    expect(res).toMatchObject({
      ok: true,
      outcome: "skipped",
      reason: "in_flight",
    });
    // Crucially: a still-valid register op must not be read-then-marked
    // `deactivated`, or a late-landing op would strand the RP active on-chain.
    expect(getRpFromContractMock).not.toHaveBeenCalled();
    expect(UpdateRpStatus).not.toHaveBeenCalled();
    expect(submitToggleRpActiveTransactionMock).not.toHaveBeenCalled();
  });

  it("marks a long-stale pending registration that never initialized on-chain as deactivated", async () => {
    // Well past the UserOp validity window and never landed on-chain: the
    // register op is provably dead, so converging to `deactivated` cannot
    // strand a registration that could still flip the RP active.
    GetRpRegistration.mockResolvedValue({
      rp_registration: [
        makeRegistration({
          status: "pending",
          updated_at: "2020-01-01T00:00:00.000Z",
        }),
      ],
    });
    getRpFromContractMock.mockResolvedValue({
      initialized: false,
      active: false,
      signer: "0x0",
    });

    const res = await submitManagedRpDeactivation({ client, appId });

    expect(res).toMatchObject({
      ok: true,
      outcome: "skipped",
      reason: "already_inactive",
    });
    expect(UpdateRpStatus).toHaveBeenCalledWith({
      rp_id: rpId,
      status: "deactivated",
    });
    // No transaction: there is nothing live on-chain to toggle.
    expect(ClaimToggleSlot).not.toHaveBeenCalled();
    expect(submitToggleRpActiveTransactionMock).not.toHaveBeenCalled();
  });

  it("skips a recently-failed registration whose register op may still be in flight", async () => {
    // rp-status flips pending→failed after 5 min, but the register op is valid
    // for 30. A failed row inside the grace window must be treated as in-flight
    // so we don't finalize it before the op is provably dead.
    GetRpRegistration.mockResolvedValue({
      rp_registration: [
        makeRegistration({
          status: "failed",
          updated_at: new Date(Date.now() - 20 * 60 * 1000).toISOString(),
        }),
      ],
    });

    const res = await submitManagedRpDeactivation({ client, appId });

    expect(res).toMatchObject({
      ok: true,
      outcome: "skipped",
      reason: "in_flight",
    });
    // A still-valid register op must not be read-then-finalized.
    expect(getRpFromContractMock).not.toHaveBeenCalled();
    expect(UpdateRpStatus).not.toHaveBeenCalled();
    expect(submitToggleRpActiveTransactionMock).not.toHaveBeenCalled();
  });

  it("finalizes a long-failed registration once its register op has expired", async () => {
    GetRpRegistration.mockResolvedValue({
      rp_registration: [
        makeRegistration({
          status: "failed",
          updated_at: "2020-01-01T00:00:00.000Z",
        }),
      ],
    });
    getRpFromContractMock.mockResolvedValue({
      initialized: false,
      active: false,
      signer: "0x0",
    });

    const res = await submitManagedRpDeactivation({ client, appId });

    expect(res).toMatchObject({
      ok: true,
      outcome: "skipped",
      reason: "already_inactive",
    });
    expect(UpdateRpStatus).toHaveBeenCalledWith({
      rp_id: rpId,
      status: "deactivated",
    });
    expect(submitToggleRpActiveTransactionMock).not.toHaveBeenCalled();
  });

  it("resubmits a stale pending RP whose tx never settled (still active on-chain)", async () => {
    GetRpRegistration.mockResolvedValue({
      rp_registration: [
        makeRegistration({
          status: "pending",
          updated_at: "2020-01-01T00:00:00.000Z",
        }),
      ],
    });

    const res = await submitManagedRpDeactivation({ client, appId });

    expect(res).toMatchObject({ ok: true, outcome: "submitted" });
    // Stale pending is first reset to `registered` (real CAS scoped to the
    // observed row version), then the claim transitions registered → pending —
    // never a non-serializing pending claim.
    expect(ResetStalePendingRp).toHaveBeenCalledWith({
      rp_id: rpId,
      updated_at: "2020-01-01T00:00:00.000Z",
    });
    expect(ClaimToggleSlot).toHaveBeenCalledWith({
      rp_id: rpId,
      current_status: "registered",
    });
    expect(submitToggleRpActiveTransactionMock).toHaveBeenCalledTimes(1);
  });

  it("skips a stale pending RP when another pass already reset/claimed it", async () => {
    GetRpRegistration.mockResolvedValue({
      rp_registration: [
        makeRegistration({
          status: "pending",
          updated_at: "2020-01-01T00:00:00.000Z",
        }),
      ],
    });
    ResetStalePendingRp.mockResolvedValue({
      update_rp_registration: { affected_rows: 0 },
    });

    const res = await submitManagedRpDeactivation({ client, appId });

    expect(res).toMatchObject({
      ok: true,
      outcome: "skipped",
      reason: "concurrent",
    });
    expect(ClaimToggleSlot).not.toHaveBeenCalled();
    expect(submitToggleRpActiveTransactionMock).not.toHaveBeenCalled();
  });

  it("skips when the rotation slot was claimed by a concurrent operation", async () => {
    ClaimToggleSlot.mockResolvedValue({
      update_rp_registration: { affected_rows: 0 },
    });

    const res = await submitManagedRpDeactivation({ client, appId });

    expect(res).toMatchObject({
      ok: true,
      outcome: "skipped",
      reason: "concurrent",
    });
    expect(submitToggleRpActiveTransactionMock).not.toHaveBeenCalled();
  });

  it("reverts the slot when the on-chain submission fails", async () => {
    submitToggleRpActiveTransactionMock.mockRejectedValue(
      new Error("bundler down"),
    );

    const res = await submitManagedRpDeactivation({ client, appId });

    expect(res).toMatchObject({ ok: false, code: "submission_error" });
    expect(RevertToggleStatus).toHaveBeenCalledWith({
      rp_id: rpId,
      previous_status: "registered",
    });
  });

  it("returns rpc_error without mutating anything when the on-chain read fails", async () => {
    getRpFromContractMock.mockRejectedValue(new Error("rpc timeout"));

    const res = await submitManagedRpDeactivation({ client, appId });

    expect(res).toMatchObject({ ok: false, code: "rpc_error" });
    expect(ClaimToggleSlot).not.toHaveBeenCalled();
    expect(submitToggleRpActiveTransactionMock).not.toHaveBeenCalled();
  });

  it("still reports success (no revert) when the post-submission DB write fails", async () => {
    UpdateToggleResult.mockRejectedValue(new Error("db blip"));

    const res = await submitManagedRpDeactivation({ client, appId });

    // The on-chain tx is already in flight; leaving status `pending` (not
    // reverting) prevents the cron from submitting a second toggle.
    expect(res).toMatchObject({
      ok: true,
      outcome: "submitted",
      operationHash: "0xophash",
    });
    expect(RevertToggleStatus).not.toHaveBeenCalled();
  });

  // Staging mirror reconciliation (production only). A managed RP is mirrored on
  // a staging contract; the row must not be finalized `deactivated` until BOTH
  // contracts are inactive, or a live staging signer would be stranded.
  describe("staging mirror", () => {
    const stagingConfig = {
      contractAddress: "0xstaging",
      kmsRegion: "us-east-1",
    };

    beforeEach(() => {
      process.env.NEXT_PUBLIC_APP_ENV = "production";
      mockGetStagingRpRegistryConfig.mockReturnValue(stagingConfig);
    });

    it("deactivates staging when the primary is already inactive but staging is still active", async () => {
      getRpFromContractMock.mockImplementation(
        (_rpId: unknown, address: string) =>
          Promise.resolve(
            address === stagingConfig.contractAddress
              ? { initialized: true, active: true, signer: "0x0" }
              : { initialized: true, active: false, signer: "0x0" },
          ),
      );

      const res = await submitManagedRpDeactivation({ client, appId });

      expect(res).toMatchObject({ ok: true, outcome: "submitted" });
      // Must NOT finalize on the primary read alone.
      expect(UpdateRpStatus).not.toHaveBeenCalled();
      // Claims the slot (so the grace protects the toggle) and toggles ONLY the
      // staging contract.
      expect(ClaimToggleSlot).toHaveBeenCalledTimes(1);
      expect(submitToggleRpActiveTransactionMock).toHaveBeenCalledTimes(1);
      expect(submitToggleRpActiveTransactionMock).toHaveBeenCalledWith(
        stagingConfig,
        expect.anything(),
      );
      // No primary op hash to persist for a staging-only toggle.
      expect(UpdateToggleResult).not.toHaveBeenCalled();
    });

    it("finalizes deactivated only once both primary and staging are inactive", async () => {
      getRpFromContractMock.mockResolvedValue({
        initialized: true,
        active: false,
        signer: "0x0",
      });

      const res = await submitManagedRpDeactivation({ client, appId });

      expect(res).toMatchObject({
        ok: true,
        outcome: "skipped",
        reason: "already_inactive",
      });
      expect(UpdateRpStatus).toHaveBeenCalledWith({
        rp_id: rpId,
        status: "deactivated",
      });
      expect(submitToggleRpActiveTransactionMock).not.toHaveBeenCalled();
    });

    it("does not finalize when the primary is inactive but the staging read fails", async () => {
      getRpFromContractMock.mockImplementation(
        (_rpId: unknown, address: string) =>
          address === stagingConfig.contractAddress
            ? Promise.reject(new Error("staging rpc down"))
            : Promise.resolve({
                initialized: true,
                active: false,
                signer: "0x0",
              }),
      );

      const res = await submitManagedRpDeactivation({ client, appId });

      expect(res).toMatchObject({ ok: false, code: "rpc_error" });
      // Staging state unknown → must not terminally mark the row deactivated.
      expect(UpdateRpStatus).not.toHaveBeenCalled();
      expect(ClaimToggleSlot).not.toHaveBeenCalled();
    });

    it("toggles both contracts when both are active", async () => {
      getRpFromContractMock.mockResolvedValue({
        initialized: true,
        active: true,
        signer: "0x0",
      });

      const res = await submitManagedRpDeactivation({ client, appId });

      expect(res).toMatchObject({ ok: true, outcome: "submitted" });
      expect(submitToggleRpActiveTransactionMock).toHaveBeenCalledTimes(2);
      expect(UpdateToggleResult).toHaveBeenCalledWith({
        rp_id: rpId,
        operation_hash: "0xophash",
        staging_operation_hash: "0xophash",
      });
    });

    it("reconciles staging even when the primary is already marked deactivated", async () => {
      // status = deactivated (primary torn down) but staging is still active.
      // The cron reaches this row via the staging_status selector; the helper
      // must still tear staging down rather than treating the row as finished.
      GetRpRegistration.mockResolvedValue({
        rp_registration: [
          makeRegistration({
            status: "deactivated",
            staging_status: "registered",
          }),
        ],
      });
      getRpFromContractMock.mockImplementation(
        (_rpId: unknown, address: string) =>
          Promise.resolve(
            address === stagingConfig.contractAddress
              ? { initialized: true, active: true, signer: "0x0" }
              : { initialized: true, active: false, signer: "0x0" },
          ),
      );

      const res = await submitManagedRpDeactivation({ client, appId });

      expect(res).toMatchObject({ ok: true, outcome: "submitted" });
      expect(ClaimToggleSlot).toHaveBeenCalledWith({
        rp_id: rpId,
        current_status: "deactivated",
      });
      expect(submitToggleRpActiveTransactionMock).toHaveBeenCalledTimes(1);
      expect(submitToggleRpActiveTransactionMock).toHaveBeenCalledWith(
        stagingConfig,
        expect.anything(),
      );
    });

    it.each(["registered", "pending", "failed"])(
      "downgrades a stale %s staging_status once staging reads inactive",
      async (staleStagingStatus) => {
        // Both contracts inactive, but staging_status is a stale non-terminal
        // value. It must be converged to `deactivated` so the cron (which
        // selects any set-but-not-deactivated staging status) stops re-selecting
        // this row.
        GetRpRegistration.mockResolvedValue({
          rp_registration: [
            makeRegistration({
              status: "deactivated",
              staging_status: staleStagingStatus,
            }),
          ],
        });
        getRpFromContractMock.mockResolvedValue({
          initialized: true,
          active: false,
          signer: "0x0",
        });

        const res = await submitManagedRpDeactivation({ client, appId });

        expect(res).toMatchObject({
          ok: true,
          outcome: "skipped",
          reason: "already_inactive",
        });
        expect(UpdateStagingStatus).toHaveBeenCalledWith({
          rp_id: rpId,
          staging_status: "deactivated",
        });
        // Primary was already deactivated, so its status is left untouched.
        expect(UpdateRpStatus).not.toHaveBeenCalled();
        expect(submitToggleRpActiveTransactionMock).not.toHaveBeenCalled();
      },
    );

    it.each(["pending", "failed"])(
      "defers converging a fresh %s staging_status while its op may be in flight",
      async (freshStagingStatus) => {
        // status = deactivated (so the production grace doesn't apply); staging
        // status is a fresh non-terminal value whose own register/rotation op
        // may still land. Staging reads inactive only because it hasn't landed —
        // finalizing now would strand staging active if the op lands afterwards.
        GetRpRegistration.mockResolvedValue({
          rp_registration: [
            makeRegistration({
              status: "deactivated",
              staging_status: freshStagingStatus,
              updated_at: new Date(Date.now() - 20 * 60 * 1000).toISOString(),
            }),
          ],
        });
        getRpFromContractMock.mockResolvedValue({
          initialized: true,
          active: false,
          signer: "0x0",
        });

        const res = await submitManagedRpDeactivation({ client, appId });

        expect(res).toMatchObject({ ok: true, outcome: "skipped" });
        // Must not finalize staging while its op could still land.
        expect(UpdateStagingStatus).not.toHaveBeenCalled();
        expect(submitToggleRpActiveTransactionMock).not.toHaveBeenCalled();
      },
    );

    it("does not rewrite staging_status when it is already deactivated", async () => {
      GetRpRegistration.mockResolvedValue({
        rp_registration: [
          makeRegistration({
            status: "registered",
            staging_status: "deactivated",
          }),
        ],
      });
      getRpFromContractMock.mockResolvedValue({
        initialized: true,
        active: false,
        signer: "0x0",
      });

      const res = await submitManagedRpDeactivation({ client, appId });

      expect(res).toMatchObject({
        ok: true,
        outcome: "skipped",
        reason: "already_inactive",
      });
      // Primary converges to deactivated; staging is already there.
      expect(UpdateRpStatus).toHaveBeenCalledWith({
        rp_id: rpId,
        status: "deactivated",
      });
      expect(UpdateStagingStatus).not.toHaveBeenCalled();
    });

    it("does not finalize when the staging config is missing but staging state is unreconciled", async () => {
      // Production misconfiguration: staging registry env vars missing while the
      // row still shows staging as active. We cannot prove staging is inactive,
      // so we must not mark it deactivated (which would strand a live signer).
      mockGetStagingRpRegistryConfig.mockReturnValue(null);
      GetRpRegistration.mockResolvedValue({
        rp_registration: [
          makeRegistration({
            status: "deactivated",
            staging_status: "registered",
          }),
        ],
      });
      getRpFromContractMock.mockResolvedValue({
        initialized: true,
        active: false,
        signer: "0x0",
      });

      const res = await submitManagedRpDeactivation({ client, appId });

      expect(res).toMatchObject({ ok: false, code: "rpc_error" });
      expect(UpdateStagingStatus).not.toHaveBeenCalled();
      expect(UpdateRpStatus).not.toHaveBeenCalled();
      expect(submitToggleRpActiveTransactionMock).not.toHaveBeenCalled();
    });

    it("finalizes when the staging config is missing and there is no staging state", async () => {
      mockGetStagingRpRegistryConfig.mockReturnValue(null);
      GetRpRegistration.mockResolvedValue({
        rp_registration: [
          makeRegistration({ status: "registered", staging_status: null }),
        ],
      });
      getRpFromContractMock.mockResolvedValue({
        initialized: true,
        active: false,
        signer: "0x0",
      });

      const res = await submitManagedRpDeactivation({ client, appId });

      expect(res).toMatchObject({
        ok: true,
        outcome: "skipped",
        reason: "already_inactive",
      });
      expect(UpdateRpStatus).toHaveBeenCalledWith({
        rp_id: rpId,
        status: "deactivated",
      });
      expect(UpdateStagingStatus).not.toHaveBeenCalled();
    });
  });
});
// #endregion

// #region submitManagedRpDeactivation manager key migration
describe("submitManagedRpDeactivation [manager key migration]", () => {
  it("reverts the claim and skips when the migration lock is held", async () => {
    await global.RedisClient?.set(
      `rp-manager-key-migration:rp:${rpId}`,
      "migration-owner",
    );

    const res = await submitManagedRpDeactivation({ client, appId });

    expect(res).toMatchObject({
      ok: true,
      outcome: "skipped",
      reason: "concurrent",
      rpIdString: rpId,
    });
    expect(ClaimToggleSlot).toHaveBeenCalledTimes(1);
    expect(RevertToggleStatus).toHaveBeenCalledWith({
      rp_id: rpId,
      previous_status: "registered",
    });
    expect(submitToggleRpActiveTransactionMock).not.toHaveBeenCalled();
  });

  it("reverts the claim and skips when Redis is unavailable", async () => {
    const redis = global.RedisClient;
    global.RedisClient = undefined;

    try {
      const res = await submitManagedRpDeactivation({ client, appId });

      expect(res).toMatchObject({
        ok: true,
        outcome: "skipped",
        reason: "concurrent",
        rpIdString: rpId,
      });
      expect(ClaimToggleSlot).toHaveBeenCalledTimes(1);
      expect(RevertToggleStatus).toHaveBeenCalledWith({
        rp_id: rpId,
        previous_status: "registered",
      });
      expect(submitToggleRpActiveTransactionMock).not.toHaveBeenCalled();
    } finally {
      global.RedisClient = redis;
    }
  });

  it("reverts the claim and skips when the migration lock read fails", async () => {
    const redis = global.RedisClient;
    global.RedisClient = {
      get: () => Promise.reject(new Error("simulated Redis outage")),
    } as unknown as typeof global.RedisClient;

    try {
      const res = await submitManagedRpDeactivation({ client, appId });

      expect(res).toMatchObject({
        ok: true,
        outcome: "skipped",
        reason: "concurrent",
        rpIdString: rpId,
      });
      expect(ClaimToggleSlot).toHaveBeenCalledTimes(1);
      expect(RevertToggleStatus).toHaveBeenCalledWith({
        rp_id: rpId,
        previous_status: "registered",
      });
      expect(submitToggleRpActiveTransactionMock).not.toHaveBeenCalled();
    } finally {
      global.RedisClient = redis;
    }
  });

  it("signs with the shared key and heals the database when on-chain manager is shared", async () => {
    process.env.RP_REGISTRY_MANAGER_KMS_KEY_ID = sharedManagerKeyArn;
    (getEthAddressFromKMS as jest.Mock).mockImplementation(
      async (_client: unknown, keyId: string) => {
        if (keyId === sharedManagerKeyArn) return sharedManagerOnChainAddress;
        return managerAddress;
      },
    );
    getRpFromContractMock.mockResolvedValue({
      initialized: true,
      active: true,
      signer: "0x1111111111111111111111111111111111111111",
      manager: sharedManagerOnChainAddress,
    });

    const res = await submitManagedRpDeactivation({ client, appId });

    expect(res).toMatchObject({ ok: true, outcome: "submitted" });
    expect(submitToggleRpActiveTransactionMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        managerKmsKeyId: sharedManagerKeyArn,
      }),
    );
    expect(clientRequestMock).toHaveBeenCalledWith(
      expect.stringContaining("HealRpManagerKeyAfterMigration"),
      {
        rp_id: rpId,
        old_manager_key_id: "kms-key-123",
        shared_manager_key_id: sharedManagerKeyArn,
      },
    );
  });

  it("uses different signing keys per registry when only primary is shared on-chain", async () => {
    process.env.NEXT_PUBLIC_APP_ENV = "production";
    process.env.RP_REGISTRY_MANAGER_KMS_KEY_ID = sharedManagerKeyArn;
    mockGetStagingRpRegistryConfig.mockReturnValue({
      contractAddress: "0xstaging",
      kmsRegion: "us-east-1",
    });
    (getEthAddressFromKMS as jest.Mock).mockImplementation(
      async (_client: unknown, keyId: string) => {
        if (keyId === sharedManagerKeyArn) return sharedManagerOnChainAddress;
        return managerAddress;
      },
    );
    getRpFromContractMock.mockImplementation(
      async (_rpId: bigint, contractAddress: string) => {
        if (contractAddress === "0xstaging") {
          return {
            initialized: true,
            active: true,
            signer: "0x1111111111111111111111111111111111111111",
            manager: "0x4444444444444444444444444444444444444444",
          };
        }
        return {
          initialized: true,
          active: true,
          signer: "0x1111111111111111111111111111111111111111",
          manager: sharedManagerOnChainAddress,
        };
      },
    );

    const res = await submitManagedRpDeactivation({ client, appId });

    expect(res).toMatchObject({ ok: true, outcome: "submitted" });
    expect(submitToggleRpActiveTransactionMock).toHaveBeenCalledTimes(2);
    expect(submitToggleRpActiveTransactionMock).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ contractAddress: "0xcontract" }),
      expect.objectContaining({ managerKmsKeyId: sharedManagerKeyArn }),
    );
    expect(submitToggleRpActiveTransactionMock).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ contractAddress: "0xstaging" }),
      expect.objectContaining({ managerKmsKeyId: "kms-key-123" }),
    );
    expect(clientRequestMock).not.toHaveBeenCalled();
  });
});
// #endregion

// #region submitManagedSignerRotation app-state guard
describe("submitManagedSignerRotation [app-state guard]", () => {
  const newSignerAddress = "0x2222222222222222222222222222222222222222";

  it.each([
    ["deleted", { deleted_at: "2026-01-01T00:00:00Z" }],
    ["archived", { is_archived: true }],
    ["inactive", { status: "inactive" }],
  ])(
    "refuses to rotate the signer of a %s app",
    async (_label, appOverride) => {
      GetRpRegistration.mockResolvedValue({
        rp_registration: [
          makeRegistration({
            app: {
              team_id: "team_00000000000000000000000000000001",
              deleted_at: null,
              status: "active",
              is_archived: false,
              ...appOverride,
            },
          }),
        ],
      });

      const res = await submitManagedSignerRotation({
        client,
        appId,
        newSignerAddress,
      });

      expect(res).toMatchObject({ ok: false, code: "app_not_active" });
      // Guard runs before claiming the slot.
      expect(ClaimRotationSlot).not.toHaveBeenCalled();
    },
  );
});
// #endregion

// #region submitManagedRpRegistration rp_id collision guard
describe("submitManagedRpRegistration [rp_id collision guard]", () => {
  const signerAddress = "0x1111111111111111111111111111111111111111";

  const register = () =>
    submitManagedRpRegistration({
      client,
      appId,
      signerAddress,
      appName: "Test App",
      isStaging: false,
    });

  it("allocates a self-managed ID without managed signing configuration", async () => {
    const actual = jest.requireActual("@/api/helpers/rp-utils");
    mockGetRpRegistryConfig.mockImplementation(actual.getRpRegistryConfig);
    mockGetStagingRpRegistryConfig.mockImplementation(
      actual.getStagingRpRegistryConfig,
    );
    delete process.env.RP_REGISTRY_SAFE_OWNER_KMS_KEY_ID;
    delete process.env.RP_REGISTRY_STAGING_DOMAIN_SEPARATOR;
    delete process.env.RP_REGISTRY_STAGING_UPDATE_RP_TYPEHASH;
    process.env.RP_REGISTRY_STAGING_CONTRACT_ADDRESS = "0xstaging";
    getRpFromContractMock.mockResolvedValue({ initialized: false });

    const result = await allocateRpRegistration({
      client,
      appId,
      mode: "self_managed",
      signerAddress,
      managerAddress,
    });

    expect(result).toEqual({ ok: true, rpIdString: rpId });
    expect(ClaimRpRegistration).toHaveBeenCalledWith({
      rp_id: rpId,
      app_id: appId,
      mode: "self_managed",
      initial_signer_address: signerAddress,
      initial_manager_address: managerAddress,
    });
    expect(getRpFromContractMock.mock.calls).toEqual([
      [numericRpId, "0xcontract"],
      [numericRpId, "0xstaging"],
    ]);
    expect(createManagerKey).not.toHaveBeenCalled();
    expect(submitRegisterRpTransactionMock).not.toHaveBeenCalled();
  });

  it("rejects allocation without a primary registry address before claiming an ID", async () => {
    delete process.env.RP_REGISTRY_CONTRACT_ADDRESS;

    const result = await allocateRpRegistration({
      client,
      appId,
      mode: "self_managed",
      signerAddress,
      managerAddress,
    });

    expect(result).toMatchObject({ ok: false, code: "config_error" });
    expect(ClaimRpRegistration).not.toHaveBeenCalled();
    expect(getRpFromContractMock).not.toHaveBeenCalled();
  });

  it("still requires managed signing configuration before claiming an ID", async () => {
    const actual = jest.requireActual("@/api/helpers/rp-utils");
    mockGetRpRegistryConfig.mockImplementation(actual.getRpRegistryConfig);
    delete process.env.RP_REGISTRY_SAFE_OWNER_KMS_KEY_ID;

    const result = await register();

    expect(result).toMatchObject({ ok: false, code: "config_error" });
    expect(ClaimRpRegistration).not.toHaveBeenCalled();
    expect(createManagerKey).not.toHaveBeenCalled();
    expect(submitRegisterRpTransactionMock).not.toHaveBeenCalled();
  });

  it("registers when the rp_id is free on-chain", async () => {
    getRpFromContractMock.mockResolvedValue({
      initialized: false,
      active: false,
      manager: `0x${"0".repeat(40)}`,
      signer: `0x${"0".repeat(40)}`,
    });

    const res = await register();

    expect(res).toMatchObject({ ok: true, operationHash: "0xregophash" });
    expect(submitRegisterRpTransactionMock).toHaveBeenCalledTimes(1);
  });

  it.each(["managed", "self_managed"] as const)(
    "allocates a new %s RP when the legacy ID is occupied",
    async (mode) => {
      const legacyRpId = generateRpId(appId);
      process.env.RP_REGISTRY_STAGING_CONTRACT_ADDRESS = "0xstaging";
      getRpFromContractMock.mockImplementation(async (id: bigint) => ({
        initialized: id === legacyRpId,
      }));

      const res =
        mode === "managed"
          ? await register()
          : await allocateRpRegistration({
              client,
              appId,
              mode,
              signerAddress,
              managerAddress,
            });

      expect(res).toMatchObject({ ok: true, rpIdString: rpId });
      expect(numericRpId).not.toBe(legacyRpId);
      expect(getRpFromContractMock.mock.calls).toEqual([
        [numericRpId, "0xcontract"],
        [numericRpId, "0xstaging"],
      ]);
      expect(DeleteRpRegistration).not.toHaveBeenCalled();
      if (mode === "managed") {
        expect(submitRegisterRpTransactionMock).toHaveBeenCalledWith(
          expect.anything(),
          expect.objectContaining({ rpId: numericRpId }),
        );
      } else {
        expect(submitRegisterRpTransactionMock).not.toHaveBeenCalled();
      }
    },
  );

  it("preserves an existing Portal registration without checking the registry", async () => {
    ClaimRpRegistration.mockResolvedValue({
      insert_rp_registration_one: null,
    });
    getRpFromContractMock.mockResolvedValue({
      initialized: true,
      active: true,
      manager: managerAddress,
      signer: signerAddress,
    });

    const res = await register();

    expect(res).toMatchObject({ ok: false, code: "already_registered" });
    // The on-chain read is never reached for an app that already has a row.
    expect(getRpFromContractMock).not.toHaveBeenCalled();
  });

  it.each([
    ["rpc error", "cleanup throws"],
    ["rpc error", "cleanup affects no rows"],
    ["collision", "cleanup throws"],
    ["collision", "cleanup affects no rows"],
  ])(
    "retains managed allocation after %s when %s",
    async (failure, cleanup) => {
      if (failure === "rpc error")
        getRpFromContractMock.mockRejectedValueOnce(
          new Error("RPC unavailable"),
        );
      else getRpFromContractMock.mockResolvedValueOnce({ initialized: true });
      if (cleanup === "cleanup throws")
        DeleteRpRegistration.mockRejectedValueOnce(new Error("DB timeout"));
      else
        DeleteRpRegistration.mockResolvedValueOnce({
          delete_rp_registration: { affected_rows: 0 },
        });
      const result = await register();
      expect(result).toMatchObject({
        ok: false,
        code: "db_error",
        retainedRegistration: { rpIdString: rpId },
      });
      expect(createManagerKey).not.toHaveBeenCalled();
      expect(submitRegisterRpTransactionMock).not.toHaveBeenCalled();
      expect(mockGenerateRandomRpIdString).toHaveBeenCalledTimes(1);
    },
  );

  it("reports db_error when an on-chain collision cannot release the new ID", async () => {
    getRpFromContractMock.mockResolvedValue({
      initialized: true,
      active: true,
      manager: "0x00000000000000000000000000000000000000ff",
      signer: "0x00000000000000000000000000000000000000ee",
    });
    DeleteRpRegistration.mockRejectedValue(new Error("db unavailable"));

    const res = await register();

    expect(res).toMatchObject({ ok: false, code: "db_error" });
    expect(DeleteRpRegistration).toHaveBeenCalledWith({
      rp_id: rpId,
      app_id: appId,
    });
    expect(createManagerKey as jest.Mock).not.toHaveBeenCalled();
    expect(submitRegisterRpTransactionMock).not.toHaveBeenCalled();
  });

  it("returns a retryable error and releases the ID when the primary registry read fails", async () => {
    getRpFromContractMock.mockRejectedValue(new Error("rpc timeout"));

    const res = await register();

    expect(res).toMatchObject({ ok: false, code: "rpc_error" });
    expect(DeleteRpRegistration).toHaveBeenCalledWith({
      rp_id: rpId,
      app_id: appId,
    });
    expect(submitRegisterRpTransactionMock).not.toHaveBeenCalled();
  });

  it.each(["managed", "self_managed"] as const)(
    "keeps the allocated ID for %s when staging cannot be read",
    async (mode) => {
      process.env.RP_REGISTRY_STAGING_CONTRACT_ADDRESS = "0xstaging";
      getRpFromContractMock
        .mockResolvedValueOnce({ initialized: false })
        .mockRejectedValueOnce(new Error("staging read unavailable"));

      const res = await allocateRpRegistration({
        client,
        appId,
        signerAddress,
        ...(mode === "managed" ? { mode } : { mode, managerAddress }),
      });

      expect(res).toEqual({ ok: true, rpIdString: rpId });
      expect(DeleteRpRegistration).not.toHaveBeenCalled();
      expect(mockGenerateRandomRpIdString).toHaveBeenCalledTimes(1);
      expect(ClaimRpRegistration).toHaveBeenCalledTimes(1);
    },
  );

  it("returns db_error when a primary read failure cannot release the ID", async () => {
    getRpFromContractMock.mockRejectedValue(new Error("primary RPC timeout"));
    DeleteRpRegistration.mockRejectedValue(new Error("db unavailable"));

    const res = await register();

    expect(res).toMatchObject({ ok: false, code: "db_error" });
    expect(submitRegisterRpTransactionMock).not.toHaveBeenCalled();
  });

  it("retries an ID occupied only in staging", async () => {
    const secondId = "rp_0000000000000002";
    process.env.RP_REGISTRY_STAGING_CONTRACT_ADDRESS = "0xstaging";
    mockGenerateRandomRpIdString
      .mockReturnValueOnce(rpId)
      .mockReturnValueOnce(secondId);
    getRpFromContractMock
      .mockResolvedValueOnce({ initialized: false })
      .mockResolvedValueOnce({ initialized: true })
      .mockResolvedValueOnce({ initialized: false })
      .mockResolvedValueOnce({ initialized: false });

    const res = await allocateRpRegistration({
      client,
      appId,
      mode: "self_managed",
      signerAddress,
      managerAddress,
    });

    expect(res).toEqual({ ok: true, rpIdString: secondId });
    expect(DeleteRpRegistration).toHaveBeenCalledTimes(1);
    expect(DeleteRpRegistration).toHaveBeenCalledWith({
      rp_id: rpId,
      app_id: appId,
    });
    expect(ClaimRpRegistration).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ rp_id: secondId }),
    );
    expect(getRpFromContractMock.mock.calls).toEqual([
      [numericRpId, "0xcontract"],
      [numericRpId, "0xstaging"],
      [2n, "0xcontract"],
      [2n, "0xstaging"],
    ]);
  });

  it("retries a database primary-key collision with a new random ID", async () => {
    const firstId = "rp_0000000000000001";
    const secondId = "rp_0000000000000002";
    mockGenerateRandomRpIdString
      .mockReturnValueOnce(firstId)
      .mockReturnValueOnce(secondId);
    ClaimRpRegistration.mockRejectedValueOnce({
      response: {
        errors: [
          {
            message:
              'duplicate key value violates unique constraint "rp_registration_pkey"',
            extensions: { code: "constraint-violation" },
          },
        ],
      },
    }).mockResolvedValueOnce({
      insert_rp_registration_one: { rp_id: secondId },
    });
    getRpFromContractMock.mockResolvedValue({ initialized: false });

    const res = await allocateRpRegistration({
      client,
      appId,
      mode: "self_managed",
      signerAddress,
      managerAddress,
    });

    expect(res).toEqual({ ok: true, rpIdString: secondId });
    expect(ClaimRpRegistration).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ rp_id: firstId }),
    );
    expect(ClaimRpRegistration).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ rp_id: secondId }),
    );
  });

  it("retries a random ID already present on-chain", async () => {
    const firstId = "rp_0000000000000001";
    const secondId = "rp_0000000000000002";
    mockGenerateRandomRpIdString
      .mockReturnValueOnce(firstId)
      .mockReturnValueOnce(secondId);
    getRpFromContractMock
      .mockResolvedValueOnce({ initialized: true })
      .mockResolvedValueOnce({ initialized: false });

    const res = await allocateRpRegistration({
      client,
      appId,
      mode: "self_managed",
      signerAddress,
      managerAddress,
    });

    expect(res).toEqual({ ok: true, rpIdString: secondId });
    expect(DeleteRpRegistration).toHaveBeenCalledWith({
      rp_id: firstId,
      app_id: appId,
    });
    expect(ClaimRpRegistration).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ rp_id: secondId }),
    );
  });

  it("stops after five database ID collisions", async () => {
    ClaimRpRegistration.mockRejectedValue({
      response: {
        errors: [
          {
            message:
              'duplicate key value violates unique constraint "rp_registration_pkey"',
            extensions: { code: "constraint-violation" },
          },
        ],
      },
    });

    const res = await allocateRpRegistration({
      client,
      appId,
      mode: "self_managed",
      signerAddress,
      managerAddress,
    });

    expect(res).toMatchObject({ ok: false, code: "db_error" });
    expect(ClaimRpRegistration).toHaveBeenCalledTimes(5);
    expect(getRpFromContractMock).not.toHaveBeenCalled();
  });
});
// #endregion

// #region submitManagedSignerRotation manager key migration lock
describe("submitManagedSignerRotation [manager key migration lock]", () => {
  const newSignerAddress = "0x2222222222222222222222222222222222222222";
  const { submitRotateSignerTransaction } = jest.requireMock(
    "@/api/helpers/rp-transactions",
  ) as { submitRotateSignerTransaction: jest.Mock };

  it("reverts the claim and rejects when the migration lock is held", async () => {
    ClaimRotationSlot.mockResolvedValue({
      update_rp_registration: { affected_rows: 1 },
    });
    RevertRotationStatus.mockResolvedValue({
      update_rp_registration: { affected_rows: 1 },
    });
    await global.RedisClient?.set(
      `rp-manager-key-migration:rp:${rpId}`,
      "migration-owner",
    );

    const res = await submitManagedSignerRotation({
      client,
      appId,
      newSignerAddress,
    });

    expect(res).toMatchObject({
      ok: false,
      code: "rotation_in_progress",
    });
    expect(ClaimRotationSlot).toHaveBeenCalledTimes(1);
    expect(RevertRotationStatus).toHaveBeenCalledWith({ rp_id: rpId });
    expect(submitRotateSignerTransaction).not.toHaveBeenCalled();
  });

  it("reverts the claim and rejects when Redis is unavailable", async () => {
    ClaimRotationSlot.mockResolvedValue({
      update_rp_registration: { affected_rows: 1 },
    });
    RevertRotationStatus.mockResolvedValue({
      update_rp_registration: { affected_rows: 1 },
    });

    const redis = global.RedisClient;
    global.RedisClient = undefined;

    try {
      const res = await submitManagedSignerRotation({
        client,
        appId,
        newSignerAddress,
      });

      expect(res).toMatchObject({
        ok: false,
        code: "rotation_in_progress",
      });
      expect(ClaimRotationSlot).toHaveBeenCalledTimes(1);
      expect(RevertRotationStatus).toHaveBeenCalledWith({ rp_id: rpId });
      expect(submitRotateSignerTransaction).not.toHaveBeenCalled();
    } finally {
      global.RedisClient = redis;
    }
  });

  it("reverts the claim and rejects when the migration lock read fails", async () => {
    ClaimRotationSlot.mockResolvedValue({
      update_rp_registration: { affected_rows: 1 },
    });
    RevertRotationStatus.mockResolvedValue({
      update_rp_registration: { affected_rows: 1 },
    });

    const redis = global.RedisClient;
    global.RedisClient = {
      get: () => Promise.reject(new Error("simulated Redis outage")),
    } as unknown as typeof global.RedisClient;

    try {
      const res = await submitManagedSignerRotation({
        client,
        appId,
        newSignerAddress,
      });

      expect(res).toMatchObject({
        ok: false,
        code: "rotation_in_progress",
      });
      expect(ClaimRotationSlot).toHaveBeenCalledTimes(1);
      expect(RevertRotationStatus).toHaveBeenCalledWith({ rp_id: rpId });
      expect(submitRotateSignerTransaction).not.toHaveBeenCalled();
    } finally {
      global.RedisClient = redis;
    }
  });
});
// #endregion
