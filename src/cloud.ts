// Rendu dans le cloud, payé en crédits (méthodes `cloud.render.*` de Bobine, permission
// `cloud:render`, contrat : docs/plugins/cloud-gpu.md §5.1 du dépôt de Bobine). Bobine recopie la
// plage utilisée du clip, l'envoie, suit la tâche, télécharge et importe le résultat ; le plugin
// annonce le prix, suit la progression et propose `ReplaceClipMedia` comme après un rendu local.
// Le SDK ne connaît pas encore ces méthodes : types locaux, appels bruts (`bobine.call`).
// TODO(publication) : `engines.bobine` de bobine.json à monter à la version qui apporte
// `cloud.render` (pas encore fixée) ; le SDK doit connaître la permission `cloud:render`.
import { type Bobine, BobineError } from "@bobine/plugin-sdk";
import type { TextKey } from "./i18n";
import type { Options } from "./options";

/** Pourquoi le cloud refuse un rendu (`available: false`). */
export type CloudReason =
  | "signed_out"
  | "no_credits"
  | "too_long"
  | "too_large"
  | "offline"
  | "plan";

export type CloudEstimate = {
  available: boolean;
  reason?: CloudReason | (string & {});
  credits: number;
  credits_left: number;
  eta_s: number;
  source: { width: number; height: number; fps: number; duration_ms: number };
};

export type CloudPhase = "upload" | "queued" | "render" | "download" | "import";
export const PHASES: CloudPhase[] = ["upload", "queued", "render", "download", "import"];

export type CloudProgress = { job: string; phase: CloudPhase; progress: number; eta_s: number };
/** Le média est importé dans le projet, pas encore posé sur le clip ; `source_in` en flicks. */
export type CloudDone = { job: string; media: string; source_in: number; credits: number };
export type CloudFailed = { job: string; code: string; message: string; refunded: boolean };

export type BlurParams = { shutter_s: number; quality: Options["quality"] };
export type CloudRequest = { clip: string; op: "smoothine.blur"; params: BlurParams };

/** Ce dont le rendu cloud a besoin de Bobine (remplacé par un faux dans les tests). */
export type CloudHost = {
  estimate(request: CloudRequest): Promise<CloudEstimate>;
  start(request: CloudRequest): Promise<{ job: string }>;
  cancel(job: string): Promise<void>;
  onProgress(handler: (event: CloudProgress) => void): () => void;
  onDone(handler: (event: CloudDone) => void): () => void;
  onFailed(handler: (event: CloudFailed) => void): () => void;
};

type RawCall = (method: string, params?: unknown) => Promise<unknown>;
type RawOn = (name: string, handler: (data: unknown) => void) => () => void;

export function cloudHost(bobine: Bobine): CloudHost {
  // Méthodes et événements absents du SDK : on passe par l'appel brut du protocole.
  const call = bobine.call as unknown as RawCall;
  const on = bobine.on as unknown as RawOn;
  const listen =
    <T>(name: string, guard: (data: unknown) => data is T) =>
    (handler: (event: T) => void) =>
      on(name, (data) => {
        if (guard(data)) handler(data);
      });
  return {
    estimate: (request) => call("cloud.render.estimate", request) as Promise<CloudEstimate>,
    start: (request) => call("cloud.render.start", request) as Promise<{ job: string }>,
    cancel: async (job) => {
      await call("cloud.render.cancel", { job });
    },
    onProgress: listen("cloud.progress", isProgress),
    onDone: listen("cloud.done", isDone),
    onFailed: listen("cloud.failed", isFailed),
  };
}

const record = (data: unknown): Record<string, unknown> | null =>
  typeof data === "object" && data !== null ? (data as Record<string, unknown>) : null;
const finite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

function isProgress(data: unknown): data is CloudProgress {
  const m = record(data);
  return (
    !!m &&
    typeof m.job === "string" &&
    PHASES.includes(m.phase as CloudPhase) &&
    finite(m.progress) &&
    finite(m.eta_s)
  );
}

function isDone(data: unknown): data is CloudDone {
  const m = record(data);
  return (
    !!m &&
    typeof m.job === "string" &&
    typeof m.media === "string" &&
    finite(m.source_in) &&
    finite(m.credits)
  );
}

function isFailed(data: unknown): data is CloudFailed {
  const m = record(data);
  return (
    !!m &&
    typeof m.job === "string" &&
    typeof m.code === "string" &&
    typeof m.message === "string" &&
    typeof m.refunded === "boolean"
  );
}

/** Ce que le serveur calcule : l'obturateur déjà converti en secondes du média, et la qualité. */
export function cloudRequest(clip: string, shutterSeconds: number, options: Options): CloudRequest {
  return {
    clip,
    op: "smoothine.blur",
    params: { shutter_s: shutterSeconds, quality: options.quality },
  };
}

/** Au-delà de ce temps de rendu local, le cloud est mis en avant. */
export const PREFER_CLOUD_AFTER_S = 180;

/**
 * Le cloud est mis en avant si le rendu local est long, ou si la machine n'a qu'un GPU logiciel
 * (WARP, lavapipe) ; sinon il reste un choix discret sous le bouton local.
 */
export function preferCloud(localSeconds: number | null, software: boolean): boolean {
  return software || (localSeconds !== null && localSeconds > PREFER_CLOUD_AFTER_S);
}

