// Logique de Smoothine : tourne dans l'iframe isolée du plugin. Bobine décode les images
// (`media.frames`), le programme natif calcule le flou sur le GPU (`native.call`), Bobine encode et
// importe le résultat (`media.encode.*`), puis le plugin propose de remplacer le média du clip
// (`ReplaceClipMedia`) ; l'utilisateur applique ou annule, l'original reste dans le projet.
// Le rendu part de la commande (réglages de « Mes extensions ») ou du panneau (message `run` pour
// le clip qu'il montre) : c'est toujours la logique qui rend, le panneau peut se fermer.
// Rendu dans le cloud (message `cloud` du panneau seulement) : Bobine envoie le clip, suit la tâche
// et importe le résultat (`cloud.render.*`), la logique le suit et propose le même remplacement.
import { activeSequence, BobineError, bobine, flicks, type Sequence } from "@bobine/plugin-sdk";
import {
  CloudCancelled,
  CloudFailure,
  type CloudRun,
  cloudHost,
  cloudRequest,
  reasonText,
  runInCloud,
} from "./cloud";
import { formatCount, formatDuration, say, type TextKey } from "./i18n";
import {
  chosenVideo,
  type Found,
  fileName,
  findClip,
  type Media,
  mediaOf,
  newSourceIn,
  renderName,
  sourceRange,
} from "./model";
import {
  asPanelMessage,
  factsOf,
  initialOptions,
  type Options,
  outcome,
  type Job as PanelJob,
  passesPerFrame,
  samplesOf,
  settingsOf,
  shutterOf,
} from "./options";
import {
  bobineHost,
  diskNeeded,
  estimate,
  type Job,
  render,
  replaceClipMedia,
  secondsPerFrame,
} from "./render";

const host = bobineHost(bobine);
const cloud = cloudHost(bobine);

type Target = { sequence: Sequence; found: Found; media: Media };

/**
 * Séquence active, clip vidéo visé (`clip`, sinon le sélectionné ou celui sous la tête de
 * lecture) et son média ; ou `null` (l'utilisateur est prévenu).
 */
async function target(clip?: string): Promise<Target | null> {
  const [project, selection] = await Promise.all([bobine.project.get(), bobine.selection.get()]);
  const sequence = activeSequence(project);
  if (!project || !sequence) return null;
  const found = clip
    ? findClip(sequence, clip)
    : chosenVideo(sequence, selection.clips, flicks(selection.playhead));
  if (!found || sequence.tracks[found.trackIndex]?.kind !== "video") {
    await bobine.ui.notify("info", say("noVideo"));
    return null;
  }
  const media = mediaOf(project, found.clip);
  if (!media) {
    await bobine.ui.notify("info", say("notReady"));
    return null;
  }
  if (media.info.kind !== "video") {
    await bobine.ui.notify("info", say("notVideo"));
    return null;
  }
  return { sequence, found, media };
}

/** Codes d'erreur connus (Bobine ou programme natif) → message clair ; les autres sont nommés. */
const KNOWN: Record<string, TextKey> = {
  not_ready: "notReady",
  no_gpu: "noGpu",
  timeout: "tooSlow",
  busy: "busy",
  decode_failed: "decodeFailed",
};

async function explain(error: unknown, job: Job): Promise<void> {
  const code = error instanceof BobineError ? error.code : null;
  if (code === "disk_full") {
    const size = Math.ceil(diskNeeded(job) / 1e9);
    return bobine.ui.notify("error", say("diskFull", { size }));
  }
  const known = code ? KNOWN[code] : undefined;
  if (known) return bobine.ui.notify("info", say(known));
  await bobine.ui.notify("error", say("failed", { code: code ?? String(error).slice(0, 80) }));
  throw error;
}

/** Un rendu à la fois ; les panneaux le montrent (carte « En cours ») et peuvent l'annuler. */
let busy = false;
let current: PanelJob | null = null;
let signal = { cancelled: false };
let lastPost = 0;

/** Envoie l'état aux panneaux ; la progression au plus 4 fois par seconde. */
function publish(force = true): void {
  const now = Date.now();
  if (!force && now - lastPost < 250) return;
  lastPost = now;
  void bobine.post({ type: "status", busy, job: current, consented }).catch(() => undefined);
}

function setBusy(value: boolean, job: PanelJob | null = null): void {
  busy = value;
  current = job;
  publish();
}

bobine.on("progress", ({ value }) => {
  if (!current || current.cloud || value === null) return;
  current = { ...current, progress: value };
  publish(false);
});

/** Rendu cloud en cours (sa tâche s'annule par `cloud.render.cancel`). */
let cloudRun: CloudRun | null = null;
/**
 * L'utilisateur a accepté l'envoi du clip au cloud. Gardé pendant la session de Bobine seulement :
 * l'iframe isolée n'a aucun stockage durable.
 */
let consented = false;

/** Bouton Annuler d'un panneau : le rendu s'arrête à l'étape suivante, le calcul natif tout de suite. */
async function cancel(): Promise<void> {
  if (!busy || !current || signal.cancelled) return;
  signal.cancelled = true;
  current = { ...current, cancelling: true };
  publish();
  if (cloudRun) await cloudRun.cancel();
  else await bobine.native.stop().catch(() => undefined);
}

/** Refus de `cloud.render.start` (codes de Bobine ou du serveur) → message clair. */
const CLOUD_ERRORS: Record<string, TextKey> = { busy: "cloudBusy" };

