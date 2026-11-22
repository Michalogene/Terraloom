/**
 * Socle commun des fournisseurs d'IA du contributeur (jalon C16).
 *
 * Ce module ne connaît aucun fournisseur en particulier. Il apporte :
 *  - l'interface commune (`AiProvider`) : texte, sortie JSON structurée, vision ;
 *  - les erreurs typées (`AiError`), toujours passées par la garde de secrets avant d'exister ;
 *  - le PLAFOND DE DÉPENSE de la session (`createSpendLimiter`) : chaque appel réserve d'abord
 *    son coût au pire (entrée estimée par excès + sortie maximale), puis règle le coût réel ;
 *    un appel dont le pire cas dépasserait le reste du budget n'est jamais envoyé ;
 *  - l'adaptation des schémas JSON aux dialectes des fournisseurs ;
 *  - l'extraction tolérante d'une réponse JSON, l'appel HTTP (délai, interruption, erreurs)
 *    et les nouveaux essais bornés.
 *
 * Règle 10 (CLAUDE.md) : la clé d'IA n'apparaît ici que comme valeur opaque transmise à
 * l'adaptateur du fournisseur. Aucun message d'erreur, aucun résultat, aucun `ModelInfo` ne la
 * contient : tout texte sortant passe par `SecretGuard.redact`, et une réponse du modèle qui
 * recopie un secret est refusée (`AiError` « leak »).
 */
import type { ModelInfo } from "@terraloom/contracts";
import { systemClock } from "../loop";
import type { Clock } from "../loop";
import type { SecretGuard } from "../secrets";

// =====================================================================================
// Vocabulaire
// =====================================================================================

export const AI_PROVIDER_IDS = ["anthropic", "openai", "google", "ollama"] as const;
export type AiProviderId = (typeof AI_PROVIDER_IDS)[number];

export const AI_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type AiEffort = (typeof AI_EFFORTS)[number];

export const AI_IMAGE_MEDIA_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
export type AiImageMediaType = (typeof AI_IMAGE_MEDIA_TYPES)[number];

/** Taille maximale d'une image (limite la plus basse des fournisseurs pris en charge). */
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
/** Nombre maximal d'images dans une requête. */
export const MAX_IMAGES_PER_REQUEST = 20;

export type AiContentPart =
  | { type: "text"; text: string }
  | { type: "image"; mediaType: AiImageMediaType; data: Uint8Array };

export interface AiMessage {
  role: "user" | "assistant";
  content: string | readonly AiContentPart[];
}

export interface AiRequest {
  /** Consignes système (rôle, règles). */
  system?: string | undefined;
  /** Conversation : commence et finit par un message `user` (aucun pré-remplissage). */
  messages: readonly AiMessage[];
  /** Plafond de jetons de sortie de CET appel (défaut : réglage de la session). */
  maxOutputTokens?: number | undefined;
  /** Interruption (Ctrl+C, bail perdu) : l'appel s'arrête au plus vite. */
  signal?: AbortSignal | undefined;
}

/** Schéma JSON (draft 2020-12), par exemple `z.toJSONSchema(TASK_RESULT_SCHEMAS[type])`. */
export type JsonSchema = Record<string, unknown>;

export interface AiJsonRequest extends AiRequest {
  schema: JsonSchema;
  /** Nom court du schéma (certains fournisseurs l'exigent). */
  schemaName?: string | undefined;
}

/**
 * Garantie offerte sur la forme de la réponse JSON :
 *  - `strict` : le fournisseur contraint le décodage au schéma (contraintes fines exceptées) ;
 *  - `guided` : le schéma est transmis au fournisseur mais pas entièrement imposé ;
 *  - `prompt` : le schéma figure seulement dans les consignes.
 * Dans tous les cas, la validation par les schémas Zod des contrats reste à faire (jalon C17).
 */
export type JsonEnforcement = "strict" | "guided" | "prompt";

export interface AiUsage {
  /** Jetons d'entrée facturés (cache compris), null si le fournisseur ne les donne pas. */
  inputTokens: number | null;
  outputTokens: number | null;
  /** Coût imputé au plafond de la session, en dollars US. */
  costUsd: number;
  /** Vrai si le coût est une estimation au pire (usage non communiqué). */
  costEstimated: boolean;
}

export interface AiTextResult {
  text: string;
  usage: AiUsage;
  /** Prêt pour `submit_task` (`p_model_info`) : fournisseur et modèle, JAMAIS de clé. */
  modelInfo: ModelInfo;
}

export interface AiJsonResult extends AiTextResult {
  /** Valeur JSON analysée, NON validée : la confronter au schéma Zod du contrat. */
  value: unknown;
  enforcement: JsonEnforcement;
}

export interface AiCapabilities {
  text: true;
  json: true;
  vision: boolean;
}

export interface AiProbeResult {
  ok: boolean;
  /** Message lisible, déjà masqué. */
  detail: string;
  /** Capacité de vision constatée, si le fournisseur la décrit. */
  vision?: boolean | undefined;
}

export interface AiProvider {
  readonly id: AiProviderId;
  readonly model: string;
  readonly capabilities: AiCapabilities;
  generateText(request: AiRequest): Promise<AiTextResult>;
  generateJson(request: AiJsonRequest): Promise<AiJsonResult>;
  /** Vérifie la clé et le modèle sans rien générer (aucun jeton facturé). */
  probe(signal?: AbortSignal): Promise<AiProbeResult>;
  /** Forme sérialisable sans aucun secret. */
  toJSON(): { id: AiProviderId; model: string; capabilities: AiCapabilities };
}

// =====================================================================================
// Erreurs
// =====================================================================================

export type AiErrorKind =
  /** Réglage absent ou invalide (fournisseur, modèle, clé manquante…). */
  | "config"
  /** Requête mal formée côté CLI (conversation, image, plafond de sortie). */
  | "invalid_request"
  /** Clé refusée ou droits insuffisants. */
  | "auth"
  /** Modèle inconnu du fournisseur. */
  | "not_found"
  /** Requête refusée par le fournisseur (400, 413, 422…). */
  | "bad_request"
  /** Trop de requêtes ou quota du compte du fournisseur : réessayable. */
  | "rate_limit"
  /** Erreur transitoire du fournisseur (5xx, surcharge) : réessayable. */
  | "server"
  /** Réseau injoignable : réessayable. */
  | "network"
  /** Délai de l'appel dépassé : réessayable. */
  | "timeout"
  /** Interruption demandée (signal). */
  | "aborted"
  /** Plafond de dépense ou de jetons de la session atteint. */
  | "budget"
  /** Capacité absente (vision sur un modèle de texte…). */
  | "unsupported"
  /** Le modèle ou ses filtres de sécurité ont refusé de répondre. */
  | "refusal"
  /** Réponse coupée par le plafond de jetons de sortie. */
  | "truncated"
  /** Réponse vide. */
  | "empty"
  /** Réponse qui n'est pas du JSON. */
  | "invalid_json"
  /** La réponse contient un secret de l'environnement : elle est jetée. */
  | "leak"
  /** Réponse du fournisseur inattendue. */
  | "protocol";

