import { POST as proofContext } from "@/api/v4/proof-context/[id]";
import { POST as verify } from "@/api/v4/verify";
import { NextRequest } from "next/server";

// #region Mocks
const FetchRpRegistration = jest.fn();
const FetchRpRegistrationByRpId = jest.fn();
const FetchAppMetadata = jest.fn();
const FetchActionV4 = jest.fn();
const CreateActionV4 = jest.fn();
const CheckNullifierV4 = jest.fn();
const InsertNullifierV4 = jest.fn();
const verifyProofOnChain = jest.fn();
const verifySessionProofOnChain = jest.fn();

jest.mock("@/api/helpers/graphql", () => ({
  getAPIServiceGraphqlClient: jest.fn().mockResolvedValue({}),
}));
jest.mock("@/lib/logger", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock("@/services/posthogClient", () => ({ captureEvent: jest.fn() }), {
  virtual: true,
});
jest.mock("@/api/helpers/graphql/fetch-rp-registration.generated", () => ({
  getSdk: () => ({ FetchRpRegistration, FetchRpRegistrationByRpId }),
}));
jest.mock(
  "@/api/v4/proof-context/[id]/graphql/fetch-app-metadata.generated",
  () => ({
    getSdk: () => ({ FetchAppMetadata }),
  }),
);
jest.mock(
  "@/api/v4/proof-context/[id]/graphql/fetch-action-v4.generated",
  () => ({
    getSdk: () => ({ FetchActionV4 }),
  }),
);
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
jest.mock("@/api/helpers/temporal-rpc", () => ({
  verifyProofOnChain: (...args: unknown[]) => verifyProofOnChain(...args),
  verifySessionProofOnChain: (...args: unknown[]) =>
    verifySessionProofOnChain(...args),
}));
// #endregion

// #region Test Data
const appId = "app_0123456789abcdef0123456789abcdef";
const rpId = "rp_0123456789abcdef";
const makeRegistration = (is_banned = true) => ({
  app_id: appId,
  rp_id: rpId,
  status: "registered",
  app: {
    id: appId,
    status: "active",
    is_archived: false,
    deleted_at: null,
    is_banned,
    app_metadata: [],
  },
});
const setBanned = (banned: boolean) => {
  const result = { rp_registration: [makeRegistration(banned)] };
  FetchRpRegistration.mockResolvedValue(result);
  FetchRpRegistrationByRpId.mockResolvedValue(result);
};
const request = (body: unknown) =>
  new NextRequest("http://localhost/api/v4", {
    method: "POST",
    body: JSON.stringify(body),
  });
const proofBody = (session: boolean) => ({
  protocol_version: "4.0",
  nonce: "1",
  ...(session ? { session_id: "0x1" } : { action: "verify" }),
  responses: [
    {
      identifier: "proof_of_human",
      issuer_schema_id: 1,
      signal_hash: "0x0",
      expires_at_min: 1999999999,
      proof: ["0x1", "0x2", "0x3", "0x4", "0x5"],
      ...(session
        ? { session_nullifier: ["0x1", "0x2"] }
        : { nullifier: "0x2" }),
    },
  ],
});
// #endregion

beforeEach(() => {
  jest.clearAllMocks();
  process.env.VERIFIER_CONTRACT_ADDRESS =
    "0x1111111111111111111111111111111111111111";
  setBanned(true);
  FetchActionV4.mockResolvedValue({ action_v4: [] });
  FetchAppMetadata.mockResolvedValue({
    app_by_pk: {
      app_metadata: [],
      verified_app_metadata: [
        { name: "Verified app", logo_img_url: "", integration_url: "" },
      ],
    },
  });
  // An invalid proof demonstrates that allowed apps reach the real verification flow.
  verifyProofOnChain.mockResolvedValue({ success: false });
  verifySessionProofOnChain.mockResolvedValue({ success: false });
});

// #region Ban enforcement
describe("v4 proof context [app bans]", () => {
  it.each([appId, rpId])(
    "rejects banned apps via %s before fetching branding",
    async (id) => {
      const response = await proofContext(request({ action: "verify" }), {
        params: Promise.resolve({ id }),
      });
      expect(response.status).toBe(404);
      const body = await response.json();
      expect(body).toMatchObject({ code: "not_found" });
      expect(body).not.toHaveProperty("name");
      expect(body).not.toHaveProperty("verified_app_logo");
      expect(FetchAppMetadata).not.toHaveBeenCalled();
      expect(FetchActionV4).not.toHaveBeenCalled();
    },
  );

  it("returns verified metadata for an unbanned app", async () => {
    setBanned(false);
    const response = await proofContext(request({}), {
      params: Promise.resolve({ id: appId }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      name: "Verified app",
      is_verified: true,
    });
  });
});

describe("v4 verification [app bans]", () => {
  it.each([
    [appId, false],
    [rpId, false],
    [appId, true],
    [rpId, true],
  ] as const)("rejects banned app via %s (session=%s)", async (id, session) => {
    const response = await verify(request(proofBody(session)), {
      params: Promise.resolve({ app_id: id }),
    });
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: "not_found" });
    expect(verifyProofOnChain).not.toHaveBeenCalled();
    expect(verifySessionProofOnChain).not.toHaveBeenCalled();
    expect(FetchActionV4).not.toHaveBeenCalled();
    expect(CreateActionV4).not.toHaveBeenCalled();
    expect(CheckNullifierV4).not.toHaveBeenCalled();
    expect(InsertNullifierV4).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    "rechecks the ban on each request (session=%s)",
    async (session) => {
      setBanned(false);
      const response = await verify(request(proofBody(session)), {
        params: Promise.resolve({ app_id: rpId }),
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({
        code: "all_verifications_failed",
      });
      const rpc = session ? verifySessionProofOnChain : verifyProofOnChain;
      expect(rpc).toHaveBeenCalledTimes(1);
      setBanned(true);
      const bannedResponse = await verify(request(proofBody(session)), {
        params: Promise.resolve({ app_id: rpId }),
      });
      expect(bannedResponse.status).toBe(404);
      expect(rpc).toHaveBeenCalledTimes(1);
    },
  );
});
// #endregion
