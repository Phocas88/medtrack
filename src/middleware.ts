import { previewDownloads } from "@/lib/install-platforms";
import { canonicalSiteOrigin, legacySiteHost } from "@/lib/public-site";
import { updateSession } from "@/lib/supabase/middleware";
import { shopDomain } from "@/lib/security";
import { NextResponse, type NextRequest } from "next/server";

const legacyEntryPaths = new Set([
  "/",
  "/dashboard",
  "/install",
  "/windows",
  "/demo",
  "/demo/workspace",
  "/demo/sample-order",
  "/auth/login",
  "/auth/signup",
  ...Object.values(previewDownloads),
]);

export async function middleware(request: NextRequest) {
  const host = request.headers.get("host") ?? request.nextUrl.hostname;
  if (
    host.toLowerCase() === legacySiteHost &&
    (request.method === "GET" || request.method === "HEAD") &&
    legacyEntryPaths.has(request.nextUrl.pathname)
  ) {
    const destination = new URL(canonicalSiteOrigin);
    destination.pathname = request.nextUrl.pathname;
    destination.search = request.nextUrl.search;
    return NextResponse.redirect(destination);
  }

  const response = await updateSession(request);
  if (request.nextUrl.pathname === "/shopify") {
    let ancestors = "'none'";
    try {
      ancestors = `https://${shopDomain(request.nextUrl.searchParams.get("shop") || "")} https://admin.shopify.com`;
    } catch {
      /* Unbound pages cannot be embedded. */
    }
    response.headers.set(
      "Content-Security-Policy",
      `default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' https://cdn.shopify.com; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data: https:; connect-src 'self' https://*.supabase.co wss://*.supabase.co https://cdn.shopify.com https://admin.shopify.com; frame-ancestors ${ancestors}`,
    );
  }
  return response;
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|_vercel/|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