const RETRYABLE_KINDS: ReadonlySet<AiErrorKind> = new Set(["rate_limit", "server", "network", "timeout"]);

export class AiError extends Error {
  override readonly name = "AiError";
  readonly retryable: boolean;
  constructor(
    readonly kind: AiErrorKind,
    message: string,
    readonly details: {
      provider?: AiProviderId | undefined;
      status?: number | undefined;
      /** Délai demandé par le fournisseur avant un nouvel essai. */
      retryAfterMs?: number | undefined;
      /** Texte (masqué) produit par le modèle, pour une boucle de réparation. */
      text?: string | undefined;
    } = {},
  ) {
    super(message);
    this.retryable = RETRYABLE_KINDS.has(kind);
  }
}

/** Erreur « aborted » si le signal est interrompu. */
export function throwIfAborted(signal: AbortSignal | undefined, provider?: AiProviderId): void {
  if (signal?.aborted) throw new AiError("aborted", "Appel à l'IA interrompu.", { provider });
}

/** Classe une réponse HTTP en échec. Le message du fournisseur est conservé (il sera masqué). */
export function errorFromStatus(provider: AiProviderId, status: number, message: string, retryAfterMs?: number): AiError {
  const label = PROVIDER_LABELS[provider];
  const text = message.trim() ? `${label} : ${message.trim()} (HTTP ${status})` : `${label} : HTTP ${status}`;
  const kind: AiErrorKind =
    status === 401 || status === 403
      ? "auth"
      : status === 404
        ? "not_found"
        : status === 408
          ? "timeout"
          : status === 429
            ? "rate_limit"
            : status >= 500
              ? "server"
              : "bad_request";
  return new AiError(kind, text, { provider, status, retryAfterMs });
}

/** `retry-after` (secondes ou date HTTP) -> millisecondes, borné à 120 s. */
export function parseRetryAfter(value: string | null | undefined, nowMs: number): number | undefined {
  if (!value) return undefined;
  const v = value.trim();
  if (/^\d+(?:\.\d+)?$/.test(v)) return Math.min(120_000, Math.round(Number(v) * 1000));
  const t = Date.parse(v);
  if (Number.isFinite(t)) return Math.min(120_000, Math.max(0, t - nowMs));
  return undefined;
}

export const PROVIDER_LABELS: Readonly<Record<AiProviderId, string>> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  google: "Google Gemini",
  ollama: "Ollama",
};

// =====================================================================================
// Tarifs
// =====================================================================================

/** Tarif en dollars US par million de jetons. */
export interface ModelPrice {
  inputPerMTok: number;
  outputPerMTok: number;
  /** Lecture du cache (défaut : prix d'entrée). */
  cacheReadPerMTok?: number | undefined;
  /** Écriture du cache (défaut : prix d'entrée). */
  cacheWritePerMTok?: number | undefined;
  /** Tarif différent au-delà d'un nombre de jetons d'entrée par requête. */
  longContext?: { aboveInputTokens: number; inputPerMTok: number; outputPerMTok: number } | undefined;
}

export const FREE_PRICE: Readonly<ModelPrice> = { inputPerMTok: 0, outputPerMTok: 0 };

export interface ModelSpec {
  /** Identifiant exact du modèle chez le fournisseur. */
  id: string;
  price: ModelPrice;
  vision: boolean;
  /** Sortie JSON contrainte par schéma disponible. */
  structuredOutput: boolean;
}

/**
 * Modèle d'une table : identifiant exact, sinon le plus long préfixe suivi d'un séparateur
 * (`-`, `@`, `:`, `.`), ce qui couvre les instantanés datés (`modele-2026-10-01`).
 */
export function lookupModel<T extends { id: string }>(table: readonly T[], model: string): T | null {
  let best: T | null = null;
  for (const entry of table) {
    if (entry.id === model) return entry;
    if (model.startsWith(entry.id) && /^[-@:.]/.test(model.slice(entry.id.length)) && (!best || entry.id.length > best.id.length)) best = entry;
  }
  return best;
}

/** Prix le plus élevé d'une table : estimation prudente pour un modèle inconnu. */
export function highestPrice(table: readonly { price: ModelPrice }[]): ModelPrice {
  let input = 0;
  let output = 0;
  for (const { price } of table) {
    input = Math.max(input, price.inputPerMTok, price.longContext?.inputPerMTok ?? 0, price.cacheWritePerMTok ?? 0);
    output = Math.max(output, price.outputPerMTok, price.longContext?.outputPerMTok ?? 0);
  }
  return { inputPerMTok: input, outputPerMTok: output };
}

export interface TokenCounts {
  /** Jetons d'entrée hors cache. */
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number | undefined;
  cacheWriteTokens?: number | undefined;
}

/**
 * Coût en MICRO-dollars, entier arrondi par excès : $/Mjeton × jetons = µ$, donc les sommes
 * du plafond sont exactes.
 */
export function costMicroUsd(price: ModelPrice, counts: TokenCounts): number {
  const cacheRead = counts.cacheReadTokens ?? 0;
  const cacheWrite = counts.cacheWriteTokens ?? 0;
  const totalInput = counts.inputTokens + cacheRead + cacheWrite;
  const long = price.longContext && totalInput > price.longContext.aboveInputTokens ? price.longContext : null;
  const inputRate = long ? long.inputPerMTok : price.inputPerMTok;
  const outputRate = long ? long.outputPerMTok : price.outputPerMTok;
  const scale = long ? long.inputPerMTok / (price.inputPerMTok || 1) : 1;
  const readRate = (price.cacheReadPerMTok ?? price.inputPerMTok) * (long ? scale : 1);
  const writeRate = (price.cacheWritePerMTok ?? price.inputPerMTok) * (long ? scale : 1);
  const micro = counts.inputTokens * inputRate + counts.outputTokens * outputRate + cacheRead * readRate + cacheWrite * writeRate;
  // Arrondi par excès, à un epsilon près pour ne pas compter 1 µ$ de trop sur un produit exact.
  return Math.max(0, Math.ceil(micro - 1e-6));
}

