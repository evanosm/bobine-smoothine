// Textes du plugin en français et en anglais, choisis d'après la langue du système (la logique
// tourne dans une iframe isolée : `navigator.language` est tout ce qu'elle voit).
const french =
  typeof navigator !== "undefined" && navigator.language.toLowerCase().startsWith("fr");

const TEXTS = {
  noVideo: {
    fr: "Choisis d'abord un clip vidéo, ou place la tête de lecture sur un clip vidéo.",
    en: "Select a video clip first, or put the playhead over a video clip.",
  },
  notReady: {
    fr: "Ce média est encore en cours d'analyse : réessaie dans un instant.",
    en: "This media is still being analysed: try again in a moment.",
  },
  notVideo: {
    fr: "Ce clip montre une image fixe : rien ne bouge, rien à flouter.",
    en: "This clip shows a still image: nothing moves, nothing to blur.",
  },
  closed: {
    fr: "Obturateur fermé : aucun flou à ajouter.",
    en: "Shutter closed: no blur to add.",
  },
  start: {
    fr: "Flou de bougé à {angle}° : {frames} images, environ {time} sur {gpu}.",
    en: "Motion blur at {angle}°: {frames} frames, about {time} on {gpu}.",
  },
  software: {
    fr: " Aucun GPU utilisable : calcul logiciel, très lent.",
    en: " No usable GPU: software rendering, very slow.",
  },
  label: { fr: "Flou de bougé", en: "Motion blur" },
  done: {
    fr: "Flou de bougé ajouté. Le média d'origine reste dans le projet.",
    en: "Motion blur added. The original media stays in the project.",
  },
  cancelled: {
    fr: "Rien n'a changé dans le montage ; le média rendu reste dans la liste des médias.",
    en: "Nothing changed in the edit; the rendered media stays in the media list.",
  },
  renderCancelled: {
    fr: "Rendu annulé : rien n'a changé.",
    en: "Render cancelled: nothing changed.",
  },
  busy: {
    fr: "Un rendu est déjà en cours.",
    en: "A render is already running.",
  },
  noGpu: {
    fr: "Aucun GPU utilisable sur cette machine.",
    en: "No usable GPU on this computer.",
  },
  tooSlow: {
    fr: "Le calcul a pris trop de temps et a été arrêté. Essaie la qualité Rapide.",
    en: "The computation took too long and was stopped. Try the Fast quality.",
  },
  decodeFailed: {
    fr: "Bobine n'a pas pu lire les images de ce média.",
    en: "Bobine could not read this media's frames.",
  },
  diskFull: {
    fr: "Pas assez de place sur le disque : il faut environ {size} Go libres.",
    en: "Not enough disk space: about {size} GB must be free.",
  },
  failed: {
    fr: "Le flou de bougé a échoué ({code}).",
    en: "The motion blur failed ({code}).",
  },
  // Panneau.
  panelEmpty: { fr: "Sélectionner un clip", en: "Select a clip" },
  panelNotReady: { fr: "Analyse du média…", en: "Analysing the media…" },
  clipMeta: { fr: "{size} · {fps} im./s · {duration} s", en: "{size} · {fps} fps · {duration} s" },
  presetLight: { fr: "Léger", en: "Light" },
  presetCinema: { fr: "Cinéma", en: "Cinema" },
  presetEdit: { fr: "Edit", en: "Edit" },
  fieldShutter: { fr: "Obturateur", en: "Shutter" },
  fieldQuality: { fr: "Qualité", en: "Quality" },
  qualityFast: { fr: "Rapide", en: "Fast" },
  qualityFine: { fr: "Fine", en: "Fine" },
  summary: { fr: "{frames} images", en: "{frames} frames" },
  capped: { fr: "Limité à {angle}°", en: "Capped at {angle}°" },
  run: { fr: "Ajouter le flou", en: "Add blur" },
  running: { fr: "Un rendu est en cours.", en: "A render is running." },
  hintOldBobine: {
    fr: "Mets Bobine à jour pour lancer un rendu depuis ce panneau.",
    en: "Update Bobine to render from this panel.",
  },
  jobTitle: { fr: "En cours", en: "In progress" },
  jobCancel: { fr: "Annuler", en: "Cancel" },
  jobCancelling: { fr: "Annulation…", en: "Cancelling…" },
  jobPreparing: { fr: "Préparation du GPU…", en: "Preparing the GPU…" },
  jobPercent: { fr: "{percent} %", en: "{percent}%" },
  jobLeft: { fr: "{percent} % · encore {time} environ", en: "{percent}% · about {time} left" },
  // Rendu dans le cloud.
  // Les deux boutons de choix du pied : titre, puis une ligne de méta (temps et prix).
  localTitle: { fr: "Sur ma machine", en: "On my computer" },
  cloudTitle: { fr: "Dans le cloud", en: "In the cloud" },
  localMeta: { fr: "≈ {time} · gratuit", en: "≈ {time} · free" },
  localMetaFree: { fr: "Gratuit", en: "Free" },
  cloudMeta: { fr: "≈ {time} · {credits} crédits", en: "≈ {time} · {credits} credits" },
  cloudMetaMeasuring: { fr: "Calcul du prix…", en: "Pricing…" },
  cloudMetaWait: { fr: "Disponible dans {seconds} s", en: "Available in {seconds} s" },
  cloudMetaRefused: { fr: "Indisponible", en: "Unavailable" },
  cloudSignedOut: {
    fr: "Connecte-toi dans Bobine pour rendre dans le cloud.",
    en: "Sign in to Bobine to render in the cloud.",
  },
  cloudNoCredits: {
    fr: "Dans le cloud : {credits} crédits, il t'en reste {left}.",
    en: "In the cloud: {credits} credits, you have {left} left.",
  },
  cloudTooLong: {
    fr: "Clip trop long pour le cloud : 10 min au plus.",
    en: "Clip too long for the cloud: 10 min at most.",
  },
  cloudTooLarge: {
    fr: "Image trop grande pour le cloud : 4096 px de large au plus.",
    en: "Frame too large for the cloud: 4096 px wide at most.",
  },
  cloudOffline: {
    fr: "Hors ligne : le cloud attend une connexion.",
    en: "Offline: the cloud needs a connection.",
  },
  cloudPlan: {
    fr: "Le rendu dans le cloud demande une offre payante (Starter ou plus).",
    en: "Cloud rendering needs a paid plan (Starter or higher).",
  },
  cloudBusy: {
    fr: "Le cloud rend déjà un clip pour ton compte : attends qu'il finisse.",
    en: "The cloud is already rendering a clip for your account: wait for it to finish.",
  },
  cloudUnavailable: {
    fr: "Le rendu dans le cloud est indisponible pour l'instant.",
    en: "Cloud rendering is unavailable right now.",
  },
  cloudTag: { fr: "cloud", en: "cloud" },
  cloudConsent: {
    fr: "Accepte les conditions dans ton compte pour rendre dans le cloud.",
    en: "Accept the terms in your account to render in the cloud.",
  },
  cloudNoCapacity: {
    fr: "Aucune machine de calcul libre pour l'instant, rien n'a été débité.",
    en: "No render machine is free right now, nothing was charged.",
  },
  jobQueued: {
    fr: "En attente d'une machine de calcul… {time}",
    en: "Waiting for a render machine… {time}",
  },
  jobLocal: { fr: "Rendre sur ma machine à la place", en: "Render on my computer instead" },
  retryRun: { fr: "Rendre sur ma machine", en: "Render on my computer" },
  retryDismiss: { fr: "Fermer", en: "Close" },
  cancelConfirm: {
    fr: "Annuler maintenant débite {credits} crédits : une machine de calcul a déjà été demandée.",
    en: "Cancelling now charges {credits} credits: a render machine has already been requested.",
  },
  cancelConfirmYes: { fr: "Annuler le rendu", en: "Cancel the render" },
  cancelConfirmNo: { fr: "Continuer", en: "Keep going" },
  localConfirm: {
    fr: "Passer sur ta machine débite {credits} crédits : une machine de calcul a déjà été demandée.",
    en: "Switching to your computer charges {credits} credits: a render machine has already been requested.",
  },
  cloudCooldown: {
    fr: "Rendre dans le cloud à nouveau dans {seconds} s.",
    en: "Render in the cloud again in {seconds} s.",
  },
  cloudTooManyJobs: {
    fr: "Trop de rendus cette heure-ci, réessaie dans {time}.",
    en: "Too many renders this hour, try again in {time}.",
  },
  cloudTooManyCancels: {
    fr: "Trop d'annulations cette heure-ci, réessaie dans {time}.",
    en: "Too many cancellations this hour, try again in {time}.",
  },
  aMoment: { fr: "un moment", en: "a while" },
  cloudDailyBudget: {
    fr: "Le rendu cloud est en pause jusqu'à demain. Tu peux rendre sur ta machine.",
    en: "Cloud rendering is paused until tomorrow. You can render on your computer.",
  },
  cloudCancelledFree: {
    fr: "Rendu dans le cloud annulé pendant l'envoi, rien n'a été débité.",
    en: "Cloud render cancelled during the upload, nothing was charged.",
  },
  phaseUpload: { fr: "Envoi du clip", en: "Uploading the clip" },
  phaseQueued: { fr: "En file d'attente", en: "Queued" },
  phaseRender: { fr: "Calcul dans le cloud", en: "Rendering in the cloud" },
  phaseDownload: { fr: "Téléchargement", en: "Downloading" },
  phaseImport: { fr: "Import", en: "Importing" },
  jobCloud: { fr: "{phase} · {percent} %", en: "{phase} · {percent}%" },
  jobCloudLeft: {
    fr: "{phase} · {percent} % · encore {time} environ",
    en: "{phase} · {percent}% · about {time} left",
  },
  cloudDone: {
    fr: "Flou de bougé ajouté ({credits} crédits). Le média d'origine reste dans le projet.",
    en: "Motion blur added ({credits} credits). The original media stays in the project.",
  },
  cloudCancelled: {
    fr: "Rendu dans le cloud annulé : {credits} crédits débités au moins, une machine de calcul avait été demandée.",
    en: "Cloud render cancelled: at least {credits} credits charged, a render machine had been requested.",
  },
  cloudFailedRefunded: {
    fr: "Le rendu dans le cloud a échoué ({message}). Tes crédits sont rendus.",
    en: "The cloud render failed ({message}). Your credits are refunded.",
  },
  cloudNotApplied: {
    fr: "Le rendu est prêt dans tes médias ({name}), mais le clip n'a pas pu être remplacé ({message}). Glisse-le à sa place.",
    en: "The render is ready in your media ({name}), but the clip could not be replaced ({message}). Drag it into place.",
  },
  cloudFailedKept: {
    fr: "Le rendu dans le cloud a échoué ({message}). Les crédits débités ne sont pas rendus.",
    en: "The cloud render failed ({message}). The credits charged are not refunded.",
  },
} as const;

