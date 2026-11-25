import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import HomePage, { dynamic as homeDynamic } from "@/app/page";
import ContributePage, { dynamic as contributeDynamic } from "@/app/contribute/page";
import { dynamic as sitemapDynamic } from "@/app/sitemap";
import { hasSupabaseSessionCookie, refreshSupabaseSession } from "@/lib/supabase/session";
import { renderToStaticMarkup } from "react-dom/server";
import {
  createMockDataSource,
  registerSupabaseDataSourceFactory,
  resetDataSourceCache,
  type DataSource,
} from "./index";
import { createSessionDataSource } from "./server";

const ENV = {
  NEXT_PUBLIC_DATA_SOURCE: "supabase",
  NEXT_PUBLIC_SUPABASE_URL: "https://abcdefgh.supabase.co",
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "sb_publishable_test",
};
const COOKIE = "sb-abcdefgh-auth-token";
const MAP_ID = "0b8f5a52-6f0e-4a51-9b1c-1f7c1b1f0a01";

function base64Url(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

/** Cookie de session tel que l'écrit @supabase/ssr. */
function sessionCookie(expiresInS: number): { name: string; value: string; accessToken: string } {
  const now = Math.floor(Date.now() / 1000);
  const claims = { sub: "11111111-1111-4111-8111-111111111111", role: "authenticated", exp: now + expiresInS, iat: now };
  const accessToken = `${base64Url({ alg: "HS256", typ: "JWT" })}.${base64Url(claims)}.${Buffer.from("signature").toString("base64url")}`;
  const session = {
    access_token: accessToken,
    refresh_token: "rafraichissement",
    token_type: "bearer",
    expires_in: expiresInS,
    expires_at: now + expiresInS,
    user: { id: claims.sub },
  };
  return { name: COOKIE, value: `base64-${base64Url(session)}`, accessToken };
}

function stubFetch(handler: (url: URL, init: RequestInit | undefined) => Response | Promise<Response>) {
  const spy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
    handler(new URL(input instanceof Request ? input.url : String(input)), init),
  );
  vi.stubGlobal("fetch", spy);
  return spy;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  registerSupabaseDataSourceFactory(null);
  resetDataSourceCache();
});

