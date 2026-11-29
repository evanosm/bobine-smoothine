// Panneau de Smoothine (onglet de la bibliothèque) : le clip vidéo SÉLECTIONNÉ (image sous la tête
// de lecture, nom, faits), trois préréglages, l'angle d'obturateur et la qualité, puis le nombre
// d'images et le temps mesuré sur le GPU. « Ajouter le flou » envoie le rendu à la logique
// (`bobine.post`), qui le mène même si le panneau se ferme ; la carte « En cours » le suit et
// l'annule, même sans clip sélectionné. Dessous, « Rendre dans le cloud » avec le prix et la durée
// annoncés par Bobine (`cloud.render.estimate`) : mis en avant seulement si le rendu local est
// long ou le GPU logiciel. L'accord pour le cloud se donne une fois, dans le compte.
import {
  activeSequence,
  applyTheme,
  bobine,
  type Project,
  type Selection,
} from "@bobine/plugin-sdk";
import {
  type CloudOffer,
  type CloudPhase,
  cloudChoice,
  cloudHost,
  cloudRequest,
  cloudUnsupported,
  cooldownLeft,
  LOCAL_AFTER_QUEUED_S,
  MIN_CREDITS,
  minCredits,
} from "./cloud";
import {
  formatClock,
  formatCount,
  formatDuration,
  formatNumber,
  LANG,
  say,
  type TextKey,
} from "./i18n";
import { type Found, fileName, type Media, mediaOf, mediaTimeAt, selectedVideo } from "./model";
import {
  asPanelMessage,
  clampAngle,
  type Facts,
  factsOf,
  initialOptions,
  type Job,
  type Options,
  outcome,
  PRESETS,
  type PresetId,
  passesPerFrame,
  presetOf,
  QUALITIES,
  type Quality,
  queuedFor,
  type Retry,
  remaining,
  settingsOf,
  shutterOf,
  stopCost,
} from "./options";
import type { Estimate } from "./render";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const panel = $<HTMLElement>("panel");
document.documentElement.lang = LANG;

// ── Textes fixes ─────────────────────────────────────────────────────────────────────────────
const LABELS: [string, TextKey][] = [
  ["angle-label", "fieldShutter"],
  ["quality-label", "fieldQuality"],
  ["job-title", "jobTitle"],
  ["job-cancel", "jobCancel"],
  ["run-title", "run"],
  ["local-title", "localTitle"],
  ["cloud-title", "cloudTitle"],
  ["job-local", "jobLocal"],
  ["confirm-no", "cancelConfirmNo"],
  ["retry-run", "retryRun"],
  ["retry-dismiss", "retryDismiss"],
  ["retry-text", "cloudNoCapacity"],
];
for (const [id, key] of LABELS) $(id).textContent = say(key);

const PRESET_TEXT: Record<PresetId, TextKey> = {
  light: "presetLight",
  cinema: "presetCinema",
  edit: "presetEdit",
};
const QUALITY_TEXT: Record<Quality, TextKey> = { fast: "qualityFast", fine: "qualityFine" };
const PHASE_TEXT: Record<CloudPhase, TextKey> = {
  upload: "phaseUpload",
  queued: "phaseQueued",
  render: "phaseRender",
  download: "phaseDownload",
  import: "phaseImport",
};

const angleEl = $<HTMLInputElement>("angle");
const runEl = $<HTMLButtonElement>("run");
const hintEl = $<HTMLElement>("hint");
const canvas = $<HTMLCanvasElement>("thumb");

/** Boutons à bascule d'un groupe (un seul enfoncé) ; `choose` reçoit la valeur cliquée. */
function segments<T extends string>(
  id: string,
  items: { value: T; label: string }[],
  choose: (value: T) => void,
): Map<T, HTMLButtonElement> {
  const buttons = new Map<T, HTMLButtonElement>();
  $(id).replaceChildren(
    ...items.map((item) => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = item.label;
      b.addEventListener("click", () => choose(item.value));
      buttons.set(item.value, b);
      return b;
    }),
  );
  return buttons;
}

