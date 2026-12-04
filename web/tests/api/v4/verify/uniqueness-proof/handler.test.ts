import { Nullifier } from "@worldcoin/idkit-server/nullifier";
import { handleUniquenessProofVerification } from "@/api/v4/verify/uniqueness-proof/handler";
import type { UniquenessProofResponseV4 } from "@/api/v4/verify/request-schema";
import {
  FACE_SEQUENCER_STAGING,
  ORB_SEQUENCER,
  ORB_SEQUENCER_STAGING,
} from "@/lib/constants";
import { LegacyVerificationLevel } from "@/lib/idkit";
import { NextRequest } from "next/server";
import { semaphoreProofParamsMock } from "../../../__mocks__/proof.mock";

// #region Mocks
const FetchActionV4 = jest.fn();
const CreateActionV4 = jest.fn();
const CheckNullifierV4 = jest.fn();
const InsertNullifierV4 = jest.fn();

jest.mock("@/api/v4/verify/graphql/fetch-action-v4.generated", () => ({
  getSdk: () => ({ FetchActionV4 }),
}));

jest.mock("@/api/v4/verify/graphql/create-action-v4.generated", () => ({
  getSdk: () => ({ CreateActionV4 }),
}));

jest.mock("@/api/v4/verify/graphql/check-nullifier-v4.generated", () => ({
  getSdk: () => ({ CheckNullifierV4 }),
}));

jest.mock("@/api/v4/verify/graphql/insert-nullifier-v4.generated", () => ({
  getSdk: () => ({ InsertNullifierV4 }),
}));

jest.mock("@/lib/logger", () => ({
  logger: { info: jest.fn(), warn: jest.fn() },
}));

jest.mock(
  "@/services/posthogClient",
  () => ({
    captureEvent: jest.fn(),
  }),
  { virtual: true },
);

const verifyProofOnChain = jest.fn();

jest.mock("@/api/helpers/temporal-rpc", () => ({
  verifyProofOnChain: (...args: unknown[]) => verifyProofOnChain(...args),
}));
// #endregion

// #region Test Data
const appId = "app_0123456789abcdef0123456789abcdef";
const rpId = "rp_0123456789abcdef";
const mismatchDetail =
  'This proof was generated for the production environment, but this request uses staging. Set environment to "production" or generate a new staging proof.';

const createSequencerResponse = (
  ok: boolean,
  body: Record<string, unknown>,
) => ({
  ok,
  json: jest.fn().mockResolvedValue(body),
});

const request = new NextRequest("http://localhost/api/v4/verify", {
  method: "POST",
});
// #endregion

beforeEach(() => {
  jest.clearAllMocks();
  FetchActionV4.mockResolvedValue({ action_v4: [] });
  CreateActionV4.mockResolvedValue({
    insert_action_v4_one: { id: "action_v4_test", action: "test-action" },
  });
  CheckNullifierV4.mockResolvedValue({ nullifier_v4: [] });
  InsertNullifierV4.mockResolvedValue({
    insert_nullifier_v4_one: { created_at: "2026-01-01T00:00:00.000Z" },
  });
  global.fetch = jest.fn((url: string | URL) => {
    const sequencerUrl = url.toString();

    if (sequencerUrl.startsWith(ORB_SEQUENCER_STAGING)) {
      return Promise.resolve(
        createSequencerResponse(false, { errorId: "invalid_root" }),
      );
    }

    if (sequencerUrl.startsWith(ORB_SEQUENCER)) {
      return Promise.resolve(createSequencerResponse(true, { valid: true }));
    }

    if (sequencerUrl.startsWith(FACE_SEQUENCER_STAGING)) {
      return Promise.resolve(
        createSequencerResponse(false, {
          errorId: "decompressing_proof_error",
        }),
      );
    }

    throw new Error(`Unexpected sequencer URL: ${sequencerUrl}`);
  }) as unknown as typeof fetch;
});