/** « 3,15 », « 0.25;1.5 », « 3/15 » ou « 3 15 » : entrée puis sortie, en $ par million de jetons (point décimal). */
export function parsePriceOverride(input: string): ModelPrice {
  const parts = input
    .trim()
    .split(/[\s,;/]+/)
    .filter((p) => p.length > 0);
  const nums = parts.map((p) => (/^\d+(?:\.\d+)?$/.test(p) ? Number(p) : Number.NaN));
  if (nums.length !== 2 || nums.some((n) => !Number.isFinite(n) || n < 0 || n > 10_000)) {
    throw new AiError("config", `Tarif invalide « ${input} » : attendu « entrée,sortie » en dollars par million de jetons, par exemple « 3,15 ».`);
  }
  return { inputPerMTok: nums[0] as number, outputPerMTok: nums[1] as number };
}

// =====================================================================================
// Plafond de dépense de la session
// =====================================================================================

export interface SpendLimits {
  /** Dépense maximale de la session, en dollars US (> 0). */
  maxUsd: number;
  /** Jetons maximaux (entrée + sortie) de la session ; null = pas de plafond de jetons. */
  maxTokens: number | null;
}

export interface SpendSnapshot {
  maxUsd: number;
  spentUsd: number;
  /** Réservé par les appels en cours. */
  reservedUsd: number;
  remainingUsd: number;
  maxTokens: number | null;
  inputTokens: number;
  outputTokens: number;
  requests: number;
  /** Vrai si au moins un coût imputé est une estimation au pire. */
  estimated: boolean;
}

export interface SpendReservation {
  readonly id: number;
  readonly microUsd: number;
  readonly tokens: number;
  readonly label: string;
}

export interface SpendLimiter {
  readonly limits: Readonly<SpendLimits>;
  /** Réserve le coût au pire d'un appel ; AiError « budget » si le reste ne suffit pas. */
  reserve(request: { microUsd: number; tokens: number; label: string }): SpendReservation;
  /** Remplace la réservation par le coût réel (jamais plus que nécessaire, jamais moins que zéro). */
  settle(reservation: SpendReservation, actual: { microUsd: number; inputTokens: number; outputTokens: number; estimated: boolean }): void;
  /** Annule une réservation (aucun jeton facturé : erreur HTTP, refus avant envoi). */
  release(reservation: SpendReservation): void;
  snapshot(): SpendSnapshot;
}

/** Plafond par défaut d'une session, en dollars. */
export const DEFAULT_MAX_USD = 1;
/** Plafond accepté au plus, en dollars (protège d'une faute de frappe « 10000 »). */
export const MAX_ALLOWED_USD = 1000;

const usd = (micro: number) => micro / 1_000_000;

export function createSpendLimiter(limits: SpendLimits): SpendLimiter {
  if (!Number.isFinite(limits.maxUsd) || limits.maxUsd <= 0 || limits.maxUsd > MAX_ALLOWED_USD) {
    throw new AiError("config", `Plafond de dépense invalide (${limits.maxUsd}) : attendu un montant en dollars, strictement positif et au plus ${MAX_ALLOWED_USD}.`);
  }
  if (limits.maxTokens !== null && (!Number.isSafeInteger(limits.maxTokens) || limits.maxTokens <= 0)) {
    throw new AiError("config", `Plafond de jetons invalide (${limits.maxTokens}) : attendu un entier strictement positif.`);
  }
  const frozen: Readonly<SpendLimits> = Object.freeze({ maxUsd: limits.maxUsd, maxTokens: limits.maxTokens });
  const maxMicro = Math.floor(limits.maxUsd * 1_000_000);
  let spentMicro = 0;
  let spentTokens = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let requests = 0;
  let estimated = false;
  let nextId = 1;
  const open = new Map<number, SpendReservation>();
  const reservedMicro = () => {
    let s = 0;
    for (const r of open.values()) s += r.microUsd;
    return s;
  };
  const reservedTokens = () => {
    let s = 0;
    for (const r of open.values()) s += r.tokens;
    return s;
  };
  const take = (reservation: SpendReservation) => {
    if (!open.delete(reservation.id)) throw new Error(`Réservation de dépense inconnue ou déjà réglée (${reservation.id}).`);
  };

  return {
    limits: frozen,
    reserve({ microUsd, tokens, label }) {
      const micro = Math.max(0, Math.ceil(microUsd));
      const tok = Math.max(0, Math.ceil(tokens));
      const committed = spentMicro + reservedMicro();
      if (committed + micro > maxMicro) {
        throw new AiError(
          "budget",
          `Plafond de dépense de la session atteint : ${label} coûterait jusqu'à ${formatUsd(usd(micro))}, il reste ${formatUsd(usd(Math.max(0, maxMicro - committed)))} sur ${formatUsd(limits.maxUsd)} (TERRALOOM_AI_MAX_USD).`,
        );
      }
      if (limits.maxTokens !== null && spentTokens + reservedTokens() + tok > limits.maxTokens) {
        throw new AiError(
          "budget",
          `Plafond de jetons de la session atteint : ${label} pourrait consommer ${tok} jetons, il en reste ${Math.max(0, limits.maxTokens - spentTokens - reservedTokens())} sur ${limits.maxTokens} (TERRALOOM_AI_MAX_TOKENS).`,
        );
      }
      const reservation: SpendReservation = Object.freeze({ id: nextId++, microUsd: micro, tokens: tok, label });
      open.set(reservation.id, reservation);
      return reservation;
    },
    settle(reservation, actual) {
      take(reservation);
      spentMicro += Math.max(0, Math.ceil(actual.microUsd));
      const inTok = Math.max(0, Math.round(actual.inputTokens));
      const outTok = Math.max(0, Math.round(actual.outputTokens));
      inputTokens += inTok;
      outputTokens += outTok;
      spentTokens += inTok + outTok;
      requests++;
      if (actual.estimated) estimated = true;
    },
    release(reservation) {
      take(reservation);
    },
    snapshot() {
      const reserved = reservedMicro();
      return {
        maxUsd: limits.maxUsd,
        spentUsd: usd(spentMicro),
        reservedUsd: usd(reserved),
        remainingUsd: usd(Math.max(0, maxMicro - spentMicro - reserved)),
        maxTokens: limits.maxTokens,
        inputTokens,
        outputTokens,
        requests,
        estimated,
      };
    },
  };
}

