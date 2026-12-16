import { Nullifier } from "@worldcoin/idkit-server/nullifier";
import { handleUniquenessProofVerification } from "@/api/v4/verify/uniqueness-proof/handler";
import { ORB_SEQUENCER, ORB_SEQUENCER_STAGING } from "@/lib/constants";
import { logger } from "@/lib/logger";
import ddTrace from "dd-trace";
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
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

const captureEvent = jest.fn();
jest.mock(
  "@/services/posthogClient",
  () => ({ captureEvent: (...args: unknown[]) => captureEvent(...args) }),
  { virtual: true },
);

jest.mock("dd-trace", () => ({
  __esModule: true,
  default: { dogstatsd: { increment: jest.fn() } },
}));
// #endregion

// #region Test Data
const appId = "app_0123456789abcdef0123456789abcdef";
const rpId = "rp_0123456789abcdef";
const provekitProof = "prvk1_secret-provekit-proof";

const request = new NextRequest("http://localhost/api/v4/verify", {
  method: "POST",
});

const sequencerResponse = (status: number, body?: unknown) => ({
  ok: status >= 200 && status < 300,
  status,
  json:
    body === undefined
      ? jest.fn().mockRejectedValue(new SyntaxError("Unexpected end of JSON"))
      : jest.fn().mockResolvedValue(body),
});

const fetchMock = jest.fn();

const v3Item = (withProvekit: boolean, identifier = "orb") => ({
  identifier,
  signal_hash: semaphoreProofParamsMock.signal_hash,
  merkle_root: semaphoreProofParamsMock.merkle_root,
  nullifier: Nullifier.fromHex(semaphoreProofParamsMock.nullifier_hash),
  proof: semaphoreProofParamsMock.proof,
  ...(withProvekit ? { provekit_proof: provekitProof } : {}),
});

const verifyItems = (responses: ReturnType<typeof v3Item>[]) =>
  handleUniquenessProofVerification(
    {} as never,
    rpId,
    appId,
    {
      action: "test-action",
      protocol_version: "3.0",
      environment: "production",
      responses,
    },
    request,
  );

const verify = (withProvekit = true) => verifyItems([v3Item(withProvekit)]);

const expectNoProofRecorded = (body: unknown) =>
  expect(
    JSON.stringify([
      body,
      (logger.warn as jest.Mock).mock.calls,
      (logger.error as jest.Mock).mock.calls,
      captureEvent.mock.calls,
    ]),
  ).not.toContain(provekitProof);

const sentRequest = (call = 0) => ({
  url: fetchMock.mock.calls[call][0] as string,
  body: JSON.parse(fetchMock.mock.calls[call][1].body),
});

const expectMetric = (outcome: string, code: string) =>
  expect(ddTrace.dogstatsd.increment).toHaveBeenCalledWith(
    "developer_portal.verify.provekit",
    1,
    { outcome, code },
  );
// #endregion

beforeEach(() => {
  jest.clearAllMocks();
  process.env.PROVEKIT_VERIFY_ENABLED = "true";
  FetchActionV4.mockResolvedValue({ action_v4: [] });
  CreateActionV4.mockResolvedValue({
    insert_action_v4_one: { id: "action_v4_test", action: "test-action" },
  });
  CheckNullifierV4.mockResolvedValue({ nullifier_v4: [] });
  InsertNullifierV4.mockResolvedValue({
    insert_nullifier_v4_one: { created_at: "2026-01-01T00:00:00.000Z" },
  });
  fetchMock.mockResolvedValue(sequencerResponse(200, { valid: true }));
  global.fetch = fetchMock as unknown as typeof fetch;
});

afterAll(() => {
  delete process.env.PROVEKIT_VERIFY_ENABLED;
});