function press<T>(buttons: Map<T, HTMLButtonElement>, value: T | null): void {
  for (const [v, b] of buttons) b.setAttribute("aria-pressed", String(v === value));
}

// ── État ─────────────────────────────────────────────────────────────────────────────────────
type Current = { found: Found; media: Media; facts: Facts };

let project: Project | null = null;
let selection: Selection = { clips: [], playhead: 0 };
let current: Current | null = null;
let options: Options = { angle: 180, quality: "fast" };
let busy = false;
let job: Job | null = null;

const presetButtons = segments(
  "presets",
  PRESETS.map((p) => ({ value: p.id, label: say(PRESET_TEXT[p.id]) })),
  (id) => change({ ...options, angle: PRESETS.find((p) => p.id === id)?.angle ?? 180 }),
);
const qualityButtons = segments(
  "quality",
  QUALITIES.map((q) => ({ value: q, label: say(QUALITY_TEXT[q]) })),
  (quality) => change({ ...options, quality }),
);

/** Le clip vidéo sélectionné ; sans sélection, le panneau le demande (pas de repli). */
function pick(): Current | { reason: TextKey } {
  const sequence = activeSequence(project);
  if (!project || !sequence) return { reason: "panelEmpty" };
  const found = selectedVideo(sequence, selection.clips);
  if (!found) return { reason: "panelEmpty" };
  const media = mediaOf(project, found.clip);
  if (!media) return { reason: "panelNotReady" };
  if (media.info.kind !== "video") return { reason: "notVideo" };
  return { found, media, facts: factsOf(found.clip, media.info, sequence) };
}

function update(): void {
  const found = pick();
  const note = $<HTMLElement>("note");
  if ("reason" in found) {
    current = null;
    panel.dataset.state = "empty";
    note.textContent = say(found.reason);
    canvas.classList.remove("shown");
    lastThumb = "";
  } else {
    const changed = current?.found.clip.id !== found.found.clip.id;
    current = found;
    panel.dataset.state = "clip";
    note.textContent = "";
    const name = fileName(found.media.path) || found.found.clip.id;
    const nameEl = $<HTMLElement>("name");
    nameEl.textContent = name;
    nameEl.title = name;
    $("meta").textContent = say("clipMeta", {
      size: `${found.media.info.width} × ${found.media.info.height}`,
      fps: formatNumber(found.facts.fps),
      duration: formatNumber(found.facts.clipSeconds, 1),
    });
    // Autre clip : on le montre depuis le haut (son image, puis ses réglages).
    if (changed) window.scrollTo(0, 0);
    scheduleThumb();
  }
  draw();
}

// ── Image du clip ────────────────────────────────────────────────────────────────────────────
let lastThumb = "";
let thumbTimer: ReturnType<typeof setTimeout> | undefined;

/** Image sous la tête de lecture (ou au milieu du clip), demandée après 200 ms de calme. */
function scheduleThumb(): void {
  clearTimeout(thumbTimer);
  thumbTimer = setTimeout(() => void loadThumb(), 200);
}

async function loadThumb(): Promise<void> {
  if (!current) return;
  const media = current.media.id;
  // Un dixième de seconde près : le cache de vignettes de Bobine travaille au même pas.
  const time = Math.round(mediaTimeAt(current.found.clip, selection.playhead) * 10) / 10;
  const key = `${media}@${time}`;
  if (key === lastThumb) return;
  lastThumb = key;
  try {
    const thumb = await bobine.media.thumbnail({ media, time, height: 256 });
    if (key !== lastThumb) return;
    const bytes = Uint8ClampedArray.from(atob(thumb.rgba_base64), (c) => c.charCodeAt(0));
    canvas.width = thumb.width;
    canvas.height = thumb.height;
    canvas.getContext("2d")?.putImageData(new ImageData(bytes, thumb.width, thumb.height), 0, 0);
    canvas.classList.add("shown");
  } catch {
    // Pas d'image (média absent, analyse en cours) : le cadre reste vide.
    canvas.classList.remove("shown");
  }
}

// ── Temps estimé : une mesure par taille d'image, gardée ─────────────────────────────────────
const measures = new Map<string, Estimate | "pending">();
let measureTimer: ReturnType<typeof setTimeout> | undefined;