/** 0,1234 -> « 0,1234 $ » (4 décimales sous 1 $, 2 au-delà). */
export function formatUsd(value: number): string {
  const digits = Math.abs(value) < 1 ? 4 : 2;
  return `${value.toFixed(digits).replace(".", ",")} $`;
}

// =====================================================================================
// Estimation des jetons d'entrée (par excès)
// =====================================================================================

/** Jetons comptés pour une image : majorant des fournisseurs pour une vignette ≤ 1568 px. */
export const IMAGE_TOKEN_ESTIMATE = 2_000;
const MESSAGE_OVERHEAD_TOKENS = 8;
const encoder = new TextEncoder();

/**
 * Majorant du nombre de jetons d'entrée : un jeton pour deux octets UTF-8 (les tokeniseurs
 * courants dépassent rarement un jeton pour trois octets, même sur du JSON ou du français).
 */
export function estimateInputTokens(system: string | undefined, messages: readonly AiMessage[]): number {
  let bytes = system ? encoder.encode(system).length : 0;
  let images = 0;
  for (const m of messages) {
    if (typeof m.content === "string") bytes += encoder.encode(m.content).length;
    else
      for (const p of m.content) {
        if (p.type === "text") bytes += encoder.encode(p.text).length;
        else images++;
      }
  }
  return Math.ceil(bytes / 2) + images * IMAGE_TOKEN_ESTIMATE + (messages.length + 1) * MESSAGE_OVERHEAD_TOKENS;
}

// =====================================================================================
// Validation des requêtes
// =====================================================================================

function imageMatches(mediaType: AiImageMediaType, d: Uint8Array): boolean {
  switch (mediaType) {
    case "image/png":
      return d.length >= 8 && d[0] === 0x89 && d[1] === 0x50 && d[2] === 0x4e && d[3] === 0x47 && d[4] === 0x0d && d[5] === 0x0a && d[6] === 0x1a && d[7] === 0x0a;
    case "image/jpeg":
      return d.length >= 3 && d[0] === 0xff && d[1] === 0xd8 && d[2] === 0xff;
    case "image/webp":
      return d.length >= 12 && d[0] === 0x52 && d[1] === 0x49 && d[2] === 0x46 && d[3] === 0x46 && d[8] === 0x57 && d[9] === 0x45 && d[10] === 0x42 && d[11] === 0x50;
  }
}

/** Parties d'un message, la forme courte (chaîne) devenant une partie texte. */
export function partsOf(message: AiMessage): readonly AiContentPart[] {
  return typeof message.content === "string" ? [{ type: "text", text: message.content }] : message.content;
}

/** Texte d'un message sans image (les messages `assistant` n'en ont jamais). */
export function textOf(message: AiMessage): string {
  return partsOf(message)
    .map((p) => (p.type === "text" ? p.text : ""))
    .join("");
}

export function hasImages(messages: readonly AiMessage[]): boolean {
  return messages.some((m) => partsOf(m).some((p) => p.type === "image"));
}

/** Contrôle la forme d'une requête avant tout appel (et donc avant toute dépense). */
export function validateRequest(request: AiRequest, provider: AiProviderId, maxOutputLimit: number): void {
  const fail = (message: string) => {
    throw new AiError("invalid_request", message, { provider });
  };
  if (!Array.isArray(request.messages) || request.messages.length === 0) fail("Requête à l'IA sans message.");
  if (request.system !== undefined && typeof request.system !== "string") fail("Consignes système invalides.");
  const first = request.messages[0] as AiMessage;
  const last = request.messages[request.messages.length - 1] as AiMessage;
  if (first.role !== "user") fail("La conversation doit commencer par un message « user ».");
  if (last.role !== "user") fail("La conversation doit finir par un message « user » (pas de réponse pré-remplie).");
  let images = 0;
  request.messages.forEach((m, i) => {
    let messageImages = 0;
    if (m.role !== "user" && m.role !== "assistant") fail(`Message ${i} : rôle inconnu.`);
    const parts = partsOf(m);
    if (!Array.isArray(parts) || parts.length === 0) fail(`Message ${i} : contenu vide.`);
    let text = "";
    for (const p of parts) {
      if (p.type === "text") {
        if (typeof p.text !== "string") fail(`Message ${i} : texte invalide.`);
        text += p.text;
      } else if (p.type === "image") {
        if (m.role !== "user") fail(`Message ${i} : seuls les messages « user » peuvent contenir des images.`);
        if (!(AI_IMAGE_MEDIA_TYPES as readonly string[]).includes(p.mediaType)) fail(`Message ${i} : type d'image non pris en charge (${String(p.mediaType)} ; attendu ${AI_IMAGE_MEDIA_TYPES.join(", ")}).`);
        if (!(p.data instanceof Uint8Array) || p.data.length === 0) fail(`Message ${i} : image vide.`);
        if (p.data.length > MAX_IMAGE_BYTES) fail(`Message ${i} : image trop lourde (${p.data.length} octets, ${MAX_IMAGE_BYTES} au plus).`);
        if (!imageMatches(p.mediaType, p.data)) fail(`Message ${i} : le contenu de l'image ne correspond pas au type ${p.mediaType}.`);
        images++;
        messageImages++;
      } else fail(`Message ${i} : partie de contenu inconnue.`);
    }
    if (messageImages === 0 && text.trim().length === 0) fail(`Message ${i} : texte vide.`);
  });
  if (images > MAX_IMAGES_PER_REQUEST) fail(`Trop d'images dans la requête (${images}, ${MAX_IMAGES_PER_REQUEST} au plus).`);
  const max = request.maxOutputTokens;
  if (max !== undefined && (!Number.isSafeInteger(max) || max < 1 || max > maxOutputLimit)) {
    fail(`Plafond de jetons de sortie invalide (${String(max)}) : entier entre 1 et ${maxOutputLimit} pour ce fournisseur.`);
  }
}

// =====================================================================================
// Schémas JSON
// =====================================================================================