// #region Environment mismatch response
describe("handleUniquenessProofVerification [environment mismatch]", () => {
  it("returns environment_mismatch at the top level when any v3 proof has the wrong environment", async () => {
    const response = await handleUniquenessProofVerification(
      {} as never,
      rpId,
      appId,
      {
        action: "test-action",
        protocol_version: "3.0",
        environment: "staging",
        responses: [
          {
            identifier: LegacyVerificationLevel.Orb,
            signal_hash: semaphoreProofParamsMock.signal_hash,
            merkle_root: semaphoreProofParamsMock.merkle_root,
            nullifier: Nullifier.fromHex(
              semaphoreProofParamsMock.nullifier_hash,
            ),
            proof: semaphoreProofParamsMock.proof,
          },
          {
            identifier: LegacyVerificationLevel.Face,
            signal_hash: semaphoreProofParamsMock.signal_hash,
            merkle_root: semaphoreProofParamsMock.merkle_root,
            nullifier: Nullifier.fromHex(
              semaphoreProofParamsMock.nullifier_hash,
            ),
            proof: semaphoreProofParamsMock.proof,
          },
        ],
      },
      request,
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      success: false,
      code: "environment_mismatch",
      detail: mismatchDetail,
      results: [
        {
          identifier: LegacyVerificationLevel.Orb,
          success: false,
          code: "environment_mismatch",
          detail: mismatchDetail,
          attribute: "environment",
        },
        {
          identifier: LegacyVerificationLevel.Face,
          success: false,
          code: "invalid_proof",
          detail:
            "The provided proof is invalid and it cannot be verified. Please check all inputs and try again.",
        },
      ],
    });
  });
});
// #endregion