describe("session du visiteur côté serveur", () => {
  it("lit une map avec le jeton de son auteur, pour que la RLS lui montre sa map privée", async () => {
    const cookie = sessionCookie(3600);
    const authorizations: Array<string | null> = [];
    stubFetch((url, init) => {
      if (url.pathname === "/auth/v1/user") return Response.json({ id: "11111111-1111-4111-8111-111111111111" });
      if (url.pathname.startsWith("/auth/v1/.well-known")) return Response.json({ keys: [] });
      authorizations.push(new Headers(init?.headers).get("authorization"));
      return Response.json([]);
    });
    const ds = await createSessionDataSource({ getAll: () => [cookie] }, ENV);
    expect(ds.kind).toBe("supabase");
    expect(await ds.getMapById(MAP_ID)).toBeNull();
    expect(authorizations).toEqual([`Bearer ${cookie.accessToken}`]);
  });

  it("retombe sur la lecture publique sans session, ou si le jeton est refusé", async () => {
    const authorizations: Array<string | null> = [];
    stubFetch((url, init) => {
      if (url.pathname.startsWith("/auth/v1/.well-known")) return Response.json({ keys: [] });
      if (url.pathname.startsWith("/auth/v1/")) {
        return Response.json({ code: "bad_jwt", msg: "invalid JWT" }, { status: 403 });
      }
      authorizations.push(new Headers(init?.headers).get("authorization"));
      return Response.json([]);
    });
    const cookie = sessionCookie(3600);
    for (const cookies of [[], [{ name: "theme", value: "sombre" }], [cookie], [{ name: COOKIE, value: "illisible" }]]) {
      const ds = await createSessionDataSource({ getAll: () => cookies }, ENV);
      await ds.getMapById(MAP_ID);
    }
    expect(authorizations).toHaveLength(4);
    for (const value of authorizations) expect(value ?? "").not.toContain(cookie.accessToken);
  });

  it("sans Supabase, ne lit aucun cookie et garde les données simulées", async () => {
    const getAll = vi.fn(() => []);
    expect((await createSessionDataSource({ getAll }, {})).kind).toBe("mock");
    expect(getAll).not.toHaveBeenCalled();
  });

  it("le proxy rafraîchit un jeton expiré pour la page et pour le navigateur, et n'appelle rien sans session", async () => {
    const renewed = sessionCookie(3600);
    const spy = stubFetch((url) =>
      url.pathname === "/auth/v1/token"
        ? Response.json({
            access_token: renewed.accessToken,
            refresh_token: "nouveau",
            token_type: "bearer",
            expires_in: 3600,
            expires_at: Math.floor(Date.now() / 1000) + 3600,
            user: { id: "11111111-1111-4111-8111-111111111111" },
          })
        : Response.json({}, { status: 500 }),
    );
    const anonymous = await refreshSupabaseSession(new NextRequest("https://site.test/maps"), ENV);
    expect(anonymous.status).toBe(200);
    expect(spy).not.toHaveBeenCalled();

    const expired = sessionCookie(-60);
    const request = new NextRequest(`https://site.test/maps/${MAP_ID}`, {
      headers: { cookie: `${expired.name}=${expired.value}` },
    });
    const response = await refreshSupabaseSession(request, ENV);
    expect(spy).toHaveBeenCalled();
    const written = response.cookies.getAll().find((c) => c.name.startsWith(COOKIE));
    expect(written?.value).toBeTruthy();
    expect(request.cookies.get(written!.name)?.value).toBe(written!.value);
  });

  it("le proxy laisse passer la page quand Supabase est injoignable", async () => {
    stubFetch(() => {
      throw new TypeError("fetch failed");
    });
    vi.spyOn(console, "error").mockImplementation(() => {});
    const valid = sessionCookie(3600);
    const response = await refreshSupabaseSession(
      new NextRequest("https://site.test/maps", { headers: { cookie: `${valid.name}=${valid.value}` } }),
      ENV,
    );
    expect(response.status).toBe(200);
  });

  it("reconnaît les cookies de session, entiers ou découpés", () => {
    expect(hasSupabaseSessionCookie([{ name: "sb-abc-auth-token" }])).toBe(true);
    expect(hasSupabaseSessionCookie([{ name: "sb-abc-auth-token.1" }])).toBe(true);
    expect(hasSupabaseSessionCookie([{ name: "sb-abc-auth-token-code-verifier" }])).toBe(false);
  });
});

describe("base injoignable ou en pause", () => {
  it("aucune page de données vivantes n'est figée à la compilation", () => {
    expect([homeDynamic, contributeDynamic, sitemapDynamic]).toEqual(Array(3).fill("force-dynamic"));
  });

  it("l'accueil et /contribute s'affichent en mode dégradé", async () => {
    for (const [key, value] of Object.entries(ENV)) vi.stubEnv(key, value);
    const failing = new Proxy(createMockDataSource(), {
      get: (target, key) =>
        key === "kind"
          ? "supabase"
          : key === "getCatalogSnapshot"
            ? () => target.getCatalogSnapshot()
            : async () => {
                throw new Error("Erreur Supabase : fetch failed");
              },
    }) as unknown as DataSource;
    registerSupabaseDataSourceFactory(() => failing);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});

    const home = renderToStaticMarkup(await HomePage());
    expect(home).toContain("data-unavailable-notice");
    expect(home).toContain("—");
    const contribute = renderToStaticMarkup(await ContributePage());
    expect(contribute).toContain("data-unavailable-notice");
    expect(contribute).toContain("cli-setup-guide");
    expect(log).toHaveBeenCalledTimes(2);
  });
});