type Node = Record<string, unknown>;
const isNode = (v: unknown): v is Node => v !== null && typeof v === "object" && !Array.isArray(v);

/** Copie profonde d'une valeur JSON. */
export function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

const SUBSCHEMA_MAPS = ["properties", "$defs", "definitions", "patternProperties", "dependentSchemas"] as const;
const SUBSCHEMA_LISTS = ["anyOf", "oneOf", "allOf", "prefixItems"] as const;
const SUBSCHEMA_SINGLE = ["items", "additionalProperties", "not", "contains", "if", "then", "else", "propertyNames", "unevaluatedProperties", "unevaluatedItems"] as const;

/** Visite chaque sous-schéma (préfixe : parent avant enfants), avec sa profondeur d'objet. */
export function visitSchema(schema: unknown, visit: (node: Node, path: string, objectDepth: number) => void, path = "#", objectDepth = 0): void {
  if (!isNode(schema)) return;
  visit(schema, path, objectDepth);
  const depth = schema.type === "object" || isNode(schema.properties) ? objectDepth + 1 : objectDepth;
  for (const key of SUBSCHEMA_MAPS) {
    const map = schema[key];
    if (isNode(map)) for (const k of Object.keys(map)) visitSchema(map[k], visit, `${path}/${key}/${k}`, key === "properties" || key === "patternProperties" ? depth : objectDepth);
  }
  for (const key of SUBSCHEMA_LISTS) {
    const list = schema[key];
    if (Array.isArray(list)) list.forEach((s, i) => visitSchema(s, visit, `${path}/${key}/${i}`, depth));
  }
  for (const key of SUBSCHEMA_SINGLE) {
    const sub = schema[key];
    if (isNode(sub)) visitSchema(sub, visit, `${path}/${key}`, depth);
  }
}

/** Ajoute des contraintes retirées à la description, au format du SDK Anthropic (« {clé: valeur} »). */
export function moveToDescription(node: Node, keys: readonly string[]): void {
  const moved: string[] = [];
  for (const k of keys) {
    if (k in node) {
      moved.push(`${k}: ${JSON.stringify(node[k])}`);
      delete node[k];
    }
  }
  if (moved.length === 0) return;
  const desc = typeof node.description === "string" && node.description ? `${node.description}\n\n` : "";
  node.description = `${desc}{${moved.join(", ")}}`;
}

/**
 * Forme portable commune : sans `$schema`, `oneOf` -> `anyOf` (les variantes des contrats
 * s'excluent déjà par leur discriminant), tuples homogènes (`prefixItems`) -> tableaux bornés,
 * bornes triviales des entiers de Zod (±2^53−1) retirées.
 */
export function normalizeSchema(schema: JsonSchema): JsonSchema {
  const root = cloneJson(schema);
  delete root.$schema;
  visitSchema(root, (node) => {
    delete node.$schema;
    delete node.$id;
    if (Array.isArray(node.oneOf) && !Array.isArray(node.anyOf)) {
      node.anyOf = node.oneOf;
      delete node.oneOf;
    }
    if (Array.isArray(node.prefixItems) && node.prefixItems.length > 0) {
      const first = JSON.stringify(node.prefixItems[0]);
      const homogeneous = node.prefixItems.every((p) => JSON.stringify(p) === first);
      const closed = node.items === undefined || node.items === false;
      if (homogeneous && closed) {
        const n = node.prefixItems.length;
        node.items = node.prefixItems[0];
        if (node.minItems === undefined || (node.minItems as number) < n) node.minItems = n;
        if (node.maxItems === undefined || (node.maxItems as number) > n) node.maxItems = n;
        delete node.prefixItems;
      }
    }
    if (node.type === "integer") {
      if (node.minimum === -Number.MAX_SAFE_INTEGER) delete node.minimum;
      if (node.maximum === Number.MAX_SAFE_INTEGER) delete node.maximum;
    }
  });
  return root;
}

export type SchemaIssue =
  /** Racine qui n'est pas un objet. */
  | "root_not_object"
  /** Dictionnaire à clés libres (`additionalProperties` non faux, `patternProperties`). */
  | "open_object"
  /** Propriété facultative (absente de `required`). */
  | "optional_property"
  /** Valeur quelconque (schéma sans type ni alternative). */
  | "any_value"
  /** Tuple hétérogène (`prefixItems` restant). */
  | "tuple"
  /** Référence récursive. */
  | "recursive"
  /** Intersection (`allOf`). */
  | "all_of"
  /** Composition logique (`not`, `if`/`then`/`else`, dépendances). */
  | "composition";

/** Particularités d'un schéma (normalisé) qui empêchent un décodage strict chez certains fournisseurs. */
export function schemaIssues(schema: JsonSchema): { issues: Set<SchemaIssue>; maxObjectDepth: number; propertyCount: number; enumValues: number } {
  const issues = new Set<SchemaIssue>();
  let maxObjectDepth = 0;
  let propertyCount = 0;
  let enumValues = 0;
  if (schema.type !== "object") issues.add("root_not_object");
  visitSchema(schema, (node, _path, depth) => {
    maxObjectDepth = Math.max(maxObjectDepth, depth);
    const props = isNode(node.properties) ? Object.keys(node.properties) : [];
    propertyCount += props.length;
    if (Array.isArray(node.enum)) enumValues += node.enum.length;
    const isObject = node.type === "object" || isNode(node.properties);
    if (isObject) {
      const ap = node.additionalProperties;
      if ((ap !== undefined && ap !== false) || node.patternProperties !== undefined) {
        // `additionalProperties` absent sur un objet sans propriétés = dictionnaire libre.
        issues.add("open_object");
      } else if (ap === undefined && props.length === 0) issues.add("open_object");
      const required = Array.isArray(node.required) ? new Set(node.required as string[]) : new Set<string>();
      if (props.some((p) => !required.has(p))) issues.add("optional_property");
    }
    if (Array.isArray(node.prefixItems)) issues.add("tuple");
    if (node.allOf !== undefined) issues.add("all_of");
    if (node.not !== undefined || node.if !== undefined || node.then !== undefined || node.else !== undefined || node.dependentSchemas !== undefined || node.dependentRequired !== undefined) issues.add("composition");
    const typed = node.type !== undefined || node.enum !== undefined || node.const !== undefined || node.$ref !== undefined || Array.isArray(node.anyOf) || Array.isArray(node.oneOf) || Array.isArray(node.allOf);
    if (!typed) issues.add("any_value");
  });
  if (hasRecursiveRef(schema)) issues.add("recursive");
  return { issues, maxObjectDepth, propertyCount, enumValues };
}

