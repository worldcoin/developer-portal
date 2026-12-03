import { POST } from "@/api/_bot-prevention/rp-usage";
import { getAPIServiceGraphqlClient } from "@/api/helpers/graphql";
import { getSdk as getInsertNullifierV4Sdk } from "@/api/v4/verify/graphql/insert-nullifier-v4.generated";
import { NextRequest } from "next/server";
import { integrationDBClean, integrationDBExecuteQuery } from "../setup";
import { testGetDefaultApp } from "../test-utils";

// World ID Bot Prevention bills only nullifiers that /api/v4/verify stored as
// verified with protocol 4.0. Runs against the real Hasura and Postgres, so it
// also covers the protocol_version column, its permissions and the query filter.

// #region Mocks
jest.mock("../../../lib/logger", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
// #endregion

// #region Test Data
const TOKEN = "bot-prevention-usage-token";
const RP_ID = "rp_0123456789abcdef";
// 2026-12-03T10:00:00Z, one closed hour
const FROM = 1796292000;
const TO = FROM + 3600;
const at = (seconds: number) => new Date((FROM + seconds) * 1000).toISOString();

const createAction = async (id: string, action: string) => {
  await integrationDBExecuteQuery(
    `INSERT INTO action_v4 (id, rp_id, action) VALUES ($1, $2, $3);`,
    [id, RP_ID, action],
  );
};

const createNullifier = async (
  actionId: string,
  nullifier: string,
  protocolVersion: string | null,
  createdAt: string,
) => {
  await integrationDBExecuteQuery(
    `INSERT INTO nullifier_v4 (action_v4_id, nullifier, protocol_version, created_at)
     VALUES ($1, $2, $3, $4);`,
    [actionId, nullifier, protocolVersion, createdAt],
  );
};

const usageRequest = () =>
  new NextRequest("http://localhost:3000/api/_bot-prevention/rp-usage", {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify({ rp_id: RP_ID, from: FROM, to: TO }),
  });
// #endregion

beforeEach(async () => {
  await integrationDBClean();
  process.env.BOT_FENCE_USAGE_TOKEN = TOKEN;

  await integrationDBExecuteQuery(
    `INSERT INTO rp_registration (rp_id, app_id, mode, status)
     VALUES ($1, $2, 'self_managed', 'registered');`,
    [RP_ID, await testGetDefaultApp()],
  );
  await createAction("action_v4_window", "wid/waf/600/2993950");
  await createAction("action_v4_chosen", "wid/waf/600/2993951");
  await createAction("action_v4_signup", "signup");
});

// #region Usage count
describe("/api/_bot-prevention/rp-usage [integration]", () => {
  it("counts only 4.0 nullifiers of Bot Prevention actions in the range", async () => {
    // Billed: 4.0 nullifiers of a Bot Prevention action, inside the range.
    await createNullifier("action_v4_window", "1", "4.0", at(600));
    await createNullifier("action_v4_window", "2", "4.0", at(1200));
    // Not billed: 3.0, no version (stored before the column existed), another
    // action name, and outside the range.
    await createNullifier("action_v4_window", "3", "3.0", at(300));
    await createNullifier("action_v4_chosen", "4", "3.0", at(900));
    await createNullifier("action_v4_chosen", "5", null, at(1500));
    await createNullifier("action_v4_signup", "6", "4.0", at(1800));
    await createNullifier("action_v4_window", "7", "4.0", at(3600));

    const res = (await POST(usageRequest()))!;

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      rp_id: RP_ID,
      environment: "production",
      from: FROM,
      to: TO,
      count: 2,
      first_created_at: FROM + 600,
    });
  });

  it("lets the service role store protocol_version and rejects other values", async () => {
    const client = await getAPIServiceGraphqlClient();
    await getInsertNullifierV4Sdk(client).InsertNullifierV4({
      action_v4_id: "action_v4_window",
      nullifier: "8",
      protocol_version: "3.0",
    });

    const { rows } = await integrationDBExecuteQuery(
      `SELECT protocol_version FROM nullifier_v4 WHERE nullifier = 8;`,
    );
    expect(rows).toEqual([{ protocol_version: "3.0" }]);
    await expect(
      integrationDBExecuteQuery(
        `INSERT INTO nullifier_v4 (action_v4_id, nullifier, protocol_version)
         VALUES ('action_v4_window', 9, '2.0');`,
      ),
    ).rejects.toThrow("nullifier_v4_protocol_version_check");
  });
});
// #endregion
