// Réglages d'un rendu, préréglages et descriptif du résultat (fonctions pures, testées). Une même
// forme sert à la commande (réglages de « Mes extensions ») et au panneau (clip sélectionné).
import type { Clip, CloudPhase, MediaInfo, Rational, Sequence } from "@bobine/plugin-sdk";
import { fpsOf, frameSize, seconds, speedRate } from "./model";

export type Quality = "fast" | "fine";
export const QUALITIES: Quality[] = ["fast", "fine"];

export type Options = {
  /** Angle d'obturateur en degrés : 180 = ouvert la moitié de chaque image de la séquence. */
  angle: number;
  quality: Quality;
};

export const MIN_ANGLE = 15;
export const MAX_ANGLE = 720;
/** Obturateur le plus long accepté par le programme natif, en images du média. */
export const MAX_SHUTTER_FRAMES = 4;
/** Sous-images au plus par image (plafond du programme natif). */
export const MAX_SAMPLES = 32;
/**
 * Sous-images par demi-image du média (180° à vitesse 1) : le nombre suit la longueur de
 * l'obturateur, pour que l'écart entre deux sous-images reste le même. Choisi d'après les mesures
 * (README, « Mesures ») : 4 donne presque tout sur les mouvements d'ensemble, 8 gagne encore 1 dB
 * sur un objet qui passe devant le décor ; 2 laisse des traînées d'objet trop pauvres.
 */
export const SAMPLES_PER_HALF_FRAME: Record<Quality, number> = { fast: 4, fine: 8 };

export type PresetId = "light" | "cinema" | "edit";
export const PRESETS: { id: PresetId; angle: number }[] = [
  { id: "light", angle: 90 },
  { id: "cinema", angle: 180 },
  { id: "edit", angle: 360 },
];

/** Le préréglage de cet angle, sinon `null` (réglage libre). */
export function presetOf(o: Options): PresetId | null {
  return PRESETS.find((p) => p.angle === o.angle)?.id ?? null;
}

/** Ce qui compte du clip et de sa séquence pour proposer et décrire un rendu. */
export type Facts = {
  /** Cadence du média (fraction et nombre). */
  rate: Rational;
  fps: number;
  /** Taille des images demandées à Bobine. */
  frame: { width: number; height: number };
  /** Cadence de la séquence : l'obturateur se règle sur ses images. */
  sequenceFps: number;
  /** Vitesse du clip : un clip accéléré bouge plus vite à l'écran, son flou s'allonge. */
  speed: number;
  /** Durée du clip sur la timeline et durée du média qu'il lit (vitesse comprise), en secondes. */
  clipSeconds: number;
  sourceSeconds: number;
};

export function factsOf(clip: Clip, info: MediaInfo, sequence: Sequence): Facts {
  const speed = speedRate(clip);
  const clipSeconds = seconds(clip.duration);
  return {
    rate: info.fps,
    fps: fpsOf(info.fps) || 30,
    frame: frameSize(info),
    sequenceFps: fpsOf(sequence.fps) || 30,
    speed: Math.abs(speed) || 1,
    clipSeconds,
    sourceSeconds: clipSeconds * Math.abs(speed || 1),
  };
}

/**
 * Obturateur en secondes du média : `angle` / 360 d'une image de la séquence, multiplié par la
 * vitesse du clip. Plafonné à `MAX_SHUTTER_FRAMES` images du média (`capped`, et l'angle obtenu).
 */
export function shutterOf(
  o: Options,
  facts: Facts,
): { seconds: number; frames: number; capped: boolean; angle: number } {
  const wanted = ((o.angle / 360) * facts.speed) / facts.sequenceFps;
  const max = MAX_SHUTTER_FRAMES / facts.fps;
  const value = Math.min(wanted, max);
  return {
    seconds: value,
    frames: value * facts.fps,
    capped: wanted > max + 1e-9,
    angle: Math.round(((value * facts.sequenceFps) / facts.speed) * 360),
  };
}

/** Sous-images par image : `SAMPLES_PER_HALF_FRAME` par demi-image d'obturateur, de 1 à 32. */
export function samplesOf(o: Options, facts: Facts): number {
  const { frames } = shutterOf(o, facts);
  const n = Math.ceil(SAMPLES_PER_HALF_FRAME[o.quality] * (frames / 0.5) - 1e-9);
  return Math.min(MAX_SAMPLES, Math.max(1, n));
}

