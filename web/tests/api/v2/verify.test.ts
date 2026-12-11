import { POST } from "@/api/v2/verify";
import { FACE_SEQUENCER_STAGING, ORB_SEQUENCER_STAGING } from "@/lib/constants";
import { LegacyVerificationLevel } from "@/lib/idkit";
import { NextRequest } from "next/server";
import { semaphoreProofParamsMock } from "../__mocks__/proof.mock";

// #region Mocks
jest.mock("../../../api/helpers/graphql", () => ({
  getAPIServiceGraphqlClient: jest.fn().mockResolvedValue({}),
}));
const FetchAppAction = jest.fn();
const AtomicUpsertNullifier = jest.fn();

jest.mock(
  "../../../api/v2/verify/graphql/fetch-app-action.generated",
  jest.fn(() => ({
    getSdk: () => ({
      FetchAppAction,
    }),
  })),
);

jest.mock(
  "../../../api/v2/verify/graphql/atomic-upsert-nullifier.generated",
  jest.fn(() => ({
    getSdk: () => ({
      AtomicUpsertNullifier,
    }),
  })),
);

jest.mock("../../../lib/logger", () => ({
  logger: {
    error: jest.fn(),
    warn: jest.fn(),
    info: jest.fn(),
  },
}));

jest.mock("../../../services/posthogClient", () => ({
  captureEvent: jest.fn(),
}));

global.fetch = jest.fn(() =>
  Promise.resolve({
    json: jest.fn(() => Promise.resolve({})),
    ok: true,
    status: 200,
  }),
) as jest.Mock;

const mockFetch = (params: {
  body: Record<string, any>;
  ok: boolean;
  status: number;
  text?: string;
}) => {
  (fetch as jest.Mock).mockImplementationOnce(() =>
    Promise.resolve({
      json: jest.fn(() => Promise.resolve(params.body)),
      text: jest.fn(() => Promise.resolve(params.text ?? "")),
      ok: params.ok,
      status: params.status,
    }),
  );
};
// #endregion

// #region Test data
const getUrl = (app_id: string) =>
  new URL(`/api/v2/verify/${app_id}`, "http://localhost:3000");

const validBody = {
  ...semaphoreProofParamsMock,
  signal: undefined,
  action: "verify",
};

