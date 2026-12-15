import { AdminHasuraRole } from "@/lib/admin-auth/types";
import { NextRequest } from "next/server";

// #region Mocks
jest.mock("server-only", () => ({}));
const authenticateAdminRequest = jest.fn();
const UpdateShareLandingPage = jest.fn();
jest.mock("@/lib/admin-auth", () => ({
  authenticateAdminRequest: (...args: unknown[]) =>
    authenticateAdminRequest(...args),
}));
jest.mock("@/api/helpers/graphql", () => ({
  getInternalDashboardWriteGraphqlClientForUser: jest
    .fn()
    .mockResolvedValue({}),
}));
jest.mock(
  "../../../api/admin/apps/[id]/share-landing-page/graphql/update-share-landing-page.generated",
  () => ({
    getSdk: () => ({ UpdateShareLandingPage }),
  }),
);
jest.mock("@/lib/logger", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
// #endregion

import { PUT } from "@/api/admin/apps/[id]/share-landing-page";

// #region Test Data
const id = "app_ac590a134414dfcd2296a97f14bce1d6";
const url = "https://world.org/world-id-for-zoom/get-started";
const update = (value: unknown, appId = id, site = "same-origin") =>
  PUT(
    new NextRequest(
      `https://dashboard.test/api/admin/apps/${appId}/share-landing-page`,
      {
        method: "PUT",
        headers: { "sec-fetch-site": site },
        body: JSON.stringify({ share_landing_page_url: value }),
      },
    ),
    { params: Promise.resolve({ id: appId }) },
  );
// #endregion

beforeEach(() => {
  jest.clearAllMocks();
  authenticateAdminRequest.mockResolvedValue({
    role: AdminHasuraRole.Write,
    subject: "writer",
  });
  UpdateShareLandingPage.mockResolvedValue({ update_app_by_pk: { id } });
});

describe("PUT /api/admin/apps/[id]/share-landing-page", () => {
  it("requires a signed-in dashboard writer on the same origin", async () => {
    authenticateAdminRequest
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ role: AdminHasuraRole.Readonly });
    expect((await update(url)).status).toBe(401);
    expect((await update(url)).status).toBe(403);
    expect((await update(url, id, "cross-site")).status).toBe(403);
    expect(UpdateShareLandingPage).not.toHaveBeenCalled();
  });

  it("rejects an invalid app ID", async () => {
    expect((await update(url, "other")).status).toBe(400);
    expect(UpdateShareLandingPage).not.toHaveBeenCalled();
  });

  it.each([
    undefined,
    "",
    "https://world.org.evil.test/test",
    "https://world.org//example.org",
    "https://world.org/foo?url=x",
    "https://world.org/es-es/rp-details",
    "https://world.org/%2e%2e/path",
  ])("rejects unsafe or missing destination %s", async (value) => {
    expect((await update(value)).status).toBe(400);
    expect(UpdateShareLandingPage).not.toHaveBeenCalled();
  });

  it.each([url, null])(
    "writes or clears the landing page with %s",
    async (value) => {
      expect((await update(value)).status).toBe(200);
      expect(UpdateShareLandingPage).toHaveBeenCalledWith({ id, url: value });
    },
  );

  it("reports missing or deleted apps", async () => {
    UpdateShareLandingPage.mockResolvedValueOnce({ update_app_by_pk: null });
    expect((await update(url)).status).toBe(404);
  });

  it("reports write failures", async () => {
    UpdateShareLandingPage.mockRejectedValueOnce(new Error("offline"));
    expect((await update(url)).status).toBe(500);
  });
});
