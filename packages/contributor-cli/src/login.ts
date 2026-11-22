/**
 * Connexion du contributeur à Supabase Auth, depuis un terminal.
 *
 * Deux voies, sans jamais demander ni stocker de mot de passe :
 *  - **code par e-mail** (par défaut) : `signInWithOtp` envoie un code à usage unique, que le
 *    contributeur recopie (ou colle le lien reçu) ; `verifyOtp` ouvre la session ;
 *  - **GitHub** : flux OAuth PKCE avec retour sur un petit serveur HTTP local, lié à 127.0.0.1
 *    seulement, à usage unique et borné dans le temps ; `exchangeCodeForSession` ouvre la session.
 * La session est persistée par supabase-js dans `session.json` (voir config.ts).
 */
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { AuthClient, AuthLikeError, AuthSessionResult, OtpVerification } from "./supabase";

export class LoginError extends Error {
  override readonly name = "LoginError";
  constructor(
    readonly code:
      | "login.email_invalid"
      | "login.send_failed"
      | "login.code_invalid"
      | "login.too_many_attempts"
      | "login.oauth_failed"
      | "login.port_unavailable"
      | "login.timeout"
      | "login.aborted",
    message: string,
  ) {
    super(message);
  }
}

export interface LoggedIn {
  userId: string;
  email: string | null;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function describe(error: AuthLikeError): string {
  if (error.status === 429 || error.code === "over_email_send_rate_limit" || error.code === "over_request_rate_limit") {
    return "trop de demandes rapprochées : patientez une minute avant de réessayer";
  }
  return error.message;
}

function sessionOrThrow(result: AuthSessionResult, code: LoginError["code"]): LoggedIn {
  if (result.error) throw new LoginError(code, describe(result.error));
  const user = result.data.session?.user ?? result.data.user;
  if (!result.data.session || !user) throw new LoginError(code, "Supabase n'a pas ouvert de session.");
  return { userId: user.id, email: user.email ?? null };
}

/**
 * Interprète ce que le contributeur a recopié : un code de 6 à 10 chiffres, ou le lien reçu
 * par e-mail (on y lit `token_hash` ou `token`, et `type`). null si rien n'est exploitable.
 */
export function parseOtpInput(input: string, email: string): OtpVerification | null {
  const text = input.trim();
  const digits = text.replace(/[\s-]/g, "");
  if (/^\d{6,10}$/.test(digits)) return { email, token: digits, type: "email" };
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  const params = new URLSearchParams(url.search);
  // Certains modèles placent les paramètres dans le fragment.
  for (const [k, v] of new URLSearchParams(url.hash.replace(/^#/, ""))) if (!params.has(k)) params.set(k, v);
  const tokenHash = params.get("token_hash") ?? params.get("token");
  if (!tokenHash || !/^[A-Za-z0-9_-]{8,}$/.test(tokenHash)) return null;
  const rawType = params.get("type") ?? "magiclink";
  const type = rawType === "signup" || rawType === "email" ? rawType : "magiclink";
  return { token_hash: tokenHash, type };
}

export interface EmailLoginOptions {
  auth: AuthClient;
  email: string;
  /** Pose une question au contributeur et renvoie sa réponse. */
  prompt(question: string): Promise<string>;
  say(line: string): void;
  /** Essais de saisie du code avant abandon. */
  maxAttempts?: number;
}

export async function loginWithEmailCode(options: EmailLoginOptions): Promise<LoggedIn> {
  const email = options.email.trim().toLowerCase();
  if (!EMAIL.test(email)) throw new LoginError("login.email_invalid", `Adresse e-mail invalide : « ${options.email} ».`);
  const sent = await options.auth.signInWithOtp({ email, options: { shouldCreateUser: true } });
  if (sent.error) throw new LoginError("login.send_failed", `Envoi du code impossible : ${describe(sent.error)}.`);
  options.say(`Un code de connexion a été envoyé à ${email}.`);
  const maxAttempts = options.maxAttempts ?? 3;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const answer = await options.prompt("Code reçu (ou lien complet de l'e-mail) : ");
    const verification = parseOtpInput(answer, email);
    if (!verification) {
      options.say("Saisie non reconnue : recopiez le code à chiffres, ou collez le lien entier.");
      continue;
    }
    const result = await options.auth.verifyOtp(verification);
    if (!result.error) return sessionOrThrow(result, "login.code_invalid");
    if (result.error.status === 429) throw new LoginError("login.send_failed", describe(result.error));
    options.say(`Code refusé : ${describe(result.error)}.`);
  }
  throw new LoginError("login.too_many_attempts", `Connexion abandonnée après ${maxAttempts} essais.`);
}

// =====================================================================================
// GitHub (OAuth PKCE, retour local)
// =====================================================================================

/** Port par défaut du retour local (à déclarer dans Supabase : http://127.0.0.1:47615/callback). */
export const DEFAULT_CALLBACK_PORT = 47615;
export const CALLBACK_PATH = "/callback";
export const DEFAULT_LOGIN_TIMEOUT_MS = 5 * 60_000;

export interface GitHubLoginOptions {
  auth: AuthClient;
  /** Ouvre l'adresse dans le navigateur ; un échec n'est pas bloquant (l'adresse est affichée). */
  openUrl(url: string): Promise<void>;
  say(line: string): void;
  port?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Appelée dès que le serveur local écoute (tests). */
  onListening?(redirectTo: string): void;
}

const PAGE = (title: string, body: string) =>
  `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>${title}</title></head>` +
  `<body style="font-family:system-ui,sans-serif;max-width:36rem;margin:4rem auto;line-height:1.5">` +
  `<h1>${title}</h1><p>${body}</p></body></html>`;

function listen(server: Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (e: NodeJS.ErrnoException) => {
      server.off("listening", onListening);
      reject(
        e.code === "EADDRINUSE"
          ? new LoginError("login.port_unavailable", `Le port ${port} est déjà utilisé : relancez avec --port <autre port> (et déclarez ce retour dans Supabase).`)
          : e,
      );
    };
    const onListening = () => {
      server.off("error", onError);
      const addr = server.address();
      resolve(typeof addr === "object" && addr ? addr.port : port);
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, "127.0.0.1");
  });
}

export async function loginWithGitHub(options: GitHubLoginOptions): Promise<LoggedIn> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_LOGIN_TIMEOUT_MS;
  let settle!: { resolve(v: LoggedIn): void; reject(e: unknown): void };
  const done = new Promise<LoggedIn>((resolve, reject) => (settle = { resolve, reject }));
  // Le retour peut échouer pendant que l'on attend encore `openUrl` : rejet marqué traité d'emblée
  // (l'`await done` plus bas le relance normalement).
  done.catch(() => undefined);
  let handled = false;

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method !== "GET" || url.pathname !== CALLBACK_PATH) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }).end("Introuvable");
      return;
    }
    if (handled) {
      res.writeHead(410, { "Content-Type": "text/html; charset=utf-8" }).end(PAGE("Lien déjà utilisé", "Revenez au terminal."));
      return;
    }
    handled = true;
    const error = url.searchParams.get("error_description") ?? url.searchParams.get("error");
    const code = url.searchParams.get("code");
    if (error || !code) {
      res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" }).end(PAGE("Connexion refusée", "Revenez au terminal pour le détail."));
      settle.reject(new LoginError("login.oauth_failed", `GitHub / Supabase a refusé la connexion : ${error ?? "aucun code reçu"}.`));
      return;
    }
    options.auth.exchangeCodeForSession(code).then(
      (result) => {
        try {
          const who = sessionOrThrow(result, "login.oauth_failed");
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(PAGE("Connexion réussie", "Vous pouvez fermer cet onglet et revenir au terminal."));
          settle.resolve(who);
        } catch (e) {
          res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" }).end(PAGE("Connexion refusée", "Revenez au terminal pour le détail."));
          settle.reject(e);
        }
      },
      (e: unknown) => {
        res.writeHead(500, { "Content-Type": "text/html; charset=utf-8" }).end(PAGE("Erreur", "Revenez au terminal pour le détail."));
        settle.reject(new LoginError("login.oauth_failed", `Échange du code impossible : ${e instanceof Error ? e.message : String(e)}.`));
      },
    );
  });

  const timer = setTimeout(() => settle.reject(new LoginError("login.timeout", "Aucune réponse du navigateur dans le délai imparti.")), timeoutMs);
  const onAbort = () => settle.reject(new LoginError("login.aborted", "Connexion interrompue."));
  options.signal?.addEventListener("abort", onAbort, { once: true });
  try {
    if (options.signal?.aborted) throw new LoginError("login.aborted", "Connexion interrompue.");
    const port = await listen(server, options.port ?? DEFAULT_CALLBACK_PORT);
    const redirectTo = `http://127.0.0.1:${port}${CALLBACK_PATH}`;
    options.onListening?.(redirectTo);
    const started = await options.auth.signInWithOAuth({ provider: "github", options: { redirectTo, skipBrowserRedirect: true } });
    if (started.error || !started.data.url) {
      throw new LoginError("login.oauth_failed", `Connexion GitHub impossible : ${started.error ? describe(started.error) : "adresse d'autorisation absente"}.`);
    }
    const authorizeUrl = started.data.url;
    if (!/^https?:\/\//.test(authorizeUrl)) throw new LoginError("login.oauth_failed", "Adresse d'autorisation inattendue.");
    options.say("Ouvrez cette adresse dans votre navigateur pour vous connecter avec GitHub :");
    options.say(`  ${authorizeUrl}`);
    options.say(`(retour attendu sur ${redirectTo})`);
    await options.openUrl(authorizeUrl).catch(() => undefined);
    return await done;
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onAbort);
    // On laisse une seconde à la page de réponse pour partir, puis on coupe tout.
    await new Promise<void>((resolve) => {
      const force = setTimeout(() => server.closeAllConnections(), 1000);
      server.close(() => {
        clearTimeout(force);
        resolve();
      });
      server.closeIdleConnections();
    });
  }
}
