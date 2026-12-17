import type { NextRequest } from "next/server";

// The dashboard has its own origin even when the proxy forwards to the public portal.
export const isDashboardOrigin = (request: NextRequest): boolean => {
  const site = request.headers.get("sec-fetch-site");
  if (site !== null) return site === "same-origin";

  const host = process.env.INTERNAL_DASHBOARD_HOST;
  const expected = host
    ? `https://${host.toLowerCase()}`
    : request.nextUrl.origin;
  return request.headers.get("origin") === expected;
};
