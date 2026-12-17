import { POST } from "@/api/hasura/register-rp";
import { GET } from "@/api/v4/rp-status/[rp_id]";
import { NextRequest } from "next/server";
import { gql } from "@apollo/client";
import { integrationDBClean, integrationDBExecuteQuery } from "../setup";
import { getAPIUserClient } from "../test-utils";

jest.mock("../../../lib/logger", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

const getRpFromContract = jest.fn();
jest.mock("@/api/helpers/temporal-rpc", () => ({
  getRpFromContract: (...args: unknown[]) => getRpFromContract(...args),
}));

const readStatus = async (id: string) => {
  await global.RedisClient?.flushall();
  const response = await GET(
    new NextRequest(`http://localhost:3000/api/v4/rp-status/${id}`),
    { params: Promise.resolve({ rp_id: id }) },
  );
  expect(response.status).toBe(200);
  return (await response.json()).production_status;
};

const readRegistration = async (user_id: string, rpId: string) => {
  const client = await getAPIUserClient({ user_id });
  const result = await client.query({
    query: gql`
      query ReadRegistration($id: String!) {
        rp_registration_by_pk(rp_id: $id) {
          rp_id
          status
        }
      }
    `,
    variables: { id: rpId },
  });
  return result.data;
};

beforeEach(integrationDBClean);

it("stores the approved keys and limits pending self-managed RP visibility to admins and owners", async () => {
  const {
    rows: [app],
  } = await integrationDBExecuteQuery(
    "SELECT id, team_id FROM app WHERE NOT is_staging LIMIT 1",
  );
  const { rows } = await integrationDBExecuteQuery(
    "SELECT role, user_id FROM membership WHERE team_id = $1",
    [app.team_id],
  );
  const users = Object.fromEntries(
    rows.map(({ role, user_id }) => [role, user_id]),
  );
  process.env.INTERNAL_ENDPOINTS_SECRET = "test-secret";
  process.env.RP_REGISTRY_CONTRACT_ADDRESS = "0xProduction";
  delete process.env.RP_REGISTRY_STAGING_CONTRACT_ADDRESS;
  const manager = "0x1111111111111111111111111111111111111111";
  const signer = "0x2222222222222222222222222222222222222222";
  getRpFromContract.mockResolvedValue({ initialized: false });
  const response = (await POST(
    new NextRequest("http://localhost:3000/api/hasura/register-rp", {
      method: "POST",
      headers: { Authorization: "Bearer test-secret" },
      body: JSON.stringify({
        action: { name: "register_rp" },
        session_variables: { "x-hasura-user-id": users.ADMIN },
        input: {
          app_id: app.id,
          mode: "self_managed",
          manager_address: manager,
          signer_address: signer,
        },
      }),
    }),
  ))!;
  expect(response.status).toBe(200);
  const { rp_id: rpId } = await response.json();
  getRpFromContract.mockResolvedValue({
    initialized: true,
    active: true,
    manager: signer,
    signer,
  });
  expect(await readStatus(rpId)).toBe("pending");
  for (const role of ["OWNER", "ADMIN"]) {
    expect(await readRegistration(users[role], rpId)).toMatchObject({
      rp_registration_by_pk: { rp_id: rpId, status: "pending" },
    });
  }
  expect(await readRegistration(users.MEMBER, rpId)).toMatchObject({
    rp_registration_by_pk: null,
  });
  getRpFromContract.mockResolvedValue({
    initialized: true,
    active: true,
    manager,
    signer,
  });
  expect(await readStatus(rpId)).toBe("registered");
  expect(await readRegistration(users.MEMBER, rpId)).toMatchObject({
    rp_registration_by_pk: { rp_id: rpId, status: "registered" },
  });
});