const createMockRequest = (
  url: URL | RequestInfo,
  body: Record<string, any>,
) => {
  return new NextRequest(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
};

const stagingAppId = "app_staging_112233445566778";
const stagingActionId = "action_staging_112233445566778";

const validNullifier = {
  uses: 0,
  nullifier_hash: semaphoreProofParamsMock.nullifier_hash,
  created_at: "2023-08-12T20:00:00.000Z",
};

const validAction = {
  id: stagingActionId,
  action: "verify",
  max_verifications: 0,
  external_nullifier:
    "0x1c75ff6366690115808bd58e4c6e3342068088703dffa0a0ee07f55892bb10bd",
  status: "active",
  nullifiers: [validNullifier],
};

const validApp = {
  is_banned: false,
  id: stagingAppId,
  is_staging: true,
  engine: "cloud",
  actions: [validAction],
};

const validOnchainApp = {
  id: stagingAppId,
  is_staging: true,
  engine: "onchain",
};

afterEach(() => {
  jest.resetAllMocks();
});
// #endregion

// #region Success cases
describe("/api/v2/verify", () => {
  it.each([
    [LegacyVerificationLevel.Orb, ORB_SEQUENCER_STAGING],
    [LegacyVerificationLevel.Selfie, FACE_SEQUENCER_STAGING],
  ])("can verify %s proof", async (verificationLevel, sequencer) => {
    const mockReq = createMockRequest(getUrl(stagingAppId), {
      ...validBody,
      verification_level: verificationLevel,
    });
    const ctx = { params: Promise.resolve({ app_id: stagingAppId }) };

    const fetchAppResponse = {
      app: [
        {
          ...validApp,
          actions: [{ ...validAction, nullifiers: [] }],
        },
      ],
    };

    // NOTE: mock for the fetch in verifyProof
    mockFetch({
      body: { valid: true },
      ok: true,
      status: 200,
    });

    FetchAppAction.mockResolvedValue(fetchAppResponse);

    AtomicUpsertNullifier.mockResolvedValue({
      update_nullifier: {
        affected_rows: 1,
        returning: [
          {
            nullifier_hash: semaphoreProofParamsMock.nullifier_hash,
            created_at: validNullifier.created_at,
            uses: 1,
          },
        ],
      },
    });

    const response = await POST(mockReq, ctx);
    expect(response.status).toBe(200);
    expect(fetch).toHaveBeenCalledWith(
      `${sequencer}/v2/semaphore-proof/verify`,
      expect.objectContaining({ method: "POST" }),
    );
    const body = await response.json();

    expect(body).toEqual({
      success: true,
      uses: 1,
      message: "Proof verified successfully",
      action: validBody.action,
      created_at: validNullifier.created_at,
      max_uses: 0,
      verification_level: verificationLevel,
      nullifier_hash: semaphoreProofParamsMock.nullifier_hash,
    });
  });

  it("stores the nullifier canonically so hex re-encodings collide on the unique constraint (#3771261)", async () => {
    // Same nullifier, uppercased — a dedup/limit-bypass re-encoding.
    const reEncoded =
      "0x" + semaphoreProofParamsMock.nullifier_hash.slice(2).toUpperCase();
    const mockReq = createMockRequest(getUrl(stagingAppId), {
      ...validBody,
      nullifier_hash: reEncoded,
    });
    const ctx = { params: Promise.resolve({ app_id: stagingAppId }) };

    mockFetch({ body: { valid: true }, ok: true, status: 200 });

    FetchAppAction.mockResolvedValue({
      app: [{ ...validApp, actions: [{ ...validAction, nullifiers: [] }] }],
    });
    AtomicUpsertNullifier.mockResolvedValue({
      update_nullifier: {
        affected_rows: 1,
        returning: [
          {
            nullifier_hash: semaphoreProofParamsMock.nullifier_hash,
            created_at: validNullifier.created_at,
            uses: 1,
          },
        ],
      },
    });

    const response = await POST(mockReq, ctx);
    expect(response.status).toBe(200);
    // The re-encoding must be persisted as the canonical lowercase value, so it
    // hits the same unique_nullifier_hash row instead of creating a sibling.
    expect(AtomicUpsertNullifier).toHaveBeenCalledWith(
      expect.objectContaining({
        nullifier_hash: semaphoreProofParamsMock.nullifier_hash,
        nullifier_hash_int: BigInt(
          semaphoreProofParamsMock.nullifier_hash,
        ).toString(),
      }),
    );
    expect(FetchAppAction).toHaveBeenCalledWith(
      expect.objectContaining({
        nullifier_hash_int: BigInt(
          semaphoreProofParamsMock.nullifier_hash,
        ).toString(),
      }),
    );
    const verifierBody = JSON.parse(
      (global.fetch as jest.Mock).mock.calls[0][1].body,
    );
    expect(BigInt(verifierBody.nullifierHash)).toBe(
      BigInt(semaphoreProofParamsMock.nullifier_hash),
    );
  });

  it("returns a structured 400 (not a 500) for an over-width nullifier_hash", async () => {
    // A valid 64-nibble nullifier with "00" appended (66 nibbles). decode would
    // read only the first 32 bytes and let verifyProof pass, then the
    // canonicalizer's toBeHex(..., 32) would overflow to a 500 — the schema
    // length bound rejects it up front with a structured 400 instead.
    const overWide =
      "0x" + semaphoreProofParamsMock.nullifier_hash.slice(2) + "00";
    const mockReq = createMockRequest(getUrl(stagingAppId), {
      ...validBody,
      nullifier_hash: overWide,
    });
    const ctx = { params: Promise.resolve({ app_id: stagingAppId }) };

    mockFetch({ body: { valid: true }, ok: true, status: 200 });
    FetchAppAction.mockResolvedValue({
      app: [{ ...validApp, actions: [{ ...validAction, nullifiers: [] }] }],
    });

    const response = await POST(mockReq, ctx);
    expect(response.status).toBe(400);
    // Rejected before the nullifier is ever stored.
    expect(AtomicUpsertNullifier).not.toHaveBeenCalled();
  });

  it("rejects a nullifier outside the field before duplicate lookup or verification", async () => {
    const response = await POST(
      createMockRequest(getUrl(stagingAppId), {
        ...validBody,
        nullifier_hash:
          "0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001",
      }),
      { params: Promise.resolve({ app_id: stagingAppId }) },
    );
    expect(response.status).toBe(400);
    expect(FetchAppAction).not.toHaveBeenCalled();
    expect(AtomicUpsertNullifier).not.toHaveBeenCalled();
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("can verify onchain action", async () => {
    const mockReq = createMockRequest(getUrl(stagingAppId), validBody);
    const ctx = { params: Promise.resolve({ app_id: stagingAppId }) };

    const fetchAppResponse = {
      app: [
        {
          ...validOnchainApp,
          actions: [{ ...validAction, nullifiers: [] }],
        },
      ],
    };

    // NOTE: mock for the fetch in verifyProof
    mockFetch({
      body: { valid: true },
      ok: true,
      status: 200,
    });

    FetchAppAction.mockResolvedValue(fetchAppResponse);

    AtomicUpsertNullifier.mockResolvedValue({
      update_nullifier: {
        affected_rows: 1,
        returning: [
          {
            nullifier_hash: semaphoreProofParamsMock.nullifier_hash,
            created_at: validNullifier.created_at,
            uses: 1,
          },
        ],
      },
    });

    const response = await POST(mockReq, ctx);
    expect(response.status).toBe(200);
    const body = await response.json();

    expect(body).toEqual({
      success: true,
      uses: 1,
      message: "This action runs on-chain and shouldn't be verified here.",
      action: validBody.action,
      created_at: validNullifier.created_at,
      max_uses: 0,
      verification_level: LegacyVerificationLevel.Orb,
      nullifier_hash: semaphoreProofParamsMock.nullifier_hash,
    });
  });

  it("can verify without a signal", async () => {
    const mockReq = createMockRequest(getUrl(stagingAppId), {
      ...validBody,
      signal_hash: undefined,
    });

    const ctx = { params: Promise.resolve({ app_id: stagingAppId }) };

    const fetchAppResponse = {
      app: [
        {
          ...validApp,
          actions: [{ ...validAction, nullifiers: [] }],
        },
      ],
    };

    FetchAppAction.mockResolvedValue(fetchAppResponse);

    // NOTE: mock for the fetch in verifyProof
    mockFetch({
      body: { valid: true },
      ok: true,
      status: 200,
    });

    AtomicUpsertNullifier.mockResolvedValue({
      update_nullifier: {
        affected_rows: 1,
        returning: [
          {
            nullifier_hash: semaphoreProofParamsMock.nullifier_hash,
            created_at: validNullifier.created_at,
            uses: 1,
          },
        ],
      },
    });

    const response = await POST(mockReq, ctx);
    expect(response.status).toBe(200);
    const body = await response.json();

    expect(body).toEqual({
      success: true,
      uses: 1,
      action: validBody.action,
      message: "Proof verified successfully",
      created_at: validNullifier.created_at,
      max_uses: 0,
      verification_level: LegacyVerificationLevel.Orb,
      nullifier_hash: semaphoreProofParamsMock.nullifier_hash,
    });
  });

  it("sets default value if signal_hash is not provided", async () => {
    // NOTE: We are assuming that default flow will finish successfully if default value is provided instead of undefined

    const mockReq = createMockRequest(getUrl(stagingAppId), {
      ...validBody,
      signal_hash: undefined,
    });

    const ctx = { params: Promise.resolve({ app_id: stagingAppId }) };

    const fetchAppResponse = {
      app: [
        {
          ...validApp,
          actions: [{ ...validAction, nullifiers: [] }],
        },
      ],
    };

    FetchAppAction.mockResolvedValue(fetchAppResponse);

    // NOTE: mock for the fetch in verifyProof
    mockFetch({
      body: { valid: true },
      ok: true,
      status: 200,
    });

    AtomicUpsertNullifier.mockResolvedValue({
      update_nullifier: {
        affected_rows: 1,
        returning: [
          {
            nullifier_hash: semaphoreProofParamsMock.nullifier_hash,
            created_at: validNullifier.created_at,
            uses: 1,
          },
        ],
      },
    });

    const response = await POST(mockReq, ctx);
    expect(response.status).toBe(200);
    const body = await response.json();

    expect(body).toEqual({
      success: true,
      uses: 1,
      message: "Proof verified successfully",
      action: validBody.action,
      created_at: validNullifier.created_at,
      max_uses: 0,
      verification_level: LegacyVerificationLevel.Orb,
      nullifier_hash: semaphoreProofParamsMock.nullifier_hash,
    });
  });
});
// #endregion

// #region Error cases
describe("/api/v2/verify [error cases]", () => {
  it.each(["constructor", "__proto__", "toString"])(
    "strips unknown JSON key %s before app lookup",
    async (key) => {
      FetchAppAction.mockResolvedValue({ app: [] });
      const response = await POST(
        createMockRequest(getUrl(stagingAppId), { ...validBody, [key]: {} }),
        { params: Promise.resolve({ app_id: stagingAppId }) },
      );

      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({
        code: "not_found",
        attribute: null,
      });
      expect(FetchAppAction).toHaveBeenCalledWith(
        expect.objectContaining({ action: validBody.action }),
      );
      expect(AtomicUpsertNullifier).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it("returns not found when app is excluded from active app lookup", async () => {
    const mockReq = createMockRequest(getUrl(stagingAppId), validBody);
    const ctx = { params: Promise.resolve({ app_id: stagingAppId }) };

    FetchAppAction.mockResolvedValue({ app: [] });

    const response = await POST(mockReq, ctx);

    expect(response.status).toBe(404);
    expect(fetch).not.toHaveBeenCalled();
    const body = await response.json();
    expect(body).toEqual({
      attribute: null,
      code: "not_found",
      detail: "App not found. App may be no longer active.",
      app_id: stagingAppId,
    });
  });

  it("action inactive or not found", async () => {
    const mockReq = createMockRequest(getUrl(stagingAppId), validBody);
    const ctx = { params: Promise.resolve({ app_id: stagingAppId }) };

    const fetchAppResponse = {
      app: [
        {
          ...validApp,
          actions: [],
        },
      ],
    };

    FetchAppAction.mockResolvedValue(fetchAppResponse);
    const response = await POST(mockReq, ctx);
    expect(response.status).toBe(400);
    const body = await response.json();

    expect(body).toEqual({
      attribute: "action",
      code: "invalid_action",
      detail: "Action not found.",
      app_id: stagingAppId,
    });
  });

  it("prevent duplicates (uniqueness check)", async () => {
    const mockReq = createMockRequest(getUrl(stagingAppId), validBody);
    const ctx = { params: Promise.resolve({ app_id: stagingAppId }) };

    const fetchAppResponse = {
      app: [
        {
          ...validApp,
          actions: [
            {
              ...validAction,
              max_verifications: 1,
              nullifiers: [
                {
                  ...validNullifier,
                  uses: 1,
                },
              ],
            },
          ],
        },
      ],
    };

    FetchAppAction.mockResolvedValue(fetchAppResponse);
    const response = await POST(mockReq, ctx);
    expect(response.status).toBe(400);
    const body = await response.json();

    expect(body).toEqual({
      attribute: null,
      code: "max_verifications_reached",
      detail: "This person has already verified for this action.",
      app_id: stagingAppId,
    });
  });

  it("cannot verify if reached max number of verifications", async () => {
    const mockReq = createMockRequest(getUrl(stagingAppId), validBody);
    const ctx = { params: Promise.resolve({ app_id: stagingAppId }) };

    const fetchAppResponse = {
      app: [
        {
          ...validApp,
          actions: [
            {
              ...validAction,
              max_verifications: 2,
              nullifiers: [
                {
                  ...validNullifier,
                  uses: 2,
                },
              ],
            },
          ],
        },
      ],
    };

    FetchAppAction.mockResolvedValue(fetchAppResponse);
    const response = await POST(mockReq, ctx);
    expect(response.status).toBe(400);
    const body = await response.json();

    expect(body).toEqual({
      attribute: null,
      code: "max_verifications_reached",
      detail:
        "This person has already verified for this action the maximum number of times (2).",
      app_id: stagingAppId,
    });
  });

  it("cannot verify without required parameters", async () => {
    const mockReq = createMockRequest(getUrl(stagingAppId), {
      ...validBody,
      nullifier_hash: undefined,
    });

    const ctx = { params: Promise.resolve({ app_id: stagingAppId }) };

    const response = await POST(mockReq, ctx);
    expect(response.status).toBe(400);
    const body = await response.json();

    expect(body).toEqual({
      attribute: "nullifier_hash",
      code: "validation_error",
      detail: "This attribute is required.",
    });
  });

  it("parameter parsing error", async () => {
    const mockReq = createMockRequest(getUrl(stagingAppId), validBody);
    const ctx = { params: Promise.resolve({ app_id: "" }) };
    const response = await POST(mockReq, ctx);
    expect(response.status).toBe(400);
    const body = await response.json();

    expect(body).toEqual({
      attribute: "app_id",
      code: "required",
      detail: "This attribute is required.",
    });
  });

  it("throws error if proof is valid but nullifier cannot be inserted", async () => {
    const mockReq = createMockRequest(getUrl(stagingAppId), validBody);
    const ctx = { params: Promise.resolve({ app_id: stagingAppId }) };

    const fetchAppResponse = {
      app: [
        {
          ...validApp,
          actions: [{ ...validAction, nullifiers: [] }],
        },
      ],
    };

    FetchAppAction.mockResolvedValue(fetchAppResponse);

    // NOTE: mock for the fetch in verifyProof
    mockFetch({
      body: { valid: true },
      ok: true,
      status: 200,
    });

    AtomicUpsertNullifier.mockResolvedValue({
      update_nullifier: {
        affected_rows: 1,
        returning: null,
      },
    });

    const response = await POST(mockReq, ctx);
    expect(response.status).toBe(400);
    const body = await response.json();

    expect(body).toEqual({
      attribute: null,
      code: "verification_error",
      detail: "There was an error upserting the nullifier.",
      app_id: stagingAppId,
    });
  });

  it("invalid merkle root", async () => {
    const mockReq = createMockRequest(getUrl(stagingAppId), validBody);
    const ctx = { params: Promise.resolve({ app_id: stagingAppId }) };

    const fetchAppResponse = {
      app: [
        {
          ...validApp,
          actions: [{ ...validAction, nullifiers: [] }],
        },
      ],
    };

    FetchAppAction.mockResolvedValue(fetchAppResponse);

    // NOTE: mock for the fetch in verifyProof
    mockFetch({
      body: {
        errorId: "invalid_root",
        errorMessage: "The provided Merkle root is invalid",
      },
      ok: false,
      status: 400,
    });

    const response = await POST(mockReq, ctx);
    expect(response.status).toBe(400);
    const body = await response.json();

    expect(body).toEqual({
      attribute: null,
      code: "invalid_merkle_root",
      detail:
        "The provided Merkle root is invalid. User appears to be unverified.",
      app_id: stagingAppId,
    });
  });

  it("should return error if signal_hash format is invalid", async () => {
    const invalidVariants = [
      "0x12345678901234567890123456789012345678901234567890123456789012__",
    ];

    let bodies: Array<Record<"attribute" | "code" | "detail", string>> = [];

    for (const signal_hash of invalidVariants) {
      const mockReq = createMockRequest(getUrl(stagingAppId), {
        ...validBody,
        signal_hash,
      });

      const ctx = { params: Promise.resolve({ app_id: stagingAppId }) };

      const fetchAppResponse = {
        app: [
          {
            ...validApp,
            actions: [{ ...validAction, nullifiers: [] }],
          },
        ],
      };

      FetchAppAction.mockResolvedValue(fetchAppResponse);

      // NOTE: mock for the fetch in verifyProof
      mockFetch({
        body: {
          status: "mined",
        },
        ok: true,
        status: 200,
      });

      AtomicUpsertNullifier.mockResolvedValue({
        update_nullifier: {
          affected_rows: 1,
          returning: [
            {
              nullifier_hash: semaphoreProofParamsMock.nullifier_hash,
              created_at: validNullifier.created_at,
            },
          ],
        },
      });

      const response = await POST(mockReq, ctx);
      expect(response.status).toBe(400);
      const body = await response.json();
      bodies.push(body);
    }

    expect(bodies[0]).toEqual({
      code: "validation_error",
      detail: "Invalid signal_hash.",
      attribute: "signal_hash",
    });
  });

  it("invalid proof", async () => {
    const mockReq = createMockRequest(getUrl(stagingAppId), validBody);
    const ctx = { params: Promise.resolve({ app_id: stagingAppId }) };

    const fetchAppResponse = {
      app: [
        {
          ...validApp,
          actions: [{ ...validAction, nullifiers: [] }],
        },
      ],
    };

    FetchAppAction.mockResolvedValue(fetchAppResponse);

    // NOTE: mock for the fetch in verifyProof
    mockFetch({
      body: {
        errorId: "decompressing_proof_error",
        errorMessage: "Invalid proof",
      },
      ok: false,
      status: 400,
    });

    const response = await POST(mockReq, ctx);
    expect(response.status).toBe(400);
    const body = await response.json();

    expect(body).toEqual({
      attribute: null,
      code: "invalid_proof",
      detail:
        "The provided proof is invalid and it cannot be verified. Please check all inputs and try again.",
      app_id: stagingAppId,
    });
  });

  it("uses default max_age when not provided", async () => {
    const stagingAppId = "app_staging_558238f8f6380338449a552aeffccf29";
    const ctx = { params: Promise.resolve({ app_id: stagingAppId }) };

    const mockReq = createMockRequest(getUrl(stagingAppId), {
      ...semaphoreProofParamsMock,
      action: "action_verify",
      verification_level: LegacyVerificationLevel.Device,
      // Note: max_age is not provided
    });

    const fetchAppResponse = {
      app: [
        {
          ...validApp,
          actions: [{ ...validAction, nullifiers: [] }],
        },
      ],
    };

    // Mock the fetch for verifyProof
    mockFetch({
      body: { valid: true },
      ok: true,
      status: 200,
    });

    FetchAppAction.mockResolvedValue(fetchAppResponse);
    AtomicUpsertNullifier.mockResolvedValue({
      update_nullifier: {
        returning: [
          {
            uses: 1,
            nullifier_hash: semaphoreProofParamsMock.nullifier_hash,
            created_at: "2024-01-01T00:00:00.000Z",
          },
        ],
      },
    });

    const response = await POST(mockReq, ctx);
    expect(response.status).toBe(200);

    // Check that the fetch was called with the default max_age (7 days = 604800 seconds)
    expect(fetch).toHaveBeenCalledWith(
      expect.stringContaining("/v2/semaphore-proof/verify"),
      expect.objectContaining({
        method: "POST",
        body: expect.stringContaining('"maxRootAgeSeconds":604800'),
      }),
    );
  });

  it("uses provided max_age when specified", async () => {
    const stagingAppId = "app_staging_558238f8f6380338449a552aeffccf29";
    const ctx = { params: Promise.resolve({ app_id: stagingAppId }) };
    const customMaxAge = 7200; // 2 hours

    const mockReq = createMockRequest(getUrl(stagingAppId), {
      ...semaphoreProofParamsMock,
      action: "action_verify",
      verification_level: LegacyVerificationLevel.Device,
      max_age: customMaxAge,
    });

    const fetchAppResponse = {
      app: [
        {
          ...validApp,
          actions: [{ ...validAction, nullifiers: [] }],
        },
      ],
    };

    // Mock the fetch for verifyProof
    mockFetch({
      body: { valid: true },
      ok: true,
      status: 200,
    });

    FetchAppAction.mockResolvedValue(fetchAppResponse);
    AtomicUpsertNullifier.mockResolvedValue({
      update_nullifier: {
        returning: [
          {
            uses: 1,
            nullifier_hash: semaphoreProofParamsMock.nullifier_hash,
            created_at: "2024-01-01T00:00:00.000Z",
          },
        ],
      },
    });

    const response = await POST(mockReq, ctx);
    expect(response.status).toBe(200);

    // Check that the fetch was called with the provided max_age
    expect(fetch).toHaveBeenCalledWith(
      expect.stringContaining("/v2/semaphore-proof/verify"),
      expect.objectContaining({
        method: "POST",
        body: expect.stringContaining(`"maxRootAgeSeconds":${customMaxAge}`),
      }),
    );
  });
});
// #endregion

// #region Banned apps
describe("/api/v2/verify [banned apps]", () => {
  it("rejects a banned app before verification or nullifier writes", async () => {
    const appId = "app_0123456789abcdef0123456789abcdef";
    FetchAppAction.mockResolvedValue({
      app: [{ ...validApp, id: appId, is_banned: true }],
    });
    const response = await POST(
      createMockRequest(getUrl(appId), {
        ...validBody,
        verification_level: LegacyVerificationLevel.Orb,
      }),
      { params: Promise.resolve({ app_id: appId }) },
    );
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: "not_found" });
    expect(fetch).not.toHaveBeenCalled();
    expect(AtomicUpsertNullifier).not.toHaveBeenCalled();
  });
});
// #endregion