/** Calculs de RIFE par image : ses sous-images, plus le mouvement de chaque paire d'images. */
export function passesPerFrame(o: Options, facts: Facts): number {
  return samplesOf(o, facts) + Math.max(1, Math.ceil(shutterOf(o, facts).frames));
}

/** Ce que donnera le rendu : images lues (et rendues, une pour une), calculs de RIFE. */
export function outcome(o: Options, facts: Facts): { frames: number; passes: number } {
  const frames = Math.max(1, Math.round(facts.sourceSeconds * facts.fps));
  return { frames, passes: frames * passesPerFrame(o, facts) };
}

/**
 * Réglages de « Mes extensions » : les choix y sont affichés tels quels (pas de libellé traduit),
 * d'où des valeurs en français.
 */
export function settingsOf(values: Record<string, unknown>): {
  preset: PresetId;
  quality: Quality;
} {
  const preset = values.preset === "léger" ? "light" : values.preset === "edit" ? "edit" : "cinema";
  return { preset, quality: values.quality === "fine" ? "fine" : "fast" };
}

/** Réglages de départ : ceux de « Mes extensions ». */
export function initialOptions(settings: { preset: PresetId; quality: Quality }): Options {
  const preset = PRESETS.find((p) => p.id === settings.preset) ?? PRESETS[1];
  return { angle: preset?.angle ?? 180, quality: settings.quality };
}

/** Angle au pas de 15°, entre 15 et 720. */
export function clampAngle(value: number): number {
  const step = Math.round(value / 15) * 15;
  return Math.min(MAX_ANGLE, Math.max(MIN_ANGLE, Number.isFinite(step) ? step : 180));
}

/** Le rendu en cours, tel que les panneaux le montrent (même sans clip sélectionné). */
export type Job = {
  /** Clip rendu et nom de son fichier. */
  clip: string;
  name: string;
  /** Ce que fait le rendu (« Flou de bougé à 180° »). */
  label: string;
  /** 0 à 1 ; `null` tant que le calcul n'a pas commencé (mesure du GPU, chargement du modèle). */
  progress: number | null;
  /** Début (millisecondes, horloge du plugin) : le panneau en tire le temps restant. */
  started: number;
  /** Annulation demandée, en attente de l'arrêt du programme natif. */
  cancelling: boolean;
  /** Rendu dans le cloud : phase, temps restant annoncé par Bobine et instant de l'annonce (ms). */
  cloud?: CloudState;
};

/**
 * Rendu cloud : phase, temps restant annoncé par Bobine et instant de l'annonce (ms) ; `queued_at` :
 * début de l'attente d'une machine de calcul (phase `queued`) ; `min_credits` : crédits débités
 * au moins dès qu'une machine est demandée, même si le rendu est annulé.
 */
export type CloudState = {
  phase: CloudPhase;
  eta_s: number | null;
  at: number;
  queued_at?: number;
  min_credits: number;
};

const PHASES: CloudPhase[] = ["upload", "queued", "render", "download", "import"];

/** État suivant d'après un `cloud.progress` reçu à `now` ; le début de l'attente est gardé. */
export function nextCloudState(
  previous: CloudState,
  progress: { phase: CloudPhase; eta_s: number | null },
  now: number,
): CloudState {
  const state = {
    phase: progress.phase,
    eta_s: progress.eta_s,
    at: now,
    min_credits: previous.min_credits,
  };
  if (progress.phase !== "queued") return state;
  return { ...state, queued_at: previous.queued_at ?? now };
}

/** Secondes passées à attendre une machine de calcul, ou `null` hors de la file. */
export function queuedFor(job: Job, now: number): number | null {
  const cloud = job.cloud;
  if (cloud?.phase !== "queued" || cloud.queued_at === undefined) return null;
  return Math.max(0, (now - cloud.queued_at) / 1000);
}

/**
 * Crédits débités si le rendu cloud s'arrête maintenant (annulé ou passé sur la machine), ou `null`
 * si c'est gratuit : rendu local, ou clip encore en cours d'envoi (aucune machine demandée).
 */
export function stopCost(job: Job): number | null {
  if (!job.cloud || job.cloud.phase === "upload") return null;
  return job.cloud.min_credits;
}

