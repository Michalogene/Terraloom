/**
 * C15 — commandes login / logout / status / doctor / run, ligne de commande, connexion GitHub
 * (vrai serveur de retour local sur 127.0.0.1), affichage des événements.
 */
import { createServer } from "node:net";
import { describe, expect, it } from "vitest";
import { MOCK_PROFILES, MOCK_QUEUE_STATS, MOCK_TASK_TYPES, mockUuid } from "@terraloom/contracts/mocks";
import type { BlenderLocation } from "@terraloom/blender-sdk";
import { CLI_VERSION } from "../src/index";
import { describeEvent, EXIT, exitCodeFor, formatDuration, runCli } from "../src/commands";
import type { CliDeps } from "../src/commands";
import { ENV, loadConfig } from "../src/config";
import type { SessionStorage } from "../src/config";
import { LoginError, loginWithGitHub, parseOtpInput } from "../src/login";
import type { ExecutorRegistry, LoopEvent, StopReason } from "../src/loop";
import type { ExecutorSetup } from "../src/executors";
import { BackendError, createTaskApi } from "../src/supabase";
import type { AuthClient, Backend, HealthResult } from "../src/supabase";
import { createFakeSupabase, createVirtualClock } from "./fake-supabase";
import { ANON_KEY, FAKE_AI_KEY, memoryFs } from "./helpers";

const ME = mockUuid(105);
const CFG = "/cfg/config.json";
const SESSION = "/cfg/session.json";
const PROJECT = "https://abcdefghijklmnop.supabase.co";
const EMAIL = "contrib@example.org";
const PINNED: BlenderLocation = { command: "/opt/blender/blender", args: [], source: "standard", version: "4.5", pinned: true };

interface HarnessOptions {
  configured?: boolean;
  loggedIn?: boolean;
  env?: Record<string, string>;
  executors?: ExecutorRegistry;
  blender?: BlenderLocation | null;
  health?: HealthResult;
  nodeVersion?: string;
  prompts?: string[];
  config?: Record<string, unknown>;
  setup?: CliDeps["createExecutors"];
  probeAi?: CliDeps["probeAi"];
}

