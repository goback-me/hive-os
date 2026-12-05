import { clerkMiddleware, createRouteMatcher, clerkClient } from "@clerk/nextjs/server";
import { NextResponse, type NextFetchEvent, type NextRequest } from "next/server";
import { signInReturnUrl } from "@/lib/access";
import { devAuthBypass } from "@/lib/dev-auth";

// Routes that don't require a signed-in session at all.
const isPublicRoute = createRouteMatcher([
  "/login(.*)",
  "/refer(.*)",
  "/api/webhooks/clerk",
  // Cron sync — authenticated by its x-cron-secret header, not a session.
  "/api/cron/sync",
  "/api/cron/leads",
  // Google Ads Scripts post here — authenticated by each client's script key.
  "/api/google-ads/ingest",
  // The Hive Brain's ad previews — authenticated by its x-brain-secret header.
  "/api/meta/ad-preview/(.*)",
  // Local-dev auto-login only — the route itself also refuses to run
  // outside dev, this just lets an unauthenticated request reach it at all.
  ...(process.env.NODE_ENV !== "production" && process.env.ADMIN_EMAIL ? ["/api/dev-login"] : []),
]);

// Pages that only a COACH account may reach — everything else falls
// through to the shared/client-scoped handling below. (Adapted from Hive
// OS's isAdminOnlyRoute, extended with the original coaching app's own agency-wide pages.)
const isCoachOnlyRoute = createRouteMatcher([
  "/dashboard(.*)",
  "/clients",
  "/settings(.*)",
  "/referrals(.*)",
  "/alerts(.*)",
]);

// The Hive team's pages, agents included (scoped to their clients on the
// page) — never a client's.
const isTeamRoute = createRouteMatcher(["/my-calls(.*)", "/account-management(.*)", "/accounts(.*)"]);

const clerkHandler = clerkMiddleware(async (auth, req) => {
  if (isPublicRoute(req)) return NextResponse.next();

  const { userId, sessionClaims, redirectToSignIn } = await auth();
  if (!userId) return redirectToSignIn({ returnBackUrl: signInReturnUrl(req.url, process.env.NEXTAUTH_URL || process.env.APP_URL) });

  // publicMetadata is set the moment an account is created — see
  // lib/actions.ts createUser — and mirrored by the Clerk webhook,
  // app/api/webhooks/clerk/route.ts.
  type Metadata = { role?: "ADMIN" | "COACH" | "CLIENT" | "AGENT"; clientId?: string; clientSlug?: string };
  let metadata = (sessionClaims?.publicMetadata ?? {}) as Metadata;

  // Some Clerk instances' default session token doesn't include
  // publicMetadata at all (requires customizing the session token in Clerk
  // Dashboard → Sessions) — fall back to the Backend API, which always has
  // the full user object, so this works regardless of that per-project
  // Dashboard setting. Same fallback as lib/auth.ts's getCurrentUser.
  if (!metadata.role) {
    const clerk = await clerkClient();
    const user = await clerk.users.getUser(userId).catch(() => null);
    if (user) metadata = (user.publicMetadata ?? {}) as Metadata;
  }

  // Account exists in Clerk but hasn't been assigned a role/client yet
  // (shouldn't normally happen — accounts are only created by a coach
  // with metadata already set — but fail safe rather than 500).
  if (!metadata.role) {
    return NextResponse.redirect(new URL("/login?error=no-access", req.url));
  }

  const { pathname } = req.nextUrl;

  // An agent works only on their assigned clients: the client list (filtered
  // to them), those clients' pages (checked on the page) and Leads. Nothing
  // agency-wide.
  if (metadata.role === "AGENT" && isCoachOnlyRoute(req) && pathname !== "/clients") {
    return NextResponse.redirect(new URL("/clients", req.url));
  }

  if (metadata.role === "CLIENT") {
    const home = metadata.clientSlug ? `/clients/${metadata.clientSlug}` : "/login?error=no-client";

    if (isCoachOnlyRoute(req) || isTeamRoute(req)) {
      return NextResponse.redirect(new URL(home, req.url));
    }

    // Block a client account from viewing another client's detail page. An
    // email action link (?a=) for someone else's client is a plain 403.
    const clientDetailMatch = pathname.match(/^\/clients\/([^/]+)/);
    if (clientDetailMatch && clientDetailMatch[1] !== metadata.clientSlug) {
      if (req.nextUrl.searchParams.has("a")) return new NextResponse("You don't have access to this client.", { status: 403 });
      return NextResponse.redirect(new URL(home, req.url));
    }

    // /leads takes a client-scoping query param (see app/(app)/leads/page.tsx)
    // — force it to this account's own client so they can't page through
    // others' data by editing the URL.
    if (pathname === "/leads" && metadata.clientSlug) {
      const url = req.nextUrl.clone();
      if (url.searchParams.get("client") !== metadata.clientSlug) {
        url.searchParams.set("client", metadata.clientSlug);
        return NextResponse.redirect(url);
      }
    }

    if (pathname === "/" || pathname === "/dashboard") {
      return NextResponse.redirect(new URL(home, req.url));
    }
  }

  return NextResponse.next();
});

// Local dev with DEV_SKIP_AUTH=1: Clerk is skipped altogether (keyless
// mode never calls the handler above anyway), everyone is an admin
// (lib/dev-auth.ts) and the login page just forwards to the dashboard.
export default function middleware(req: NextRequest, event: NextFetchEvent) {
  if (devAuthBypass()) {
    return req.nextUrl.pathname.startsWith("/login") ? NextResponse.redirect(new URL("/dashboard", req.url)) : NextResponse.next();
  }
  return clerkHandler(req, event);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)"],
};
