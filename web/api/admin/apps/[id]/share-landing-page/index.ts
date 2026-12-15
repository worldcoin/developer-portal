import { isSameOriginRequest } from "@/api/helpers/csrf";
import { getInternalDashboardWriteGraphqlClientForUser } from "@/api/helpers/graphql";
import { authenticateAdminRequest } from "@/lib/admin-auth";
import { AdminHasuraRole } from "@/lib/admin-auth/types";
import { logger } from "@/lib/logger";
import { NextRequest, NextResponse } from "next/server";
import { getSdk } from "./graphql/update-share-landing-page.generated";

// Only canonical World pages. Don't allow redirect parameters or a loop back to the share route.
const isLandingPage = (url: unknown) =>
  typeof url === "string" &&
  url.length <= 2048 &&
  /^https:\/\/world\.org\/[a-z0-9_-]+(?:\/[a-z0-9_-]+)*\/?$/.test(url) &&
  !/\/rp-details(?:\/|$)/.test(url);

export async function PUT(
  req: NextRequest,
  props: { params: Promise<{ id: string }> },
) {
  const admin = await authenticateAdminRequest(req.headers);
  if (!admin) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (
    admin.role !== AdminHasuraRole.Write ||
    !(await isSameOriginRequest(req))
  ) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const { id } = await props.params;
  if (!/^app_(?:staging_)?[a-f0-9]{32}$/.test(id)) {
    return NextResponse.json({ error: "Invalid app ID" }, { status: 400 });
  }

  const body = await req.json().catch(() => null);
  const url = body?.share_landing_page_url;
  if (url !== null && !isLandingPage(url)) {
    return NextResponse.json(
      {
        error:
          "Enter an https://world.org page without query parameters or a fragment.",
      },
      { status: 400 },
    );
  }

  const context = { appId: id, adminSubject: admin.subject };
  try {
    const client = await getInternalDashboardWriteGraphqlClientForUser(admin);
    const { update_app_by_pk } = await getSdk(client).UpdateShareLandingPage({
      id,
      url,
    });
    if (!update_app_by_pk) {
      return NextResponse.json({ error: "App not found" }, { status: 404 });
    }
    logger.info("Updated app share landing page", { ...context, url });
    return NextResponse.json({ share_landing_page_url: url });
  } catch {
    logger.error("Failed to update app share landing page", context);
    return NextResponse.json(
      { error: "Unable to save the landing page" },
      { status: 500 },
    );
  }
}
