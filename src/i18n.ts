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
  summary: { fr: "{frames} images · {time}", en: "{frames} frames · {time}" },
  summaryMeasuring: { fr: "{frames} images · mesure…", en: "{frames} frames · measuring…" },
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

/** Langue des textes (attribut `lang` du panneau). */
export const LANG = french ? "fr" : "en";
