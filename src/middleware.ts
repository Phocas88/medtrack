import { previewDownloads } from "@/lib/install-platforms";
import { canonicalSiteOrigin, legacySiteHost } from "@/lib/public-site";
import { updateSession } from "@/lib/supabase/middleware";
import { shopDomain } from "@/lib/security";
import { combineChunks, stringFromBase64URL } from "@supabase/ssr";
import { hasRecoveryQuery, homepageRecoveryRedirect, recoveryDestinationCookie } from "@/lib/password-recovery";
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

async function hasRecoveryVerifier(request: NextRequest) {
  try {
    const project = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!).hostname.split(".")[0];
    const cookie = await combineChunks(`sb-${project}-auth-token-code-verifier`, name => request.cookies.get(name)?.value);
    if (!cookie) return false;
    const value = JSON.parse(cookie.startsWith("base64-") ? stringFromBase64URL(cookie.slice(7)) : cookie);
    return typeof value === "string" && /^[A-Za-z0-9._~-]{43,128}\/recovery$/.test(value);
  } catch {
    return false;
  }
}

export async function middleware(request: NextRequest) {
  const host = request.headers.get("host") ?? request.nextUrl.hostname;
  const { pathname, searchParams } = request.nextUrl;
  if (
    host.toLowerCase() === legacySiteHost &&
    (request.method === "GET" || request.method === "HEAD") &&
    (legacyEntryPaths.has(pathname) || (pathname === "/auth/reset" && !hasRecoveryQuery(searchParams)))
  ) {
    const destination = new URL(canonicalSiteOrigin);
    destination.pathname = request.nextUrl.pathname;
    destination.search = request.nextUrl.search;
    return NextResponse.redirect(destination);
  }

  if (pathname === "/" && request.method === "GET" && searchParams.size) {
    const hasVerifier = (searchParams.has("code") || searchParams.has("error_code")) && await hasRecoveryVerifier(request);
    const target = homepageRecoveryRedirect(request.nextUrl, hasVerifier, request.cookies.get(recoveryDestinationCookie)?.value);
    if (target) return NextResponse.redirect(target, { headers: { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" } });
  }

  const response = await updateSession(request);
  if (pathname === "/auth/reset") {
    response.headers.set("Cache-Control", "private, no-store");
    response.headers.set("Referrer-Policy", "no-referrer");
    response.headers.set("X-Robots-Tag", "noindex, nofollow");
  }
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