const REASONS: Record<CloudReason, TextKey> = {
  signed_out: "cloudSignedOut",
  no_credits: "cloudNoCredits",
  too_long: "cloudTooLong",
  too_large: "cloudTooLarge",
  offline: "cloudOffline",
  plan: "cloudPlan",
};

/** Raison d'un refus (estimation ou erreur de `start`) → texte ; un code inconnu reste générique. */
export function reasonText(reason: string | undefined): TextKey {
  return (reason && REASONS[reason as CloudReason]) || "cloudUnavailable";
}

/** Ce que le panneau sait du cloud pour le clip et les réglages montrés. */
export type CloudOffer =
  | { state: "unsupported" }
  | { state: "measuring" }
  | { state: "error" }
  | { state: "ready"; estimate: CloudEstimate };

/** Second choix du panneau : visible ?, mis en avant ?, bouton actif ?, et sa ligne de texte. */
export type CloudChoice = {
  shown: boolean;
  prominent: boolean;
  enabled: boolean;
  text: TextKey;
  values: Record<string, string | number>;
};

/**
 * Décide l'allure du choix « Rendre dans le cloud » d'après l'estimation du cloud et le temps du
 * rendu local (`null` tant que le GPU n'est pas mesuré). `format` rend les durées et nombres lisibles.
 */
export function cloudChoice(
  offer: CloudOffer,
  local: { seconds: number | null; software: boolean },
  format: { duration(seconds: number): string; count(value: number): string },
): CloudChoice {
  const prominent = preferCloud(local.seconds, local.software);
  const base = { shown: true, prominent, enabled: false, values: {} };
  switch (offer.state) {
    case "unsupported":
      return { ...base, shown: false, prominent: false, text: "cloudUnavailable" };
    case "measuring":
      return { ...base, text: "cloudMeasuring" };
    case "error":
      return { ...base, text: "cloudUnavailable" };
  }
  const e = offer.estimate;
  if (e.available) {
    return {
      ...base,
      enabled: true,
      text: "cloudSummary",
      values: { time: format.duration(e.eta_s), credits: format.count(e.credits) },
    };
  }
  return {
    ...base,
    text: reasonText(e.reason),
    values: { credits: format.count(e.credits), left: format.count(e.credits_left) },
  };
}

/** Bobine trop ancienne ou permission refusée : le choix du cloud n'est pas montré du tout. */
export function cloudUnsupported(error: unknown): boolean {
  return (
    error instanceof BobineError &&
    (error.code === "unknown_method" || error.code === "permission_denied")
  );
}

/** Échec annoncé par Bobine (`cloud.failed`). */
export class CloudFailure extends Error {
  readonly failed: CloudFailed;

  constructor(failed: CloudFailed) {
    super(failed.message);
    this.name = "CloudFailure";
    this.failed = failed;
  }
}

/** Rendu annulé par l'utilisateur. */
export class CloudCancelled extends Error {
  constructor() {
    super("the cloud render was cancelled");
    this.name = "CloudCancelled";
  }
}

export type CloudRun = {
  /** Résultat (`cloud.done`) ; rejette avec `CloudFailure`, `CloudCancelled` ou l'erreur de `start`. */
  done: Promise<CloudDone>;
  /** Annule la tâche (même avant que Bobine ait rendu son id). */
  cancel(): Promise<void>;
};

/**
 * Lance un rendu dans le cloud et le suit jusqu'à `cloud.done` ou `cloud.failed`. Les événements
 * arrivés avant la réponse de `start` (id encore inconnu) sont gardés puis rejoués.
 */
export function runInCloud(
  host: CloudHost,
  request: CloudRequest,
  onProgress: (event: CloudProgress) => void,
): CloudRun {
  let job: string | null = null;
  let cancelled = false;
  let settled = false;
  const early: { job: string; apply: () => void }[] = [];
  const offs: (() => void)[] = [];
  let resolveDone: (value: CloudDone) => void = () => undefined;
  let rejectDone: (error: unknown) => void = () => undefined;
  const done = new Promise<CloudDone>((resolve, reject) => {
    resolveDone = resolve;
    rejectDone = reject;
  });

  const settle = (apply: () => void) => {
    if (settled) return;
    settled = true;
    for (const off of offs) off();
    apply();
  };
  const forJob = (id: string, apply: () => void) => {
    if (settled) return;
    if (job === null) early.push({ job: id, apply });
    else if (id === job) apply();
  };

  offs.push(
    host.onProgress((event) => forJob(event.job, () => onProgress(event))),
    host.onDone((event) => forJob(event.job, () => settle(() => resolveDone(event)))),
    host.onFailed((event) =>
      forJob(event.job, () =>
        settle(() => rejectDone(cancelled ? new CloudCancelled() : new CloudFailure(event))),
      ),
    ),
  );

  host.start(request).then(
    async (started) => {
      job = started.job;
      if (cancelled) {
        await host.cancel(job).catch(() => undefined);
        return;
      }
      for (const event of early.splice(0)) if (event.job === job) event.apply();
    },
    (error: unknown) => settle(() => rejectDone(cancelled ? new CloudCancelled() : error)),
  );

  return {
    done,
    async cancel() {
      if (cancelled || settled) return;
      cancelled = true;
      // Bobine arrête le suivi et le serveur rembourse ce qui n'a pas été calculé ; le plugin
      // n'attend pas la confirmation pour rendre la main.
      if (job !== null) await host.cancel(job).catch(() => undefined);
      settle(() => rejectDone(new CloudCancelled()));
    },
  };
}
