// Rendu d'un clip par le programme natif, lot par lot : images du média (`media.frames`) →
// flou (`blur`) → encodage (`media.encode.append`) → nouveau média. Indépendant de Bobine
// (`Host`) : testé avec un faux hôte.
import {
  type Bobine,
  BobineError,
  type EncodeBeginRequest,
  type FramesResult,
  type PluginCommand,
  type Rational,
} from "@bobine/plugin-sdk";
import { fpsOf, frameCount, lots } from "./model";

export type Job = {
  media: string;
  /** Plage du média lue (secondes). */
  range: { from: number; to: number };
  /** Cadence du média, gardée par le rendu (une image floutée par image). */
  fps: Rational;
  /** Taille des images demandées à Bobine. */
  frame: { width: number; height: number };
  /** Obturateur en secondes du média, et sous-images par image. */
  shutter: number;
  samples: number;
  /** Calculs de RIFE par image (pour le temps estimé). */
  passes: number;
  name: string;
};

/** Mesure du programme natif : durée d'une sous-image sur ce GPU. */
export type Estimate = { seconds_per_sample: number; adapter: string; software: boolean };

/** Réponse de `blur` (programme natif). */
export type Rendered = {
  /** Images RGBA bout à bout, à passer à `media.encode.append`. */
  raw: string;
  count: number;
  width: number;
  height: number;
  /** Instants (secondes, temps du média) de la première et de la dernière image rendues. */
  first_time: number | null;
  last_time: number | null;
};

/** Ce dont le rendu a besoin de Bobine (remplacé par un faux dans les tests). */
export type Host = {
  frames(request: {
    media: string;
    from: number;
    to: number;
    every_frame: true;
    width: number;
    height: number;
    format: "rgba";
  }): Promise<FramesResult>;
  call<T>(method: string, params: unknown, timeout: number): Promise<T>;
  /** `frames` : images prévues, pour que Bobine refuse d'emblée (`disk_full`) un rendu sans place. */
  encodeBegin(request: EncodeBeginRequest & { frames: number }): Promise<{ session: string }>;
  encodeAppend(request: { session: string; raw: string }): Promise<{ frames: number }>;
  encodeFinish(request: { session: string }): Promise<{ media: string }>;
  encodeCancel(request: { session: string }): Promise<void>;
};

export function bobineHost(bobine: Bobine): Host {
  return {
    frames: (request) => bobine.media.frames(request),
    call: <T>(method: string, params: unknown, timeout: number) =>
      bobine.native.call<T>(method, params, { timeout }),
    // `frames` : Bobine 0.5 refuse d'emblée un rendu sans place (`disk_full`), la 0.4.3 l'ignore.
    encodeBegin: (request) => bobine.media.encode.begin(request),
    encodeAppend: (request) => bobine.media.encode.append(request),
    encodeFinish: (request) => bobine.media.encode.finish(request),
    encodeCancel: (request) => bobine.media.encode.cancel(request),
  };
}

/** `ReplaceClipMedia` : le clip lit le média rendu ; `source_in` en flicks. */
export function replaceClipMedia(clip: string, media: string, sourceIn: number): PluginCommand {
  return { type: "ReplaceClipMedia", clip, media, source_in: sourceIn } as PluginCommand;
}

/** Délai maximal d'un appel au programme natif accepté par Bobine (secondes). */
const MAX_TIMEOUT_S = 600;
/** Durée visée d'un appel : assez court pour la barre de progression et le délai. */
const CALL_TARGET_S = 45;
/** Volume des images écrites par un appel (lues puis supprimées par `media.encode.append`). */
const CALL_OUT_BYTES = 256 * 1024 * 1024;

/** Images du nouveau média : une par image du média lue. */
export function outputFrames(job: Pick<Job, "range" | "fps">): number {
  return frameCount(job.range, fpsOf(job.fps) || 30);
}

/**
 * Place disque demandée par le rendu, en octets, du même calcul que Bobine
 * (`plugin_encode::space_needed`) : ProRes 422 à 3/8 d'octet par pixel, plus 2 Go de travail.
 */