export type TextKey = keyof typeof TEXTS;

/** Texte dans la langue du système, `{nom}` remplacés par `values`. */
export function say(key: TextKey, values: Record<string, string | number> = {}): string {
  const text: string = TEXTS[key][french ? "fr" : "en"];
  return text.replace(/\{(\w+)\}/g, (_, name: string) => String(values[name] ?? ""));
}

/** Nombre lisible (virgule décimale en français, décimales inutiles retirées). */
export function formatNumber(value: number, digits = 2): string {
  const text = String(Number(value.toFixed(digits)));
  return french ? text.replace(".", ",") : text;
}

/** Durée lisible : « 40 s », « 12 min », « 1 h 20 min ». */
export function formatDuration(seconds: number): string {
  if (seconds < 60) return `${Math.max(1, Math.round(seconds))} s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

/** Nombre entier lisible, séparateur de milliers de la langue (« 3 600 », « 3,600 »). */
export function formatCount(value: number): string {
  return new Intl.NumberFormat(french ? "fr-FR" : "en-US").format(Math.round(value));
}

/** Temps écoulé en minutes et secondes : « 00:07 », « 02:05 ». */
export function formatClock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(Math.floor(s / 60))}:${pad(s % 60)}`;
}

/** Langue des textes (attribut `lang` du panneau). */
export const LANG = french ? "fr" : "en";