/** Rendu à refaire sur la machine (le cloud n'avait aucune machine libre) : clip et réglages. */
export type Retry = { clip: string; options: Options };

/** Messages entre le panneau et la logique (`bobine.post`). */
export type PanelMessage =
  | { type: "hello" }
  | { type: "run"; clip: string; options: Options }
  /** Rendu dans le cloud ; `min_credits` : minimum débité annoncé par l'estimation. */
  | { type: "cloud"; clip: string; options: Options; min_credits: number }
  | { type: "cancel" }
  /** Quitter la file du cloud pour rendre sur la machine. */
  | { type: "local" }
  /** Fermer la proposition de rendre sur la machine. */
  | { type: "dismiss" }
  /**
   * `retry` : rendu cloud à refaire en local ; `cooldown` : instant (ms, horloge de la logique)
   * avant lequel un nouveau rendu cloud est refusé, 0 sans attente.
   */
  | { type: "status"; busy: boolean; job: Job | null; retry: Retry | null; cooldown: number };

export function asPanelMessage(data: unknown): PanelMessage | null {
  if (typeof data !== "object" || data === null) return null;
  const m = data as Record<string, unknown>;
  if (m.type === "hello" || m.type === "cancel" || m.type === "local" || m.type === "dismiss") {
    return { type: m.type };
  }
  if (m.type === "status" && typeof m.busy === "boolean") {
    return {
      type: "status",
      busy: m.busy,
      job: isJob(m.job) ? m.job : null,
      retry: isRetry(m.retry) ? m.retry : null,
      cooldown: typeof m.cooldown === "number" && Number.isFinite(m.cooldown) ? m.cooldown : 0,
    };
  }
  if (typeof m.clip !== "string" || !isOptions(m.options)) return null;
  if (m.type === "run") return { type: "run", clip: m.clip, options: m.options };
  if (m.type === "cloud") {
    const min = m.min_credits;
    const min_credits = typeof min === "number" && Number.isFinite(min) && min >= 0 ? min : 3;
    return { type: "cloud", clip: m.clip, options: m.options, min_credits };
  }
  return null;
}

function isRetry(value: unknown): value is Retry {
  if (typeof value !== "object" || value === null) return false;
  const r = value as Record<string, unknown>;
  return typeof r.clip === "string" && isOptions(r.options);
}

function isJob(value: unknown): value is Job {
  if (typeof value !== "object" || value === null) return false;
  const j = value as Record<string, unknown>;
  return (
    typeof j.clip === "string" &&
    typeof j.name === "string" &&
    typeof j.label === "string" &&
    (j.progress === null || (typeof j.progress === "number" && Number.isFinite(j.progress))) &&
    typeof j.started === "number" &&
    typeof j.cancelling === "boolean" &&
    (j.cloud === undefined || isCloudState(j.cloud))
  );
}

function isCloudState(value: unknown): value is CloudState {
  if (typeof value !== "object" || value === null) return false;
  const c = value as Record<string, unknown>;
  return (
    PHASES.includes(c.phase as CloudPhase) &&
    (c.eta_s === null || (typeof c.eta_s === "number" && Number.isFinite(c.eta_s))) &&
    typeof c.at === "number" &&
    (c.queued_at === undefined || typeof c.queued_at === "number") &&
    typeof c.min_credits === "number"
  );
}

function isOptions(value: unknown): value is Options {
  if (typeof value !== "object" || value === null) return false;
  const o = value as Record<string, unknown>;
  return (
    typeof o.angle === "number" &&
    Number.isFinite(o.angle) &&
    o.angle >= MIN_ANGLE &&
    o.angle <= MAX_ANGLE &&
    QUALITIES.includes(o.quality as Quality)
  );
}

/** Temps restant (secondes) d'après le temps écoulé et la progression ; `null` trop tôt pour le dire. */
export function remaining(job: Job, now: number): number | null {
  // Cloud : Bobine annonce le temps restant (file comprise), décompté depuis l'annonce.
  if (job.cloud) {
    if (job.cloud.eta_s === null) return null;
    return Math.max(0, job.cloud.eta_s - (now - job.cloud.at) / 1000);
  }
  if (job.progress === null || job.progress < 0.02) return null;
  const elapsed = (now - job.started) / 1000;
  return (elapsed * (1 - job.progress)) / job.progress;
}