export function diskNeeded(job: Pick<Job, "range" | "fps" | "frame">): number {
  return (job.frame.width * job.frame.height * outputFrames(job) * 3) / 8 + 2e9;
}

/** Mesure la durée d'une sous-image sur ce GPU. */
export function estimate(host: Host, job: Pick<Job, "frame">): Promise<Estimate> {
  return host.call<Estimate>(
    "estimate",
    { width: job.frame.width, height: job.frame.height },
    MAX_TIMEOUT_S,
  );
}

/** Secondes de calcul par image, d'après la mesure d'UNE sous-image (`estimate`). */
export function secondsPerFrame(job: Pick<Job, "passes">, secondsPerSample: number): number {
  return job.passes * secondsPerSample;
}

/** Images par appel : ~45 s de calcul et 256 Mo écrits au plus. */
export function framesPerCall(job: Job, secondsPerSample: number): number {
  const bytes = job.frame.width * job.frame.height * 4;
  const byTime = Math.floor(CALL_TARGET_S / Math.max(secondsPerFrame(job, secondsPerSample), 1e-3));
  const byBytes = Math.floor(CALL_OUT_BYTES / bytes);
  return Math.max(1, Math.min(240, byTime, byBytes));
}

/**
 * Rend le clip et importe le résultat : rend l'id du nouveau média et l'instant (secondes, temps
 * de l'ancien média) de sa première image. La session d'encodage s'ouvre avec le premier lot (sa
 * taille est celle des images reçues) ; en cas d'erreur, elle est annulée. `signal.cancelled`
 * (bouton Annuler) arrête le rendu à l'étape suivante avec l'erreur `cancelled`.
 */
export async function render(
  host: Host,
  job: Job,
  secondsPerSample: number,
  signal: { cancelled: boolean } = { cancelled: false },
): Promise<{ media: string; first: number }> {
  const fps = fpsOf(job.fps) || 30;
  const total = outputFrames(job);
  const perCall = framesPerCall(job, secondsPerSample);
  const timeout = Math.min(
    MAX_TIMEOUT_S,
    Math.ceil(perCall * secondsPerFrame(job, secondsPerSample) * 3 + 60),
  );
  const check = () => {
    if (signal.cancelled) throw new BobineError("cancelled", "the render was cancelled");
  };
  let session: string | null = null;
  try {
    let first: number | null = null;
    let after: number | null = null;
    let done = 0;
    const plan = lots(job.range, fps, job.frame);
    for (const [index, lot] of plan.entries()) {
      check();
      const frames = await host.frames({
        media: job.media,
        from: lot.from,
        to: lot.to,
        every_frame: true,
        width: job.frame.width,
        height: job.frame.height,
        format: "rgba",
      });
      if (session === null) {
        check();
        // Côtés pairs : le programme natif laisse la dernière colonne ou ligne d'une image impaire.
        ({ session } = await host.encodeBegin({
          width: frames.width - (frames.width % 2),
          height: frames.height - (frames.height % 2),
          fps: job.fps,
          name: job.name,
          frames: total,
        }));
      }
      for (let start = 0; start < frames.count; start += perCall) {
        const count = Math.min(perCall, frames.count - start);
        const last = index === plan.length - 1 && start + count >= frames.count;
        // Part de la tâche entière (les images en recouvrement comptent : bornée à 1).
        const base = Math.min(1, done / total);
        const params: Record<string, unknown> = {
          frames: frames.header,
          first: start,
          count,
          after,
          origin: first,
          last,
          fps: job.fps,
          shutter: job.shutter,
          samples: job.samples,
          progress: [base, Math.min(count / total, 1 - base)],
        };
        check();
        const result: Rendered = await host.call<Rendered>("blur", params, timeout);
        check();
        done += count;
        if (result.first_time !== null && first === null) first = result.first_time;
        if (result.last_time !== null) after = result.last_time;
        if (result.count > 0) await host.encodeAppend({ session, raw: result.raw });
      }
    }
    check();
    if (first === null || session === null) throw new Error("no_frames");
    const { media } = await host.encodeFinish({ session });
    return { media, first };
  } catch (error) {
    if (session !== null) await host.encodeCancel({ session }).catch(() => null);
    throw error;
  }
}