const measureKey = (facts: Facts) => `${facts.frame.width}x${facts.frame.height}`;

/** Mesure le GPU quand le panneau en a besoin (jamais pendant un rendu : un appel à la fois). */
function scheduleMeasure(): void {
  clearTimeout(measureTimer);
  if (!current || busy) return;
  const facts = current.facts;
  const key = measureKey(facts);
  if (measures.has(key)) return;
  measureTimer = setTimeout(() => {
    measures.set(key, "pending");
    bobine.native
      .call<Estimate>(
        "estimate",
        { width: facts.frame.width, height: facts.frame.height },
        { timeout: 120 },
      )
      .then((estimate) => measures.set(key, estimate))
      .catch(() => measures.delete(key))
      .finally(draw);
  }, 600);
}

// ── Cloud : une estimation par clip et réglages, gardée jusqu'à la fin d'un rendu ───────────────
const cloud = cloudHost(bobine);
const offers = new Map<string, CloudOffer>();
/** `false` : Bobine trop ancienne ou permission refusée, le choix n'est plus montré. */
let cloudSupported = true;
/** Après une annulation dans le cloud, « Rendre dans le cloud » attend cet instant (ms). */
let cooldownUntil = 0;
let cooldownTimer: ReturnType<typeof setTimeout> | undefined;
let cloudTimer: ReturnType<typeof setTimeout> | undefined;

function cloudTarget(c: Current) {
  const request = cloudRequest(c.found.clip.id, options, c.facts);
  const key = `${request.clip}|${request.params.shutter_s.toFixed(6)}|${request.params.quality}`;
  return { request, key, closed: request.params.shutter_s <= 0 };
}

function scheduleCloudEstimate(): void {
  clearTimeout(cloudTimer);
  if (!current || !cloudSupported) return;
  const { request, key, closed } = cloudTarget(current);
  if (closed || offers.has(key)) return;
  cloudTimer = setTimeout(() => {
    offers.set(key, { state: "measuring" });
    cloud
      .estimate(request)
      .then((estimate) => offers.set(key, { state: "ready", estimate }))
      .catch((error: unknown) => {
        if (cloudUnsupported(error)) cloudSupported = false;
        offers.set(key, { state: "error" });
      })
      .finally(draw);
  }, 500);
}

const choicesEl = $<HTMLElement>("choices");
const localMetaEl = $<HTMLElement>("local-meta");
const cloudMetaEl = $<HTMLElement>("cloud-meta");
const cloudTextEl = $<HTMLElement>("cloud-text");
const cloudRunEl = $<HTMLButtonElement>("cloud-run");
/** Minimum débité annoncé par l'estimation montrée (envoyé avec la demande de rendu cloud). */
let shownMinCredits = MIN_CREDITS;

function drawCloud(c: Current, localSeconds: number | null, software: boolean): void {
  const { key } = cloudTarget(c);
  const offer: CloudOffer = cloudSupported
    ? (offers.get(key) ?? { state: "measuring" })
    : { state: "unsupported" };
  const wait = cooldownLeft(cooldownUntil, Date.now());
  const choice = cloudChoice(
    offer,
    { seconds: localSeconds, software },
    { duration: formatDuration, count: formatCount },
    wait,
  );
  shownMinCredits = offer.state === "ready" ? minCredits(offer.estimate) : MIN_CREDITS;
  cloudRunEl.hidden = !choice.shown;
  choicesEl.toggleAttribute("data-single", !choice.shown);
  // Phrase complète d'un refus sous les boutons ; la ligne de méta du bouton n'en dit que la raison courte.
  cloudTextEl.hidden = !choice.shown || !choice.note;
  cloudTextEl.textContent = say(choice.text, choice.values);
  localMetaEl.textContent =
    localSeconds === null
      ? say("localMetaFree")
      : say("localMeta", { time: formatDuration(localSeconds) });
  cloudMetaEl.textContent = say(choice.meta, choice.values);
  cloudRunEl.disabled = busy || !choice.enabled;
  // Mis en avant : le choix recommandé est plein, l'autre sur surface opaque.
  const prominent = choice.shown && choice.prominent;
  cloudRunEl.toggleAttribute("data-primary", prominent);
  runEl.toggleAttribute("data-primary", !prominent);
  // Décompte de l'attente après une annulation, une fois par seconde.
  clearTimeout(cooldownTimer);
  if (wait > 0) cooldownTimer = setTimeout(draw, 1000);
}