function refsIn(node: unknown): string[] {
  const out: string[] = [];
  visitSchema(node, (n) => {
    if (typeof n.$ref === "string") out.push(n.$ref);
  });
  return out;
}

/** Vrai si une référence pointe vers la racine ou forme un cycle entre définitions. */
export function hasRecursiveRef(schema: JsonSchema): boolean {
  const defs: Record<string, unknown> = { ...(isNode(schema.$defs) ? schema.$defs : {}), ...(isNode(schema.definitions) ? schema.definitions : {}) };
  const target = (ref: string): string | null => {
    const m = /^#\/(?:\$defs|definitions)\/([^/]+)$/.exec(ref);
    return m ? decodeURIComponent((m[1] as string).replace(/~1/g, "/").replace(/~0/g, "~")) : null;
  };
  const rootRefs = refsIn({ ...schema, $defs: undefined, definitions: undefined });
  if (rootRefs.some((r) => r === "#" || r.startsWith("#/properties") || r.startsWith("#/items"))) return true;
  for (const name of Object.keys(defs)) {
    const refs = refsIn(defs[name]);
    if (refs.some((r) => r === "#" || r.startsWith("#/properties"))) return true;
  }
  // Recherche de cycle dans le graphe des définitions.
  const state = new Map<string, 1 | 2>();
  const dfs = (name: string): boolean => {
    const s = state.get(name);
    if (s === 1) return true;
    if (s === 2) return false;
    state.set(name, 1);
    for (const r of refsIn(defs[name])) {
      const t = target(r);
      if (t !== null && t in defs && dfs(t)) return true;
    }
    state.set(name, 2);
    return false;
  };
  return Object.keys(defs).some((n) => dfs(n));
}

/** Nom de schéma accepté partout : [A-Za-z0-9_-]{1,64}. */
export function schemaNameOf(name: string | undefined): string {
  const cleaned = (name ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^A-Za-z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 64);
  return cleaned || "response";
}

/** Consigne ajoutée au système quand le fournisseur n'impose pas le schéma lui-même. */
export function jsonInstruction(schema: JsonSchema, enforcement: JsonEnforcement): string {
  const head =
    enforcement === "strict"
      ? "Réponds par un objet JSON conforme au schéma imposé."
      : "Réponds UNIQUEMENT par un objet JSON valide, sans texte avant ni après et sans bloc de code, conforme à ce schéma JSON :";
  return enforcement === "strict" ? head : `${head}\n${JSON.stringify(schema)}`;
}

/** Ajoute un paragraphe aux consignes système. */
export function appendSystem(system: string | undefined, extra: string): string {
  return system && system.trim() ? `${system.trimEnd()}\n\n${extra}` : extra;
}

// =====================================================================================
// Extraction d'une réponse JSON
// =====================================================================================

/**
 * Analyse la réponse d'un modèle : JSON brut, sinon le contenu d'un bloc de code, sinon le
 * premier objet `{…}` de la réponse. Renvoie `undefined` si rien n'est du JSON.
 */
export function parseJsonText(text: string): { value: unknown } | undefined {
  const t = text.replace(/^﻿/, "").trim();
  const attempt = (s: string): { value: unknown } | undefined => {
    try {
      return { value: JSON.parse(s) as unknown };
    } catch {
      return undefined;
    }
  };
  const direct = attempt(t);
  if (direct) return direct;
  const fence = /```(?:json|JSON)?[ \t]*\r?\n([\s\S]*?)\r?\n?```/.exec(t);
  if (fence) {
    const inner = attempt((fence[1] as string).trim());
    if (inner) return inner;
  }
  const start = t.indexOf("{");
  const end = t.lastIndexOf("}");
  if (start >= 0 && end > start) {
    const inner = attempt(t.slice(start, end + 1));
    if (inner) return inner;
  }
  return undefined;
}

// =====================================================================================
// HTTP
// =====================================================================================

export type AiFetch = (input: string, init: { method: string; headers: Record<string, string>; body?: string | undefined; signal: AbortSignal }) => Promise<Response>;

export interface HttpRequest {
  provider: AiProviderId;
  fetch: AiFetch;
  url: string;
  method?: "GET" | "POST";
  headers: Record<string, string>;
  body?: unknown;
  timeoutMs: number;
  signal?: AbortSignal | undefined;
  clock: Clock;
  /** Extrait le message d'erreur du corps d'une réponse en échec. */
  errorMessage(body: unknown, raw: string): string;
}

export interface HttpResponse {
  status: number;
  body: unknown;
}

/**
 * Un appel HTTP JSON : délai, interruption, classement des erreurs. Aucune en-tête n'est
 * jamais recopiée dans un message (elles portent la clé).
 */
export async function httpJson(req: HttpRequest): Promise<HttpResponse> {
  throwIfAborted(req.signal, req.provider);
  const label = PROVIDER_LABELS[req.provider];
  const ctl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    ctl.abort();
  }, req.timeoutMs);
  const onAbort = () => ctl.abort();
  req.signal?.addEventListener("abort", onAbort, { once: true });
  try {
    let response: Response;
    try {
      response = await req.fetch(req.url, {
        method: req.method ?? "POST",
        headers: { accept: "application/json", ...(req.body !== undefined ? { "content-type": "application/json" } : {}), ...req.headers },
        body: req.body !== undefined ? JSON.stringify(req.body) : undefined,
        signal: ctl.signal,
      });
    } catch (e) {
      if (timedOut) throw new AiError("timeout", `${label} : délai de ${Math.max(1, Math.round(req.timeoutMs / 1000))} s dépassé.`, { provider: req.provider });
      if (req.signal?.aborted) throw new AiError("aborted", "Appel à l'IA interrompu.", { provider: req.provider });
      const cause = e instanceof Error && e.cause instanceof Error ? ` (${e.cause.message})` : "";
      throw new AiError("network", `${label} injoignable : ${e instanceof Error ? e.message : String(e)}${cause}`, { provider: req.provider });
    }
    let raw: string;
    try {
      raw = await response.text();
    } catch (e) {
      if (timedOut) throw new AiError("timeout", `${label} : délai de ${Math.max(1, Math.round(req.timeoutMs / 1000))} s dépassé.`, { provider: req.provider });
      if (req.signal?.aborted) throw new AiError("aborted", "Appel à l'IA interrompu.", { provider: req.provider });
      throw new AiError("network", `${label} : réponse interrompue (${e instanceof Error ? e.message : String(e)}).`, { provider: req.provider });
    }
    let body: unknown = undefined;
    try {
      body = raw ? (JSON.parse(raw) as unknown) : undefined;
    } catch {
      body = undefined;
    }
    if (!response.ok) {
      const retryAfter = parseRetryAfter(response.headers.get("retry-after"), req.clock.now());
      throw errorFromStatus(req.provider, response.status, req.errorMessage(body, raw.slice(0, 500)), retryAfter);
    }
    if (body === undefined) throw new AiError("protocol", `${label} : réponse qui n'est pas du JSON (HTTP ${response.status}).`, { provider: req.provider, status: response.status });
    return { status: response.status, body };
  } finally {
    clearTimeout(timer);
    req.signal?.removeEventListener("abort", onAbort);
  }
}