// #region Accepted protocol version disclosure
describe("handleUniquenessProofVerification [protocol_version disclosure]", () => {
  it("uses one storage key and response nullifier for v3 re-encodings", async () => {
    const canonicalNullifier = `0x${"0".repeat(63)}a`;
    CheckNullifierV4.mockResolvedValueOnce({
      nullifier_v4: [],
    }).mockResolvedValueOnce({
      nullifier_v4: [{ created_at: "2026-01-01T00:00:00.000Z" }],
    });

    for (const input of ["A", "0x000a"]) {
      const response = await handleUniquenessProofVerification(
        {} as never,
        rpId,
        appId,
        {
          action: "test-action",
          protocol_version: "3.0",
          responses: [
            {
              identifier: LegacyVerificationLevel.Orb,
              signal_hash: semaphoreProofParamsMock.signal_hash,
              merkle_root: semaphoreProofParamsMock.merkle_root,
              nullifier: Nullifier.fromHex(input),
              proof: semaphoreProofParamsMock.proof,
            },
          ],
        },
        request,
      );

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({
        nullifier: canonicalNullifier,
        results: [{ success: true, nullifier: canonicalNullifier }],
      });
    }

    expect(CheckNullifierV4).toHaveBeenNthCalledWith(1, { nullifier: "10" });
    expect(CheckNullifierV4).toHaveBeenNthCalledWith(2, { nullifier: "10" });
    expect(InsertNullifierV4).toHaveBeenCalledTimes(1);
    expect(InsertNullifierV4).toHaveBeenCalledWith({
      action_v4_id: "action_v4_test",
      nullifier: "10",
      protocol_version: "3.0",
    });
    for (const [, request] of (global.fetch as jest.Mock).mock.calls) {
      expect(BigInt(JSON.parse(request.body).nullifierHash)).toBe(10n);
    }
  });

  it("reports 3.0 on a success reached through the legacy sequencer path", async () => {
    const response = await handleUniquenessProofVerification(
      {} as never,
      rpId,
      appId,
      {
        action: "test-action",
        nonce: "1",
        protocol_version: "3.0",
        responses: [
          {
            identifier: LegacyVerificationLevel.Orb,
            signal_hash: semaphoreProofParamsMock.signal_hash,
            merkle_root: semaphoreProofParamsMock.merkle_root,
            nullifier: Nullifier.fromHex(
              semaphoreProofParamsMock.nullifier_hash,
            ),
            proof: semaphoreProofParamsMock.proof,
          },
        ],
      },
      request,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      success: true,
      protocol_version: "3.0",
    });
    // The 3.0 path never forwards the nonce, which is exactly why the accepted
    // version has to be disclosed.
    expect(verifyProofOnChain).not.toHaveBeenCalled();
  });

  it("reports 4.0 on a success reached through the on-chain verifier", async () => {
    process.env.VERIFIER_CONTRACT_ADDRESS = "0xverifier";
    verifyProofOnChain.mockResolvedValue({ success: true });

    const response = await handleUniquenessProofVerification(
      {} as never,
      rpId,
      appId,
      {
        action: "test-action",
        nonce: "1",
        protocol_version: "4.0",
        responses: [
          {
            identifier: "credential",
            signal_hash: "0x0",
            issuer_schema_id: "128",
            nullifier: Nullifier.fromHex("0x02"),
            expires_at_min: "1772584197",
            proof: ["0x1", "0x2", "0x3", "0x4", "0x5"],
          },
        ],
      },
      request,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      success: true,
      protocol_version: "4.0",
      nullifier: `0x${"0".repeat(63)}2`,
      results: [{ success: true, nullifier: `0x${"0".repeat(63)}2` }],
    });
    expect(CheckNullifierV4).toHaveBeenCalledWith({ nullifier: "2" });
    expect(InsertNullifierV4).toHaveBeenCalledWith({
      action_v4_id: "action_v4_test",
      nullifier: "2",
      protocol_version: "4.0",
    });
    // 4.0 binds the nonce as a circuit public input.
    expect(verifyProofOnChain).toHaveBeenCalledWith(
      expect.objectContaining({ nonce: 1n }),
      "0xverifier",
    );
  });

  it("uses the same v4 nullifier for verification and storage with or without 0x", async () => {
    process.env.VERIFIER_CONTRACT_ADDRESS = "0xverifier";
    verifyProofOnChain.mockImplementation(
      async ({ nullifier }: { nullifier: bigint }) => ({
        success: nullifier === 16n,
      }),
    );
    CheckNullifierV4.mockResolvedValueOnce({
      nullifier_v4: [],
    }).mockResolvedValueOnce({
      nullifier_v4: [{ created_at: "2026-01-01T00:00:00.000Z" }],
    });
    const canonicalNullifier = `0x${"0".repeat(62)}10`;
    const proof: Omit<UniquenessProofResponseV4, "nullifier"> = {
      identifier: "credential",
      signal_hash: "0x0",
      issuer_schema_id: "128",
      expires_at_min: "1772584197",
      proof: ["0x1", "0x2", "0x3", "0x4", "0x5"],
    };

    for (const input of ["10", "0x10"]) {
      const response = await handleUniquenessProofVerification(
        {} as never,
        rpId,
        appId,
        {
          action: "test-action",
          nonce: "1",
          protocol_version: "4.0",
          responses: [{ ...proof, nullifier: Nullifier.fromHex(input) }],
        },
        request,
      );

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({
        nullifier: canonicalNullifier,
        results: [{ success: true, nullifier: canonicalNullifier }],
      });
    }

    const replay = await handleUniquenessProofVerification(
      {} as never,
      rpId,
      appId,
      {
        action: "test-action",
        nonce: "1",
        protocol_version: "4.0",
        responses: [{ ...proof, nullifier: Nullifier.fromHex("0xa") }],
      },
      request,
    );

    expect(replay.status).toBe(400);
    expect(verifyProofOnChain).toHaveBeenCalledTimes(3);
    for (const [proofParams] of verifyProofOnChain.mock.calls.slice(0, 2)) {
      expect(proofParams.nullifier).toBe(16n);
    }
    expect(verifyProofOnChain.mock.calls[2][0].nullifier).toBe(10n);
    expect(CheckNullifierV4).toHaveBeenNthCalledWith(1, { nullifier: "16" });
    expect(CheckNullifierV4).toHaveBeenNthCalledWith(2, { nullifier: "16" });
    expect(CheckNullifierV4).toHaveBeenCalledTimes(2);
    expect(InsertNullifierV4).toHaveBeenCalledTimes(1);
    expect(InsertNullifierV4).toHaveBeenCalledWith({
      action_v4_id: "action_v4_test",
      nullifier: "16",
      protocol_version: "4.0",
    });
  });

  it("reports 3.0 when an existing nullifier short-circuits the insert", async () => {
    CheckNullifierV4.mockResolvedValue({
      nullifier_v4: [{ created_at: "2026-01-01T00:00:00.000Z" }],
    });

    const response = await handleUniquenessProofVerification(
      {} as never,
      rpId,
      appId,
      {
        action: "test-action",
        nonce: "1",
        protocol_version: "3.0",
        responses: [
          {
            identifier: LegacyVerificationLevel.Orb,
            signal_hash: semaphoreProofParamsMock.signal_hash,
            merkle_root: semaphoreProofParamsMock.merkle_root,
            nullifier: Nullifier.fromHex(
              semaphoreProofParamsMock.nullifier_hash,
            ),
            proof: semaphoreProofParamsMock.proof,
          },
        ],
      },
      request,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      success: true,
      protocol_version: "3.0",
    });
    expect(InsertNullifierV4).not.toHaveBeenCalled();
  });
});
// #endregion