function harness(o: HarnessOptions = {}) {
  const clock = createVirtualClock();
  const fake = createFakeSupabase(clock, { profiles: [{ id: ME, trust_level: 0 }] });
  const fs = memoryFs();
  if (o.configured !== false) fs.files.set(CFG, JSON.stringify({ version: 1, supabaseUrl: PROJECT, supabaseAnonKey: ANON_KEY, ...o.config }));
  const out: string[] = [];
  const err: string[] = [];
  const asked: string[] = [];
  const opened: string[] = [];
  const prompts = [...(o.prompts ?? [])];
  const state = { uid: o.loggedIn ? ME : (null as string | null), signedOut: false, otpSent: [] as string[], flows: [] as string[] };
  let storage: SessionStorage | null = null;
  const persist = () => storage?.setItem("sb-abcdefghijklmnop-auth-token", JSON.stringify({ access_token: "jeton" }));
  const okSession = () => {
    state.uid = ME;
    persist();
    return { data: { session: { user: { id: ME, email: EMAIL } }, user: { id: ME, email: EMAIL } }, error: null };
  };
  const refused = (message: string) => ({ data: { session: null, user: null }, error: { message, status: 403, code: "otp_expired" } });
  const auth: AuthClient = {
    async signInWithOtp({ email }) {
      state.otpSent.push(email);
      return { error: null };
    },
    async verifyOtp(p) {
      if (("token" in p && p.token === "123456") || ("token_hash" in p && p.token_hash === "hash-valide-123")) return okSession();
      return refused("Token has expired or is invalid");
    },
    async signInWithOAuth({ options }) {
      return { data: { url: `${PROJECT}/auth/v1/authorize?provider=github&redirect_to=${encodeURIComponent(options.redirectTo)}` }, error: null };
    },
    async exchangeCodeForSession(code) {
      return code === "bon-code" ? okSession() : refused("invalid flow state");
    },
    async getUser() {
      return state.uid
        ? { data: { user: { id: state.uid, email: EMAIL } }, error: null }
        : { data: { user: null }, error: { name: "AuthSessionMissingError", message: "Auth session missing!", status: 400 } };
    },
    async signOut() {
      state.signedOut = true;
      return { error: null };
    },
  };
  const deps: CliDeps = {
    env: { [ENV.configDir]: "/cfg", ...o.env },
    platform: "linux",
    home: "/home/contrib",
    nodeVersion: o.nodeVersion ?? "v24.16.0",
    fs,
    io: {
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      prompt: async (q) => {
        asked.push(q);
        return prompts.shift() ?? "";
      },
    },
    clock,
    random: () => 0.5,
    connect(_settings, options) {
      storage = options.storage;
      state.flows.push(options.flowType);
      const backend: Backend = {
        auth,
        tasks: createTaskApi(fake.client(state.uid)),
        account: {
          currentUser: async () => (state.uid ? { id: state.uid, email: EMAIL } : null),
          profile: async (id) => MOCK_PROFILES.find((p) => p.id === id) ?? null,
          myLeases: async (id) => [...fake.tasks.values()].filter((t) => t.status === "leased" && t.lease_owner === id),
          submissionsSince: async (id, since) => fake.submissions.filter((s) => s.contributor_id === id && s.created_at_ms >= Date.parse(since)).length,
          queueStats: async () => MOCK_QUEUE_STATS,
          taskTypes: async () => ({ known: MOCK_TASK_TYPES, unknownIds: [] }),
          signOut: async () => {
            state.signedOut = true;
          },
        },
        content: { submission: async () => null, task: async () => null, catalogIndex: async () => [], catalogItems: async () => [] },
        storage: { upload: async () => undefined, download: async () => null, remove: async () => undefined },
        health: async () => o.health ?? { ok: true, status: 200, detail: "Supabase Auth répond" },
      };
      return backend;
    },
    openUrl: async (url) => {
      opened.push(url);
    },
    findBlender: () => (o.blender === undefined ? null : o.blender),
    createExecutors: o.setup ?? (async (request): Promise<ExecutorSetup> => ({ executors: o.executors ?? {}, capabilities: [...request.capabilities], notes: [] })),
    ...(o.probeAi ? { probeAi: o.probeAi } : {}),
    version: CLI_VERSION,
  };
  const cli = (...argv: string[]) => clock.drive(runCli(deps, argv, CLI_VERSION));
  const printed = () => [...out, ...err].join("\n");
  return { clock, fake, fs, out, err, asked, opened, state, deps, cli, printed };
}

const submitMaterial: ExecutorRegistry = {
  "material.define": async () => ({ kind: "submit", result: { item: { id: "roof.slate", title: "Ardoise" } } }),
};

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
  });
}

// =====================================================================================

describe("ligne de commande", () => {
  it("--version, --help, commande inconnue, sans argument, option invalide", async () => {
    const h = harness();
    expect(await h.cli("--version")).toBe(EXIT.ok);
    expect(h.out).toContain(CLI_VERSION);
    expect(CLI_VERSION).toBe("0.5.0");
    expect(await h.cli("--help")).toBe(EXIT.ok);
    expect(h.printed()).toMatch(/login[\s\S]*logout[\s\S]*status[\s\S]*doctor[\s\S]*run/);
    expect(await h.cli("inventer")).toBe(EXIT.usage);
    expect(await h.cli()).toBe(EXIT.usage);
    expect(await h.cli("run", "--max-tasks", "0")).toBe(EXIT.usage);
    expect(await h.cli("login", "--port", "70000")).toBe(EXIT.usage);
  });

  it("codes de sortie de run selon la cause d'arrêt", () => {
    const expected: Record<StopReason, number> = {
      aborted: 130,
      max_tasks: 0,
      idle: 0,
      no_executor: 5,
      auth: 3,
      daily_quota: 4,
      too_many_failures: 1,
      ai_budget: 4,
      ai_unavailable: 1,
      blender_unavailable: 1,
      protocol: 1,
      server_error: 1,
    };
    for (const [reason, code] of Object.entries(expected)) expect(exitCodeFor(reason as StopReason)).toBe(code);
  });

  it("durées lisibles", () => {
    expect(formatDuration(0)).toBe("0 s");
    expect(formatDuration(15_000)).toBe("15 s");
    expect(formatDuration(120_000)).toBe("2 min");
    expect(formatDuration(150_000)).toBe("2 min 30 s");
    expect(formatDuration(3_900_000)).toBe("1 h 05 min");
  });
});