async function explainCloud(error: unknown): Promise<void> {
  if (error instanceof CloudCancelled) return bobine.ui.notify("info", say("cloudCancelled"));
  if (error instanceof CloudFailure) {
    const { message, refunded } = error.failed;
    const text = say(refunded ? "cloudFailedRefunded" : "cloudFailedKept", {
      message: message.slice(0, 80) || error.failed.code,
    });
    return bobine.ui.notify("error", text);
  }
  const code = error instanceof BobineError ? error.code : undefined;
  await bobine.ui.notify("info", say((code && CLOUD_ERRORS[code]) || reasonText(code)));
}

/** Envoie le clip au cloud, suit la tâche, puis propose le remplacement du média du clip. */
async function startCloud(t: Target, options: Options, consent: boolean): Promise<void> {
  if (busy) return bobine.ui.notify("info", say("busy"));
  // Le panneau demande l'accord avant le premier envoi ; sans lui, rien ne part.
  if (consent) consented = true;
  if (!consented) return publish();
  const { found, media } = t;
  const facts = factsOf(found.clip, media.info, t.sequence);
  const shutter = shutterOf(options, facts);
  if (shutter.seconds <= 0) return bobine.ui.notify("info", say("closed"));
  const title = `${say("label")} · ${shutter.angle}° · ${say("cloudTag")}`;
  signal = { cancelled: false };
  setBusy(true, {
    clip: found.clip.id,
    name: fileName(media.path) || found.clip.id,
    label: title,
    progress: null,
    started: Date.now(),
    cancelling: false,
    cloud: { phase: "upload", eta_s: null, at: Date.now() },
  });
  const run = runInCloud(cloud, cloudRequest(found.clip.id, shutter.seconds, options), (p) => {
    if (!current || current.cancelling) return;
    current = {
      ...current,
      progress: p.progress,
      cloud: { phase: p.phase, eta_s: p.eta_s, at: Date.now() },
    };
    publish(false);
  });
  cloudRun = run;
  try {
    const done = await run.done;
    cloudRun = null;
    setBusy(false);
    const { applied } = await bobine.project.propose({
      label: title,
      commands: [replaceClipMedia(found.clip.id, done.media, done.source_in)],
    });
    await bobine.ui.notify(
      applied ? "ok" : "info",
      applied ? say("cloudDone", { credits: formatCount(done.credits) }) : say("cancelled"),
    );
  } catch (error) {
    await explainCloud(error);
  } finally {
    cloudRun = null;
    if (busy) setBusy(false);
  }
}

/** Annonce la durée estimée, rend, puis propose le remplacement du média du clip. */
async function start(t: Target, options: Options): Promise<void> {
  if (busy) return bobine.ui.notify("info", say("busy"));
  const { found, media } = t;
  const facts = factsOf(found.clip, media.info, t.sequence);
  const shutter = shutterOf(options, facts);
  if (shutter.seconds <= 0) return bobine.ui.notify("info", say("closed"));
  const job: Job = {
    media: media.id,
    range: sourceRange(found.clip, media.info),
    fps: media.info.fps,
    frame: facts.frame,
    shutter: shutter.seconds,
    samples: samplesOf(options, facts),
    passes: passesPerFrame(options, facts),
    name: renderName(media.path, `flou ${shutter.angle}`),
  };
  const title = `${say("label")} · ${shutter.angle}°`;
  signal = { cancelled: false };
  setBusy(true, {
    clip: found.clip.id,
    name: fileName(media.path) || found.clip.id,
    label: title,
    progress: null,
    started: Date.now(),
    cancelling: false,
  });
  try {
    const measure = await estimate(host, job);
    const { frames } = outcome(options, facts);
    let text = say("start", {
      angle: shutter.angle,
      frames: formatCount(frames),
      time: formatDuration(frames * secondsPerFrame(job, measure.seconds_per_sample)),
      gpu: measure.adapter,
    });
    if (measure.software) text += say("software");
    await bobine.ui.notify("info", text);
    if (current) current = { ...current, progress: 0, started: Date.now() };
    const { media: rendered, first } = await render(host, job, measure.seconds_per_sample, signal);
    // Le rendu est fini : un autre peut partir pendant que la proposition attend une réponse.
    setBusy(false);
    const { applied } = await bobine.project.propose({
      label: title,
      commands: [replaceClipMedia(found.clip.id, rendered, newSourceIn(found.clip, first))],
    });
    await bobine.ui.notify(applied ? "ok" : "info", applied ? say("done") : say("cancelled"));
  } catch (error) {
    // Annulé : le programme natif a été arrêté (`stopped`) ou le rendu s'est arrêté à une étape.
    if (signal.cancelled) await bobine.ui.notify("info", say("renderCancelled"));
    else await explain(error, job);
  } finally {
    if (busy) setBusy(false);
  }
}

bobine.command("blur", async () => {
  const t = await target();
  if (!t) return;
  await start(t, initialOptions(settingsOf(await bobine.settings.get())));
});

bobine.on("message", (data) => {
  const message = asPanelMessage(data);
  if (message?.type === "hello") publish();
  if (message?.type === "cancel") void cancel();
  if (message?.type !== "run" && message?.type !== "cloud") return;
  void (async () => {
    const t = await target(message.clip);
    if (!t) return;
    if (message.type === "cloud") await startCloud(t, message.options, message.consent);
    else await start(t, message.options);
  })().catch((error: unknown) => console.error(error));
});
