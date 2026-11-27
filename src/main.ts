// Logique de Smoothine : tourne dans l'iframe isolée du plugin. Bobine décode les images
// (`media.frames`), le programme natif calcule le flou sur le GPU (`native.call`), Bobine encode et
// importe le résultat (`media.encode.*`), puis le plugin propose de remplacer le média du clip
// (`ReplaceClipMedia`) ; l'utilisateur applique ou annule, l'original reste dans le projet.
// Le rendu part de la commande (réglages de « Mes extensions ») ou du panneau (message `run` pour
// le clip qu'il montre) : c'est toujours la logique qui rend, le panneau peut se fermer.
import { activeSequence, BobineError, bobine, flicks, type Sequence } from "@bobine/plugin-sdk";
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
  void bobine.post({ type: "status", busy, job: current }).catch(() => undefined);
}

function setBusy(value: boolean, job: PanelJob | null = null): void {
  busy = value;
  current = job;
  publish();
}

bobine.on("progress", ({ value }) => {
  if (!current || value === null) return;
  current = { ...current, progress: value };
  publish(false);
});

/** Bouton Annuler d'un panneau : le rendu s'arrête à l'étape suivante, le calcul natif tout de suite. */
async function cancel(): Promise<void> {
  if (!busy || !current || signal.cancelled) return;
  signal.cancelled = true;
  current = { ...current, cancelling: true };
  publish();
  await bobine.native.stop().catch(() => undefined);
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
  if (message?.type !== "run") return;
  void (async () => {
    const t = await target(message.clip);
    if (!t) return;
    await start(t, message.options);
  })().catch((error: unknown) => console.error(error));
});