cloudRunEl.addEventListener("click", () => {
  if (!current || busy) return;
  bobine
    .post({
      type: "cloud",
      clip: current.found.clip.id,
      options,
      min_credits: shownMinCredits,
    })
    .catch(() => undefined);
});

// ── Dessin ───────────────────────────────────────────────────────────────────────────────────
function draw(): void {
  drawJob();
  const c = current;
  press(presetButtons, presetOf(options));
  press(qualityButtons, options.quality);
  if (document.activeElement !== angleEl) angleEl.value = String(options.angle);
  $("angle-value").textContent = `${options.angle}°`;
  if (!c) return;
  const facts = c.facts;
  const shutter = shutterOf(options, facts);
  const { frames } = outcome(options, facts);
  const count = formatCount(frames);
  const measure = measures.get(measureKey(facts));
  const measured = measure !== undefined && measure !== "pending" ? measure : null;
  const localSeconds = measured
    ? frames * passesPerFrame(options, facts) * measured.seconds_per_sample
    : null;
  $("summary").textContent = say("summary", { frames: count });
  drawCloud(c, localSeconds, measured?.software ?? false);
  // Seule remarque : l'obturateur plafonné (clip très accéléré), sinon rien.
  hintEl.textContent = busy
    ? say("running")
    : shutter.capped
      ? say("capped", { angle: shutter.angle })
      : "";
  runEl.disabled = busy;
  scheduleMeasure();
  scheduleCloudEstimate();
}

function change(next: Options): void {
  options = next;
  draw();
}

angleEl.addEventListener("input", () => {
  const value = angleEl.valueAsNumber;
  if (Number.isFinite(value)) change({ ...options, angle: clampAngle(value) });
});
$("form").addEventListener("submit", (e) => e.preventDefault());

runEl.addEventListener("click", () => {
  if (!current || busy) return;
  bobine.post({ type: "run", clip: current.found.clip.id, options }).catch(() => {
    // Bobine antérieure à 0.4.2 : pas de messages entre panneau et logique.
    hintEl.textContent = say("hintOldBobine");
  });
});

// ── Rendu en cours ───────────────────────────────────────────────────────────────────────────
const jobEl = $<HTMLElement>("job");
const jobBar = $<HTMLElement>("job-bar");
const jobCancel = $<HTMLButtonElement>("job-cancel");
const jobLocal = $<HTMLButtonElement>("job-local");
const confirmEl = $<HTMLElement>("confirm");
const confirmYes = $<HTMLButtonElement>("confirm-yes");
const retryEl = $<HTMLElement>("retry");
let jobTimer: ReturnType<typeof setInterval> | undefined;
/** Arrêt payant à confirmer dans la carte : annuler, ou passer sur la machine. */
let confirming: "cancel" | "local" | null = null;
/** Rendu cloud abandonné faute de machine libre, à refaire sur la machine. */
let retry: Retry | null = null;