// #region Sequencer route selection
describe("v3 verification [ProveKit route selection]", () => {
  it("keeps the v2 sequencer call when provekit_proof is absent", async () => {
    const response = await verify(false);

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const { url, body } = sentRequest();
    expect(url).toBe(`${ORB_SEQUENCER}/v2/semaphore-proof/verify`);
    expect(body).not.toHaveProperty("provekitProof");
    expect(fetchMock.mock.calls[0][1].signal).toBeUndefined();
    expect(ddTrace.dogstatsd.increment).not.toHaveBeenCalled();
  });

  it("sends both proofs to the v4 sequencer route when the flag is on", async () => {
    const response = await verify();

    expect(response.status).toBe(200);
    const { url, body } = sentRequest();
    expect(url).toBe(`${ORB_SEQUENCER}/v4/semaphore-proof/verify`);
    expect(Object.keys(body).sort()).toEqual([
      "externalNullifierHash",
      "maxRootAgeSeconds",
      "nullifierHash",
      "proof",
      "provekitProof",
      "root",
      "signalHash",
    ]);
    expect(body.provekitProof).toBe(provekitProof);
    expect(body.root).toBe(semaphoreProofParamsMock.merkle_root);
    expect(fetchMock.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
    expectMetric("valid", "valid");
  });

  it("ignores provekit_proof and verifies Groth16 when the flag is off", async () => {
    delete process.env.PROVEKIT_VERIFY_ENABLED;

    const response = await verify();

    expect(response.status).toBe(200);
    const { url, body } = sentRequest();
    expect(url).toBe(`${ORB_SEQUENCER}/v2/semaphore-proof/verify`);
    expect(body).not.toHaveProperty("provekitProof");
    expectMetric("skipped", "valid");
  });
});
// #endregion

// #region Sequencer outcomes
describe("v3 verification [ProveKit sequencer outcomes]", () => {
  it("treats valid: false as an invalid proof", async () => {
    fetchMock.mockResolvedValue(sequencerResponse(200, { valid: false }));

    const response = await verify();

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      code: "all_verifications_failed",
      results: [{ success: false, code: "invalid_proof" }],
    });
    expect(InsertNullifierV4).not.toHaveBeenCalled();
    expectMetric("rejected", "invalid_proof");
  });

  it("maps a sequencer 400 to a client error", async () => {
    fetchMock.mockResolvedValue(
      sequencerResponse(400, {
        errorId: "root_too_old",
        errorMessage: "root too old",
      }),
    );

    const response = await verify();

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      results: [{ success: false, code: "root_too_old" }],
    });
    expectMetric("rejected", "root_too_old");
  });

  it("maps a sequencer 422 to a client error on provekit_proof", async () => {
    fetchMock.mockResolvedValue(sequencerResponse(422));

    const response = await verify();

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      results: [
        {
          success: false,
          code: "invalid_provekit_proof",
          attribute: "provekit_proof",
        },
      ],
    });
    expectMetric("rejected", "invalid_provekit_proof");
  });

  it("maps a sequencer 5xx to a server error without exposing the proof", async () => {
    fetchMock.mockResolvedValue(
      sequencerResponse(500, {
        errorId: "prover_error",
        errorMessage: "verifier failed",
      }),
    );

    const response = await verify();

    expect(response.status).toBe(500);
    const body = await response.json();
    expect(body).toMatchObject({
      code: "all_verifications_failed",
      results: [{ success: false, code: "prover_error" }],
    });
    expect(body.results[0]).not.toHaveProperty("server_status");
    expectMetric("server_error", "prover_error");
    expectNoProofRecorded(body);
  });

  it("maps a sequencer 503 overload to a retryable 503", async () => {
    fetchMock.mockResolvedValue(
      sequencerResponse(503, {
        errorId: "overloaded",
        errorMessage: "too many requests",
      }),
    );

    const response = await verify();

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      results: [{ success: false, code: "sequencer_overloaded" }],
    });
    expectMetric("server_error", "sequencer_overloaded");
  });

  it("maps a sequencer unreduced_field_element 400 to a client error", async () => {
    fetchMock.mockResolvedValue(
      sequencerResponse(400, {
        errorId: "unreduced_field_element",
        errorMessage: "root is not an element of the BN254 scalar field",
      }),
    );

    const response = await verify();

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      results: [
        {
          success: false,
          code: "invalid_proof",
          detail: "root is not an element of the BN254 scalar field",
        },
      ],
    });
    expectMetric("rejected", "invalid_proof");
  });

  it("maps a non-JSON sequencer 5xx to a server error", async () => {
    fetchMock.mockResolvedValue(sequencerResponse(502));

    const response = await verify();

    expect(response.status).toBe(500);
    expectMetric("server_error", "internal_error");
  });

  it("maps a sequencer timeout to a server error", async () => {
    fetchMock.mockRejectedValue(
      Object.assign(new Error("The operation was aborted due to timeout"), {
        name: "TimeoutError",
      }),
    );

    const response = await verify();

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toMatchObject({
      results: [{ success: false, code: "sequencer_timeout" }],
    });
    expectMetric("server_error", "sequencer_timeout");
    expectNoProofRecorded(null);
  });

  it("keeps mapping a v2 sequencer 5xx to a client error without provekit_proof", async () => {
    fetchMock.mockResolvedValue(
      sequencerResponse(500, { errorId: "prover_error" }),
    );

    const response = await verify(false);

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      results: [{ success: false, code: "prover_error" }],
    });
  });

  it("succeeds when another item verifies despite a ProveKit 5xx", async () => {
    fetchMock.mockImplementation((url: string) =>
      Promise.resolve(
        url.includes("/v4/")
          ? sequencerResponse(500, { errorId: "prover_error" })
          : sequencerResponse(200, { valid: true }),
      ),
    );

    const response = await verifyItems([v3Item(true), v3Item(false, "device")]);

    expect(response.status).toBe(200);
    expect(InsertNullifierV4).toHaveBeenCalled();
  });

  it("probes the opposite environment with Groth16 only on invalid_root", async () => {
    fetchMock
      .mockResolvedValueOnce(
        sequencerResponse(400, { errorId: "invalid_root" }),
      )
      .mockResolvedValueOnce(sequencerResponse(200, { valid: true }));

    const response = await verify();

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      code: "environment_mismatch",
    });
    const probe = sentRequest(1);
    expect(probe.url).toBe(
      `${ORB_SEQUENCER_STAGING}/v2/semaphore-proof/verify`,
    );
    expect(probe.body).not.toHaveProperty("provekitProof");
  });
});
// #endregion