/** Message d'erreur courant : `{ error: { message } }`, `{ error: "…" }` ou `{ message }`. */
export function commonErrorMessage(body: unknown, raw: string): string {
  if (isNode(body)) {
    const err = body.error;
    if (typeof err === "string") return err;
    if (isNode(err) && typeof err.message === "string") return err.message;
    if (typeof body.message === "string") return body.message;
  }
  return raw.replace(/\s+/g, " ").trim().slice(0, 200);
}

/** Lecture sûre d'un chemin dans une réponse JSON. */
export function at(value: unknown, ...path: (string | number)[]): unknown {
  let v = value;
  for (const k of path) {
    if (typeof k === "number") {
      if (!Array.isArray(v)) return undefined;
      v = v[k];
    } else {
      if (!isNode(v)) return undefined;
      v = v[k];
    }
  }
  return v;
}

export const nonNegInt = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.round(v) : null);

/** Encodage base64 d'une image. */
export function base64Of(data: Uint8Array): string {
  return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("base64");
}

// =====================================================================================
// Adaptateurs et fournisseur commun
// =====================================================================================

export type FinishReason = "stop" | "length" | "refusal" | "other";

export interface UsageEntry {
  /** Modèle qui a produit ces jetons (peut différer du modèle demandé : repli, alias). */
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number | undefined;
  cacheWriteTokens?: number | undefined;
}

export interface AdapterCall {
  system: string | undefined;
  messages: readonly AiMessage[];
  maxOutputTokens: number;
  /** Schéma déjà adapté au fournisseur, ou null pour une réponse en texte libre. */
  json: { schema: JsonSchema | null; name: string; enforcement: JsonEnforcement } | null;
  signal: AbortSignal | undefined;
  timeoutMs: number;
}

export interface AdapterResult {
  text: string;
  finish: FinishReason;
  /** Raison donnée par le fournisseur (pour les messages). */
  finishDetail?: string | undefined;
  /** Usage par modèle, ou null si le fournisseur ne le communique pas. */
  usage: UsageEntry[] | null;
  /** Modèle qui a servi la réponse. */
  servedModel: string;
}

export interface PreparedSchema {
  /** Schéma à transmettre au fournisseur, ou null (consignes seules). */
  schema: JsonSchema | null;
  enforcement: JsonEnforcement;
  /** Raisons d'un mode moins strict (diagnostic). */
  notes: string[];
}

export interface ProviderAdapter {
  readonly id: AiProviderId;
  readonly model: string;
  /** Capacité de vision ; peut évoluer après `probe` (Ollama). */
  vision(): boolean;
  /** Tarif applicable à un modèle (celui qui a servi la réponse). */
  price(model: string): ModelPrice;
  /** Plafond de jetons de sortie accepté par appel. */
  readonly maxOutputTokensLimit: number;
  /** « sdk » : le SDK du fournisseur gère lui-même ses nouveaux essais. */
  readonly retries: "core" | "sdk";
  prepareSchema(schema: JsonSchema): PreparedSchema;
  call(call: AdapterCall): Promise<AdapterResult>;
  probe(signal: AbortSignal | undefined, timeoutMs: number): Promise<AiProbeResult>;
}

export interface ProviderDeps {
  guard: SecretGuard;
  limiter: SpendLimiter;
  clock?: Clock | undefined;
  /** Délai d'un appel. */
  timeoutMs: number;
  /** Nouveaux essais sur erreur transitoire (adaptateurs « core »). */
  maxRetries: number;
  /** Plafond de jetons de sortie par défaut. */
  defaultMaxOutputTokens: number;
}

const RETRY_BASE_MS = 1_000;
const RETRY_MAX_MS = 30_000;