// #region Automatic action metadata
describe("handleUniquenessProofVerification [automatic action metadata]", () => {
  const legacyResponse = {
    identifier: LegacyVerificationLevel.Orb,
    signal_hash: semaphoreProofParamsMock.signal_hash,
    merkle_root: semaphoreProofParamsMock.merkle_root,
    nullifier: Nullifier.fromHex(semaphoreProofParamsMock.nullifier_hash),
    proof: semaphoreProofParamsMock.proof,
  };

  it("creates a v3 action without persisting the caller's description", async () => {
    const response = await handleUniquenessProofVerification(
      {} as never,
      rpId,
      appId,
      {
        action: "test-action",
        action_description: "A description from a proof submitter",
        protocol_version: "3.0",
        responses: [legacyResponse],
      },
      request,
    );

    expect(response.status).toBe(200);
    expect(CreateActionV4).toHaveBeenCalledWith({
      rp_id: rpId,
      action: "test-action",
      description: "",
      environment: "production",
    });
    expect(InsertNullifierV4).toHaveBeenCalledTimes(1);
  });

  it("keeps sandbox action creation and nullifier storage without persisting metadata", async () => {
    process.env.VERIFIER_CONTRACT_ADDRESS_STAGING = "0xstaging-verifier";
    verifyProofOnChain.mockResolvedValue({ success: true });

    const response = await handleUniquenessProofVerification(
      {} as never,
      rpId,
      appId,
      {
        action: "test-action",
        action_description: "A description from a proof submitter",
        nonce: "1",
        protocol_version: "4.0",
        environment: "sandbox",
        responses: [
          {
            identifier: "proof_of_human",
            signal_hash: "0x0",
            issuer_schema_id: "128",
            nullifier: Nullifier.fromHex("0x02"),
            expires_at_min: "1772584197",
            proof: ["0x1", "0x2", "0x3", "0x4", "0x5"],
          },
        ],
      },
      request,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      success: true,
      environment: "sandbox",
    });
    expect(CreateActionV4).toHaveBeenCalledWith({
      rp_id: rpId,
      action: "test-action",
      description: "",
      environment: "staging",
    });
    expect(InsertNullifierV4).toHaveBeenCalledWith({
      action_v4_id: "action_v4_test",
      nullifier: "2",
      protocol_version: "4.0",
    });
  });

  it("preserves an existing action's description and identity", async () => {
    const existingAction = {
      id: "action_v4_existing",
      action: "test-action",
      description: "Description configured by the app owner",
    };
    FetchActionV4.mockResolvedValue({ action_v4: [existingAction] });

    const response = await handleUniquenessProofVerification(
      {} as never,
      rpId,
      appId,
      {
        action: "test-action",
        action_description: "A replacement from a proof submitter",
        protocol_version: "3.0",
        responses: [legacyResponse],
      },
      request,
    );

    expect(response.status).toBe(200);
    expect(CreateActionV4).not.toHaveBeenCalled();
    expect(existingAction.description).toBe(
      "Description configured by the app owner",
    );
    expect(InsertNullifierV4).toHaveBeenCalledWith({
      action_v4_id: existingAction.id,
      nullifier: legacyResponse.nullifier.toBigInt().toString(),
      protocol_version: "3.0",
    });
  });

  it("does not create action metadata or store a nullifier when proof verification fails", async () => {
    process.env.VERIFIER_CONTRACT_ADDRESS = "0xverifier";
    verifyProofOnChain.mockResolvedValue({ success: false });

    const response = await handleUniquenessProofVerification(
      {} as never,
      rpId,
      appId,
      {
        action: "test-action",
        action_description: "Unverified metadata",
        nonce: "1",
        protocol_version: "4.0",
        responses: [
          {
            identifier: "proof_of_human",
            signal_hash: "0x0",
            issuer_schema_id: "1",
            nullifier: Nullifier.fromHex("0x02"),
            expires_at_min: "1772584197",
            proof: ["0x1", "0x2", "0x3", "0x4", "0x5"],
          },
        ],
      },
      request,
    );

    expect(response.status).toBe(400);
    expect(CreateActionV4).not.toHaveBeenCalled();
    expect(InsertNullifierV4).not.toHaveBeenCalled();
  });
});
// #endregion