/** Carte du rendu en cours, même sans clip sélectionné ; le temps restant suit chaque seconde. */
function drawJob(): void {
  jobEl.hidden = job === null;
  retryEl.hidden = retry === null || busy;
  clearInterval(jobTimer);
  if (!job) {
    confirming = null;
    return;
  }
  jobTimer = setInterval(drawJob, 1000);
  const name = $<HTMLElement>("job-name");
  name.textContent = `${job.name} · ${job.label}`;
  name.title = name.textContent;
  const known = job.progress !== null;
  jobBar.toggleAttribute("data-indeterminate", !known);
  const percent = Math.round((job.progress ?? 0) * 100);
  $("job-fill").style.transform = known ? `scaleX(${job.progress})` : "";
  if (known) jobBar.setAttribute("aria-valuenow", String(percent));
  else jobBar.removeAttribute("aria-valuenow");
  const now = Date.now();
  const left = remaining(job, now);
  const queued = queuedFor(job, now);
  const status = $("job-status");
  if (job.cancelling) status.textContent = say("jobCancelling");
  else if (queued !== null) status.textContent = say("jobQueued", { time: formatClock(queued) });
  else if (job.cloud) {
    const phase = say(PHASE_TEXT[job.cloud.phase]);
    status.textContent =
      left === null || left < 1
        ? say("jobCloud", { phase, percent })
        : say("jobCloudLeft", { phase, percent, time: formatDuration(left) });
  } else {
    status.textContent = !known
      ? say("jobPreparing")
      : left === null
        ? say("jobPercent", { percent })
        : say("jobLeft", { percent, time: formatDuration(left) });
  }
  // La machine de calcul a été trouvée entre-temps : passer sur la machine ne se propose plus.
  const canLeave = queued !== null && queued >= LOCAL_AFTER_QUEUED_S && !job.cancelling;
  if (confirming === "local" && !canLeave) confirming = null;
  const cost = stopCost(job);
  if (job.cancelling || cost === null) confirming = null;
  jobLocal.hidden = !canLeave || confirming !== null;
  confirmEl.hidden = confirming === null;
  if (confirming !== null && cost !== null) {
    const credits = formatCount(cost);
    $("confirm-text").textContent = say(
      confirming === "cancel" ? "cancelConfirm" : "localConfirm",
      { credits },
    );
    confirmYes.textContent = say(confirming === "cancel" ? "cancelConfirmYes" : "retryRun");
  }
  jobCancel.disabled = job.cancelling || confirming !== null;
}

/** Demande à la logique d'arrêter le rendu (`cancel`) ou de passer sur la machine (`local`). */
function stopJob(type: "cancel" | "local"): void {
  if (!job || job.cancelling) return;
  confirming = null;
  job = { ...job, cancelling: true };
  drawJob();
  void bobine.post({ type }).catch(() => undefined);
}

/** Envoi du clip en cours ou rendu local : l'arrêt est gratuit, sans confirmation. */
function askStop(type: "cancel" | "local"): void {
  if (!job || job.cancelling) return;
  if (stopCost(job) === null) {
    stopJob(type);
    return;
  }
  confirming = type;
  drawJob();
  confirmYes.focus();
}

jobCancel.addEventListener("click", () => askStop("cancel"));
jobLocal.addEventListener("click", () => askStop("local"));
confirmYes.addEventListener("click", () => {
  if (confirming) stopJob(confirming);
});
$("confirm-no").addEventListener("click", () => {
  confirming = null;
  drawJob();
  jobCancel.focus();
});
$("retry-run").addEventListener("click", () => {
  if (!retry || busy) return;
  void bobine.post({ type: "run", clip: retry.clip, options: retry.options }).catch(() => {
    hintEl.textContent = say("hintOldBobine");
  });
});
$("retry-dismiss").addEventListener("click", () => {
  retry = null;
  drawJob();
  void bobine.post({ type: "dismiss" }).catch(() => undefined);
});

// ── Événements de Bobine ─────────────────────────────────────────────────────────────────────
bobine.on("theme", (theme) => applyTheme(theme));
bobine.on("selection", (next) => {
  selection = next;
  update();
});
bobine.on("project", () => {
  void bobine.project.get().then((p) => {
    project = p;
    update();
  });
});
bobine.on("message", (data) => {
  const message = asPanelMessage(data);
  if (message?.type !== "status") return;
  // Un rendu vient de finir : les crédits restants ont changé, les estimations sont à refaire.
  if (busy && !message.busy) offers.clear();
  busy = message.busy;
  job = message.job;
  retry = message.retry;
  cooldownUntil = message.cooldown;
  draw();
});

async function init(): Promise<void> {
  applyTheme(await bobine.theme.get());
  options = initialOptions(settingsOf(await bobine.settings.get()));
  [project, selection] = await Promise.all([bobine.project.get(), bobine.selection.get()]);
  update();
  // La logique répond par son état (un rendu en cours ?).
  await bobine.post({ type: "hello" });
}

void init();