/** Fournisseur complet à partir d'un adaptateur : validation, budget, essais, masquage, JSON. */
export function createProvider(adapter: ProviderAdapter, deps: ProviderDeps): AiProvider {
  const clock = deps.clock ?? systemClock;
  const id = adapter.id;
  const label = PROVIDER_LABELS[id];
  const defaultMax = Math.min(deps.defaultMaxOutputTokens, adapter.maxOutputTokensLimit);

  /** Toute erreur sortante : AiError au message masqué, sans cause (qui pourrait porter des en-têtes). */
  const sanitize = (e: unknown): AiError => {
    if (e instanceof AiError) {
      const text = e.details.text !== undefined ? deps.guard.redact(e.details.text) : undefined;
      return new AiError(e.kind, deps.guard.redact(e.message), { ...e.details, provider: e.details.provider ?? id, text });
    }
    const message = e instanceof Error ? e.message : String(e);
    return new AiError("protocol", deps.guard.redact(`${label} : erreur inattendue (${message}).`), { provider: id });
  };

  const capabilities = (): AiCapabilities => ({ text: true, json: true, vision: adapter.vision() });

  async function run(request: AiRequest, json: { schema: JsonSchema; name: string } | null): Promise<{ result: AdapterResult; usage: AiUsage; enforcement: JsonEnforcement | null }> {
    validateRequest(request, id, adapter.maxOutputTokensLimit);
    throwIfAborted(request.signal, id);
    if (hasImages(request.messages) && !adapter.vision()) {
      throw new AiError("unsupported", `${label} : le modèle « ${adapter.model} » ne lit pas les images (capacité « vision » indisponible ; TERRALOOM_AI_VISION=1 pour forcer).`, { provider: id });
    }
    let system = request.system;
    let prepared: (PreparedSchema & { name: string }) | null = null;
    if (json) {
      const p = adapter.prepareSchema(json.schema);
      prepared = { ...p, name: json.name };
      if (p.enforcement !== "strict") system = appendSystem(system, jsonInstruction(normalizeSchema(json.schema), p.enforcement));
    }
    const maxOutputTokens = request.maxOutputTokens ?? defaultMax;
    const estimatedInput = estimateInputTokens(system, request.messages);
    const worstCase = () => costMicroUsd(adapter.price(adapter.model), { inputTokens: estimatedInput, outputTokens: maxOutputTokens });
    const what = `l'appel à ${label} (${adapter.model})`;
    const call: AdapterCall = {
      system,
      messages: request.messages,
      maxOutputTokens,
      json: prepared ? { schema: prepared.schema, name: prepared.name, enforcement: prepared.enforcement } : null,
      signal: request.signal,
      timeoutMs: deps.timeoutMs,
    };
    const attempts = adapter.retries === "core" ? 1 + Math.max(0, deps.maxRetries) : 1;
    for (let attempt = 1; ; attempt++) {
      const reservation = deps.limiter.reserve({ microUsd: worstCase(), tokens: estimatedInput + maxOutputTokens, label: what });
      let result: AdapterResult;
      try {
        result = await adapter.call(call);
      } catch (e) {
        const err = sanitize(e);
        // Une réponse HTTP en échec n'est pas facturée ; une issue inconnue (délai, coupure,
        // interruption en vol) l'est peut-être : elle est imputée au pire, par prudence.
        if (err.kind === "network" || err.kind === "timeout" || err.kind === "aborted") {
          deps.limiter.settle(reservation, { microUsd: reservation.microUsd, inputTokens: estimatedInput, outputTokens: maxOutputTokens, estimated: true });
        } else deps.limiter.release(reservation);
        if (err.retryable && attempt < attempts && !request.signal?.aborted) {
          const wait = Math.min(RETRY_MAX_MS, err.details.retryAfterMs ?? RETRY_BASE_MS * 2 ** (attempt - 1));
          await clock.sleep(wait, request.signal);
          throwIfAborted(request.signal, id);
          continue;
        }
        throw err;
      }
      // Coût réel ; à défaut d'usage, le pire cas réservé.
      let micro = 0;
      let inputTokens = 0;
      let outputTokens = 0;
      let estimated = false;
      if (result.usage && result.usage.length > 0) {
        for (const u of result.usage) {
          micro += costMicroUsd(adapter.price(u.model || adapter.model), u);
          inputTokens += u.inputTokens + (u.cacheReadTokens ?? 0) + (u.cacheWriteTokens ?? 0);
          outputTokens += u.outputTokens;
        }
      } else {
        micro = reservation.microUsd;
        inputTokens = estimatedInput;
        outputTokens = maxOutputTokens;
        estimated = true;
      }
      deps.limiter.settle(reservation, { microUsd: micro, inputTokens, outputTokens, estimated });
      const usage: AiUsage = {
        inputTokens: estimated ? null : inputTokens,
        outputTokens: estimated ? null : outputTokens,
        costUsd: micro / 1_000_000,
        costEstimated: estimated,
      };
      return { result, usage, enforcement: prepared?.enforcement ?? null };
    }
  }

  function finish(result: AdapterResult, usage: AiUsage): AiTextResult {
    const detail = result.finishDetail ? ` (${result.finishDetail})` : "";
    if (result.finish === "refusal") throw sanitize(new AiError("refusal", `${label} : le modèle a refusé de répondre${detail}.`, { provider: id, text: result.text || undefined }));
    if (result.finish === "length") throw sanitize(new AiError("truncated", `${label} : réponse coupée par le plafond de jetons de sortie${detail}.`, { provider: id, text: result.text || undefined }));
    if (result.finish === "other") throw sanitize(new AiError("protocol", `${label} : fin de réponse inattendue${detail}.`, { provider: id, text: result.text || undefined }));
    if (!result.text.trim()) throw sanitize(new AiError("empty", `${label} : réponse vide.`, { provider: id }));
    const leak = deps.guard.findLeak(result.text, "réponse");
    if (leak) throw new AiError("leak", `${label} : la réponse du modèle contient un secret (${leak.source}) ; elle est jetée.`, { provider: id });
    return {
      text: result.text,
      usage,
      modelInfo: { provider: id, model: result.servedModel || adapter.model, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens },
    };
  }

  const provider: AiProvider = {
    id,
    model: adapter.model,
    get capabilities() {
      return capabilities();
    },
    async generateText(request) {
      try {
        const { result, usage } = await run(request, null);
        return finish(result, usage);
      } catch (e) {
        throw sanitize(e);
      }
    },
    async generateJson(request) {
      try {
        if (!isNode(request.schema)) throw new AiError("invalid_request", "Schéma JSON de la réponse absent ou invalide.", { provider: id });
        const { result, usage, enforcement } = await run(request, { schema: request.schema, name: schemaNameOf(request.schemaName) });
        const base = finish(result, usage);
        const parsed = parseJsonText(base.text);
        if (!parsed) {
          throw new AiError("invalid_json", `${label} : la réponse n'est pas du JSON valide.`, { provider: id, text: base.text });
        }
        return { ...base, value: parsed.value, enforcement: enforcement ?? "prompt" };
      } catch (e) {
        throw sanitize(e);
      }
    },
    async probe(signal) {
      try {
        const r = await adapter.probe(signal, Math.min(deps.timeoutMs, 30_000));
        return { ...r, detail: deps.guard.redact(r.detail) };
      } catch (e) {
        const err = sanitize(e);
        return { ok: false, detail: err.message };
      }
    },
    toJSON() {
      return { id, model: adapter.model, capabilities: capabilities() };
    },
  };
  return Object.freeze(provider);
}

/** Additionne deux `ModelInfo` d'une même tâche (boucle de réparation). */
export function sumModelInfo(a: ModelInfo | null, b: ModelInfo): ModelInfo {
  if (!a) return { ...b };
  const add = (x: number | null, y: number | null) => (x === null || y === null ? null : x + y);
  return { provider: b.provider, model: b.model, inputTokens: add(a.inputTokens, b.inputTokens), outputTokens: add(a.outputTokens, b.outputTokens) };
}