// =====================================================================================

describe("login / logout", () => {
  it("code par e-mail : mémorise le projet APRÈS la connexion, sans jamais afficher la clé", async () => {
    const h = harness({ configured: false, prompts: ["Contrib@Example.org", "pas un code", "111111", "123 456"] });
    const code = await h.cli("login", "--url", `${PROJECT}/`, "--anon-key", ANON_KEY);
    expect(code).toBe(EXIT.ok);
    expect(h.state.otpSent).toEqual([EMAIL]);
    expect(h.state.flows).toEqual(["implicit"]);
    expect(h.asked).toHaveLength(4);
    const cfg = loadConfig(h.fs, CFG);
    expect(cfg).toMatchObject({ supabaseUrl: PROJECT, supabaseAnonKey: ANON_KEY });
    expect(h.fs.files.has(SESSION)).toBe(true);
    expect(h.printed()).toMatch(/Connecté \(contrib@example\.org\)/);
    expect(h.printed()).toMatch(/petit-lod \(niveau de confiance 0/);
    expect(h.printed()).toMatch(/Code refusé/);
    expect(h.printed()).not.toContain(ANON_KEY);
  });

  it("le lien de l'e-mail est accepté à la place du code", async () => {
    const h = harness({ prompts: [`${PROJECT}/auth/v1/verify?token=hash-valide-123&type=magiclink&redirect_to=https://site.example`] });
    expect(await h.cli("login", "--email", EMAIL)).toBe(EXIT.ok);
  });

  it("échec : rien n'est mémorisé", async () => {
    const h = harness({ configured: false, prompts: ["000000", "000001", "000002"] });
    expect(await h.cli("login", "--email", EMAIL, "--url", PROJECT, "--anon-key", ANON_KEY)).toBe(EXIT.auth);
    expect(h.fs.files.has(CFG)).toBe(false);
    expect(h.printed()).toMatch(/abandonnée après 3 essais/);
  });

  it("projet inconnu : message d'aide, code 2 ; clé secrète refusée", async () => {
    const h = harness({ configured: false });
    expect(await h.cli("login", "--email", EMAIL)).toBe(EXIT.usage);
    expect(h.printed()).toMatch(/--anon-key/);
    const s = harness({ configured: false });
    expect(await s.cli("login", "--url", PROJECT, "--anon-key", "sb_secret_0123456789abcdefXYZ")).toBe(EXIT.usage);
    expect(s.printed()).toMatch(/SECRÈTE/);
    expect(s.printed()).not.toContain("sb_secret_0123456789abcdefXYZ");
  });

  it("--github : flux PKCE, retour sur 127.0.0.1, session ouverte", async () => {
    const h = harness();
    const port = await freePort();
    h.deps.openUrl = async (url) => {
      h.opened.push(url);
      const redirect = new URL(url).searchParams.get("redirect_to") as string;
      const res = await fetch(`${redirect}?code=bon-code`);
      expect(res.status).toBe(200);
      expect(await res.text()).toMatch(/Connexion réussie/);
    };
    expect(await runCli(h.deps, ["login", "--github", "--port", String(port)], CLI_VERSION)).toBe(EXIT.ok);
    expect(h.state.flows).toEqual(["pkce"]);
    expect(h.opened).toHaveLength(1);
    expect(decodeURIComponent(h.opened[0] as string)).toContain(`http://127.0.0.1:${port}/callback`);
    expect(h.printed()).toMatch(/Connecté/);
  });

  it("logout : efface la session locale et prévient le serveur", async () => {
    const h = harness({ loggedIn: true });
    h.fs.files.set(SESSION, '{"sb-x":"y"}');
    expect(await h.cli("logout")).toBe(EXIT.ok);
    expect(h.fs.files.has(SESSION)).toBe(false);
    expect(h.state.signedOut).toBe(true);
  });
});

describe("loginWithGitHub (serveur de retour local)", () => {
  const auth = (exchange: AuthClient["exchangeCodeForSession"]): AuthClient =>
    ({
      signInWithOAuth: async ({ options }: { options: { redirectTo: string } }) => ({ data: { url: `https://p.supabase.co/auth/v1/authorize?redirect_to=${encodeURIComponent(options.redirectTo)}` }, error: null }),
      exchangeCodeForSession: exchange,
    }) as unknown as AuthClient;
  const ok: AuthClient["exchangeCodeForSession"] = async () => ({ data: { session: { user: { id: ME, email: EMAIL } }, user: { id: ME, email: EMAIL } }, error: null });

  it("ignore les autres chemins, n'accepte qu'un seul retour, puis ferme le serveur", async () => {
    let redirect = "";
    const who = await loginWithGitHub({
      auth: auth(ok),
      port: 0,
      say: () => undefined,
      onListening: (r) => (redirect = r),
      openUrl: async () => {
        expect((await fetch(redirect.replace("/callback", "/favicon.ico"))).status).toBe(404);
        expect((await fetch(`${redirect}?code=x`)).status).toBe(200);
        expect((await fetch(`${redirect}?code=y`)).status).toBe(410);
      },
    });
    expect(who).toEqual({ userId: ME, email: EMAIL });
    await expect(fetch(`${redirect}?code=z`)).rejects.toThrow();
  });

  it("refus du fournisseur, délai, interruption, port occupé", async () => {
    let redirect = "";
    await expect(
      loginWithGitHub({
        auth: auth(ok),
        port: 0,
        say: () => undefined,
        onListening: (r) => (redirect = r),
        openUrl: async () => void (await fetch(`${redirect}?error=access_denied&error_description=refus%C3%A9`)),
      }),
    ).rejects.toMatchObject({ code: "login.oauth_failed", message: expect.stringMatching(/refusé/) });

    await expect(loginWithGitHub({ auth: auth(ok), port: 0, say: () => undefined, openUrl: async () => undefined, timeoutMs: 50 })).rejects.toMatchObject({ code: "login.timeout" });

    const ctl = new AbortController();
    const pending = loginWithGitHub({ auth: auth(ok), port: 0, say: () => undefined, openUrl: async () => void setTimeout(() => ctl.abort(), 10), signal: ctl.signal });
    await expect(pending).rejects.toMatchObject({ code: "login.aborted" });

    const busy = createServer();
    await new Promise<void>((r) => busy.listen(0, "127.0.0.1", () => r()));
    const port = (busy.address() as { port: number }).port;
    try {
      await expect(loginWithGitHub({ auth: auth(ok), port, say: () => undefined, openUrl: async () => undefined })).rejects.toBeInstanceOf(LoginError);
      await expect(loginWithGitHub({ auth: auth(ok), port, say: () => undefined, openUrl: async () => undefined })).rejects.toMatchObject({ code: "login.port_unavailable" });
    } finally {
      await new Promise<void>((r) => busy.close(() => r()));
    }
  });

  it("parseOtpInput : code ou lien", () => {
    expect(parseOtpInput(" 123-456 ", EMAIL)).toEqual({ email: EMAIL, token: "123456", type: "email" });
    expect(parseOtpInput("12345678", EMAIL)).toEqual({ email: EMAIL, token: "12345678", type: "email" });
    expect(parseOtpInput("https://p.supabase.co/auth/v1/verify?token=abcdef0123&type=signup", EMAIL)).toEqual({ token_hash: "abcdef0123", type: "signup" });
    expect(parseOtpInput("https://site.example/confirm#token_hash=abcdef0123&type=email", EMAIL)).toEqual({ token_hash: "abcdef0123", type: "email" });
    expect(parseOtpInput("https://site.example/confirm?token_hash=abcdef0123&type=recovery", EMAIL)).toEqual({ token_hash: "abcdef0123", type: "magiclink" });
    expect(parseOtpInput("12345", EMAIL)).toBeNull();
    expect(parseOtpInput("https://site.example/", EMAIL)).toBeNull();
    expect(parseOtpInput("bonjour", EMAIL)).toBeNull();
  });
});

// =====================================================================================

describe("status", () => {
  it("non configuré : code 2", async () => {
    const h = harness({ configured: false });
    expect(await h.cli("status")).toBe(EXIT.usage);
    expect(h.printed()).toMatch(/non configuré/);
  });

  it("configuré mais non connecté : code 3", async () => {
    const h = harness();
    expect(await h.cli("status")).toBe(EXIT.auth);
    expect(h.printed()).toMatch(/non connecté/);
    expect(h.printed()).toContain(`File : ${MOCK_QUEUE_STATS.queued} en attente, ${MOCK_QUEUE_STATS.leased} en cours`);
  });

  it("connecté : profil, baux en cours, soumissions, file ; JSON sans aucune clé", async () => {
    const h = harness({ loggedIn: true, env: { ANTHROPIC_API_KEY: FAKE_AI_KEY } });
    const t = h.fake.addTask({ type_id: "material.define", title: "Ardoise de toiture" });
    await h.clock.drive(createTaskApi(h.fake.client(ME)).claim(["llm"], null));
    expect(await h.cli("status")).toBe(EXIT.ok);
    expect(h.printed()).toMatch(/petit-lod/);
    expect(h.printed()).toMatch(new RegExp(`${t.id.slice(0, 8)} « Ardoise de toiture » \\(material\\.define\\), expire dans 15 min`));
    expect(h.printed()).toMatch(/Clé publique Supabase : définie \(source : config\.json\)/);
    h.out.length = 0;
    expect(await h.cli("status", "--json")).toBe(EXIT.ok);
    const report = JSON.parse(h.out.join("\n"));
    expect(report).toMatchObject({ supabaseUrl: PROJECT, anonKeyConfigured: true, user: { id: ME }, submissionsLast24h: 0 });
    expect(report.leases).toHaveLength(1);
    expect(h.out.join("\n")).not.toContain(ANON_KEY);
    expect(h.printed()).not.toContain(FAKE_AI_KEY);
  });
});

// =====================================================================================

describe("doctor", () => {
  it("installation complète : tout est vert, la clé d'IA est nommée mais jamais montrée", async () => {
    const h = harness({
      loggedIn: true,
      blender: PINNED,
      env: { ANTHROPIC_API_KEY: FAKE_AI_KEY, [ENV.capabilities]: "llm,blender" },
      probeAi: async () => ({ ok: true, detail: "clé et modèle acceptés" }),
    });
    expect(await h.cli("doctor")).toBe(EXIT.ok);
    const text = h.printed();
    expect(text).toMatch(/✔ Clés d'IA[^\n]*ANTHROPIC_API_KEY/);
    expect(text).not.toContain(FAKE_AI_KEY);
    expect(text).not.toContain(ANON_KEY);
    expect(text).toMatch(/✔ Blender[^\n]*4\.5/);
    expect(text).toMatch(/✔ Fournisseur d'IA\s+Anthropic · claude-opus-5-5 \(clé ANTHROPIC_API_KEY ; plafond 1 \$ par session\) — clé et modèle acceptés/);
    expect(text).toMatch(/✔ Tâches exécutables ici\s+asset\.create, material\.define, .*asset\.verify\.replay, logic\.review/);
    expect(text).not.toMatch(/asset\.review\.visual/);
    expect(text).toMatch(/Tout est prêt/);
  });

  it("signale Node trop ancien, Supabase injoignable, Blender déclaré mais absent", async () => {
    const h = harness({ nodeVersion: "v20.11.1", health: { ok: false, status: 0, detail: "injoignable (fetch failed)" }, config: { capabilities: ["blender"] } });
    expect(await h.cli("doctor", "--json")).toBe(EXIT.failure);
    const report = JSON.parse(h.out.join("\n")) as { ok: boolean; checks: Array<{ id: string; status: string }> };
    const status = Object.fromEntries(report.checks.map((c) => [c.id, c.status]));
    expect(report.ok).toBe(false);
    expect(status).toMatchObject({ node: "fail", reachable: "fail", schema: "skip", session: "skip", blender: "fail", executors: "warn" });
  });

  it("clé d'IA refusée : échec ; aucun fournisseur : avertissement ; types hors de portée retirés", async () => {
    const bad = harness({ env: { ANTHROPIC_API_KEY: FAKE_AI_KEY, [ENV.capabilities]: "llm,vision" }, probeAi: async () => ({ ok: false, detail: "Anthropic : clé refusée (HTTP 401)" }) });
    expect(await bad.cli("doctor")).toBe(EXIT.failure);
    expect(bad.printed()).toMatch(/✖ Fournisseur d'IA[^\n]*clé refusée/);
    expect(bad.printed()).toMatch(/! Tâches exécutables ici\s+aucune/);
    const none = harness({ env: { [ENV.capabilities]: "llm" } });
    expect(await none.cli("doctor")).toBe(EXIT.ok);
    expect(none.printed()).toMatch(/! Fournisseur d'IA\s+Aucun fournisseur d'IA configuré/);
    const blind = harness({ env: { ANTHROPIC_API_KEY: FAKE_AI_KEY, [ENV.capabilities]: "vision" }, probeAi: async () => ({ ok: true, detail: "ok", vision: false }) });
    expect(await blind.cli("doctor")).toBe(EXIT.ok);
    expect(blind.printed()).toMatch(/! Tâches exécutables ici\s+aucune/);
  });

  it("Blender d'une autre version : avertissement ; non connecté : avertissement", async () => {
    const h = harness({ blender: { ...PINNED, version: "5.2", pinned: false } });
    expect(await h.cli("doctor")).toBe(EXIT.ok);
    expect(h.printed()).toMatch(/! Blender[^\n]*5\.2[^\n]*4\.5/);
    expect(h.printed()).toMatch(/! Session\s+non connecté/);
  });

  it("configuration corrompue : échec lisible", async () => {
    const h = harness({ configured: false });
    h.fs.files.set(CFG, "{");
    expect(await h.cli("doctor")).toBe(EXIT.failure);
    expect(h.printed()).toMatch(/✖ Fichier de configuration[^\n]*JSON invalide/);
  });
});

// =====================================================================================

describe("run", () => {
  it("refuse de démarrer sans capacités, ou avec « blender » sans Blender", async () => {
    const h = harness({ loggedIn: true, executors: submitMaterial });
    expect(await h.cli("run")).toBe(EXIT.usage);
    expect(h.printed()).toMatch(/--capabilities/);
    expect(await h.cli("run", "-c", "llm,blender")).toBe(EXIT.usage);
    expect(h.printed()).toMatch(/Blender est introuvable/);
    expect(await h.cli("run", "-c", "gpu")).toBe(EXIT.usage);
    expect(h.fake.calls).toHaveLength(0);
  });

  it("aucun type à la portée des capacités : ne réclame rien, code 5", async () => {
    const h = harness({ loggedIn: true });
    h.fake.addTask({ type_id: "material.define" });
    // Les exécuteurs n'ont rien pu préparer (IA injoignable, par exemple).
    expect(await h.cli("run", "-c", "llm")).toBe(EXIT.noExecutor);
    // Types demandés impossibles avec ces capacités : même pas de connexion.
    const v = harness({ loggedIn: true, setup: async () => Promise.reject(new Error("ne doit pas être appelé")) });
    expect(await v.cli("run", "-c", "vision", "-t", "material.define,asset.create")).toBe(EXIT.noExecutor);
    for (const x of [h, v]) {
      expect(x.fake.calls).toHaveLength(0);
      expect(x.printed()).toMatch(/rien n'est réclamé/);
    }
  });

  it("prépare les exécuteurs : réglages d'IA, Blender sondé, capacités retirées, dépense affichée", async () => {
    const seen: unknown[] = [];
    const h = harness({
      loggedIn: true,
      blender: { ...PINNED, version: null, pinned: null },
      setup: async (r) => {
        seen.push(r);
        return {
          executors: submitMaterial,
          capabilities: ["llm"],
          notes: [
            { level: "info", text: "IA : prête." },
            { level: "warn", text: "Capacité « blender » retirée : essai" },
          ],
          spending: () => "Dépense d'IA de la session : 0,0100 $ sur 2,00 $ (1 appel(s), 10 jetons).",
        };
      },
    });
    h.deps.probeBlender = async (b) => ({ ...b, version: "5.2", pinned: false });
    h.fake.addTask({ type_id: "material.define" });
    expect(await h.cli("run", "-c", "llm,blender", "--once", "--ai-provider", "openai", "--model", "gpt-x", "--max-usd", "2")).toBe(EXIT.ok);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      capabilities: ["llm", "blender"],
      ai: { provider: "openai", model: "gpt-x", maxUsd: "2" },
      user: { id: ME },
      profile: { id: ME },
      blender: { version: "5.2", pinned: false },
      cliVersion: CLI_VERSION,
    });
    expect(h.fake.callsOf("claim_task")[0]?.args).toEqual({ p_capabilities: ["llm"], p_type_ids: ["material.define"] });
    expect(h.out.join("\n")).toMatch(/IA : prête\.[\s\S]*Dépense d'IA de la session/);
    expect(h.err.join("\n")).toMatch(/Capacité « blender » retirée/);
  });

  it("plafond d'IA atteint : types retirés, arrêt propre, code 4", async () => {
    const h = harness({
      loggedIn: true,
      executors: {
        "material.define": async () => ({
          kind: "release",
          reason: "plafond",
          disable: { typeIds: ["material.define"], cause: "ai_budget", message: "Plafond de dépense de la session atteint." },
        }),
      },
    });
    h.fake.addTask({ type_id: "material.define" });
    expect(await h.cli("run", "-c", "llm")).toBe(EXIT.quota);
    expect(h.printed()).toMatch(/Types retirés pour cette session \(material\.define\)/);
    expect(h.printed()).toMatch(/Arrêt : plafond de dépense d'IA atteint/);
  });

  it("non connecté : code 3, rien n'est réclamé", async () => {
    const h = harness({ executors: submitMaterial });
    expect(await h.cli("run", "-c", "llm")).toBe(EXIT.auth);
    expect(h.fake.calls).toHaveLength(0);
  });

  it("exécute la file jusqu'au bout avec --once et mémorise les réglages avec --save", async () => {
    const h = harness({ loggedIn: true, executors: submitMaterial });
    h.fake.addTask({ type_id: "material.define", title: "Ardoise" });
    h.fake.addTask({ type_id: "material.define", title: "Tuile" });
    expect(await h.cli("run", "-c", "vision,llm", "-t", "material.define,logic.review", "--once", "--save")).toBe(EXIT.ok);
    expect(h.fake.submissions).toHaveLength(2);
    expect(h.printed()).toMatch(/Hors de portée des capacités disponibles, ignorés : logic\.review/);
    expect(h.printed()).toMatch(/✔ Tâche [0-9a-f]{8} soumise/);
    expect(h.printed()).toMatch(/Arrêt : file vide\. Bilan : 2 soumise\(s\)/);
    expect(loadConfig(h.fs, CFG)).toMatchObject({ capabilities: ["llm", "vision"], typeIds: ["material.define", "logic.review"] });
    expect(h.fake.callsOf("claim_task")[0]?.args).toEqual({ p_capabilities: ["llm", "vision"], p_type_ids: ["material.define"] });
  });

  it("Ctrl+C : bail rendu, code 130", async () => {
    const ctl = new AbortController();
    const h = harness({
      loggedIn: true,
      executors: {
        "material.define": async (ctx) => {
          await h.clock.sleep(600_000, ctx.signal);
          throw new Error("interrompu");
        },
      },
    });
    h.deps.signal = ctl.signal;
    const task = h.fake.addTask({ type_id: "material.define" });
    h.clock.at(h.clock.now() + 30_000, () => ctl.abort());
    expect(await h.cli("run", "-c", "llm")).toBe(EXIT.interrupted);
    expect(h.fake.tasks.get(task.id)).toMatchObject({ status: "queued", lease_owner: null });
    expect(h.printed()).toMatch(/rendue à la file \(arrêt demandé\)/);
    expect(h.printed()).toMatch(/Arrêt : arrêt demandé/);
  });

  it("les messages affichés sont masqués par la garde de secrets", async () => {
    const h = harness({
      loggedIn: true,
      env: { OPENAI_API_KEY: `sk-proj-${"k".repeat(40)}` },
      executors: {
        "material.define": async (ctx) => {
          ctx.log(`clé utilisée : sk-proj-${"k".repeat(40)}`);
          return { kind: "release", reason: "test" };
        },
      },
    });
    h.fake.addTask({ type_id: "material.define" });
    expect(await h.cli("run", "-c", "llm", "--once")).toBe(EXIT.ok);
    expect(h.printed()).toContain("[masqué:OPENAI_API_KEY]");
    expect(h.printed()).not.toContain("k".repeat(40));
  });
});

describe("affichage des événements", () => {
  it("chaque type d'événement a un rendu (ou est volontairement muet)", () => {
    const task = { id: mockUuid(1), title: "T", type_id: "material.define", attempts: 1, max_attempts: 3 } as never;
    const err = new BackendError("network", "fetch failed");
    const summary = { stopReason: "idle", message: null, processed: 0, submitted: 0, released: 0, failed: 0, lost: 0, uncertain: 0, submissions: [] } as const;
    const events: LoopEvent[] = [
      { type: "start", capabilities: ["llm"], typeIds: ["material.define"] },
      { type: "claimed", task, leaseMs: 900_000 },
      { type: "idle", sleepMs: 15_000 },
      { type: "claim_retry", error: err, sleepMs: 2_000 },
      { type: "lease_slot_wait", message: "trop de tâches", sleepMs: 30_000 },
      { type: "skipped_repeat", taskIds: [mockUuid(1)], sleepMs: 15_000 },
      { type: "heartbeat", taskId: mockUuid(1), expiresAt: "x" },
      { type: "heartbeat_failed", taskId: mockUuid(1), error: err, retryInMs: 5_000 },
      { type: "lease_lost", taskId: mockUuid(1), message: "aucun bail" },
      { type: "executor_log", taskId: mockUuid(1), message: "étape" },
      { type: "execution_failed", taskId: mockUuid(1), message: "boum" },
      { type: "executor_abandoned", taskId: mockUuid(1), graceMs: 30_000 },
      { type: "submit_blocked", taskId: mockUuid(1), message: "secret" },
      { type: "submit_retry", taskId: mockUuid(1), error: err, sleepMs: 2_000 },
      { type: "submitted", taskId: mockUuid(1), submissionId: mockUuid(2) },
      { type: "submit_rejected", taskId: mockUuid(1), message: "G0" },
      { type: "submit_uncertain", taskId: mockUuid(1), message: "?" },
      { type: "released", taskId: mockUuid(1), reason: "r" },
      { type: "release_failed", taskId: mockUuid(1), reason: "r", error: new BackendError("no_lease", "aucun bail") },
      { type: "release_failed", taskId: mockUuid(1), reason: "r", error: err },
      { type: "types_disabled", typeIds: ["material.define"], remaining: ["logic.review"], message: "plafond" },
      { type: "stopped", summary: { ...summary, submissions: [] } },
    ];
    const silent = new Set(["heartbeat", "stopped"]);
    for (const e of events) {
      const d = describeEvent(e);
      if (silent.has(e.type)) expect(d).toBeNull();
      else expect(d?.text.length).toBeGreaterThan(0);
    }
    expect(describeEvent(events[18] as LoopEvent)?.text).toMatch(/déjà rendu ou expiré/);
  });
});
