import { describe, expect, it } from "vitest";
import {
  asPanelMessage,
  clampAngle,
  type Facts,
  factsOf,
  type Options,
  outcome,
  passesPerFrame,
  presetOf,
  remaining,
  SAMPLES_PER_HALF_FRAME,
  samplesOf,
  settingsOf,
  shutterOf,
} from "../src/options";
import { info, SECOND, sequence, videoClip } from "./fixtures";

/** Clip de 4 s d'un média à `fps`, à `speed`, dans une séquence à 30 im./s. */
function facts(fps = 30, speed = 1): Facts {
  const clip = videoClip("a", 0, 4 * SECOND);
  const fast = { ...clip, props: { ...clip.props, speed: { rate: speed } } } as typeof clip;
  const seq = sequence([{ kind: "video", clips: [fast] }]);
  return factsOf(fast, info({ fps: { num: fps, den: 1 } }), seq);
}

const cinema: Options = { angle: 180, quality: "fine" };

describe("obturateur", () => {
  it("à 180°, reste ouvert la moitié d'une image de la séquence", () => {
    const s = shutterOf(cinema, facts());
    expect(s.seconds).toBeCloseTo(1 / 60);
    expect(s.frames).toBeCloseTo(0.5);
    expect(s.capped).toBe(false);
  });

  it("s'allonge avec la vitesse du clip : un clip accéléré bouge plus à l'écran", () => {
    expect(shutterOf(cinema, facts(30, 2)).frames).toBeCloseTo(1);
    // Un média à 60 im./s dans une séquence à 30 : une image du média à 180°.
    expect(shutterOf(cinema, facts(60)).frames).toBeCloseTo(1);
  });

  it("est plafonné à 4 images du média, et dit à quel angle", () => {
    const s = shutterOf({ angle: 720, quality: "fine" }, facts(30, 4));
    expect(s.capped).toBe(true);
    expect(s.frames).toBeCloseTo(4);
    expect(s.angle).toBe(360);
  });
});

describe("sous-images", () => {
  it("suivent la longueur de l'obturateur, pour garder le même écart entre elles", () => {
    const fine = SAMPLES_PER_HALF_FRAME.fine;
    expect(samplesOf(cinema, facts())).toBe(fine);
    expect(samplesOf({ angle: 360, quality: "fine" }, facts())).toBe(2 * fine);
    expect(samplesOf({ angle: 90, quality: "fine" }, facts())).toBe(Math.ceil(fine / 2));
    expect(samplesOf({ angle: 180, quality: "fast" }, facts())).toBe(SAMPLES_PER_HALF_FRAME.fast);
  });

  it("restent entre 1 et 32", () => {
    expect(samplesOf({ angle: 15, quality: "fast" }, facts())).toBe(1);
    expect(samplesOf({ angle: 720, quality: "fine" }, facts(30, 4))).toBe(32);
  });

  it("comptent aussi le mouvement de chaque paire d'images dans le travail", () => {
    const f = facts();
    expect(passesPerFrame(cinema, f)).toBe(samplesOf(cinema, f) + 1);
    expect(outcome(cinema, f)).toEqual({ frames: 120, passes: 120 * passesPerFrame(cinema, f) });
  });
});

describe("réglages", () => {
  it("reconnaît les préréglages par leur angle", () => {
    expect(presetOf({ angle: 90, quality: "fast" })).toBe("light");
    expect(presetOf(cinema)).toBe("cinema");
    expect(presetOf({ angle: 360, quality: "fine" })).toBe("edit");
    expect(presetOf({ angle: 270, quality: "fine" })).toBeNull();
  });

  it("lit les choix de « Mes extensions », cinéma et qualité rapide par défaut", () => {
    expect(settingsOf({ preset: "léger", quality: "fine" })).toEqual({
      preset: "light",
      quality: "fine",
    });
    expect(settingsOf({})).toEqual({ preset: "cinema", quality: "fast" });
  });

  it("range l'angle au pas de 15°, entre 15 et 720", () => {
    expect(clampAngle(181)).toBe(180);
    expect(clampAngle(0)).toBe(15);
    expect(clampAngle(5000)).toBe(720);
    expect(clampAngle(Number.NaN)).toBe(180);
  });
});

describe("messages du panneau", () => {
  it("refuse un rendu aux réglages absurdes", () => {
    expect(asPanelMessage({ type: "run", clip: "c1", options: cinema })).toEqual({
      type: "run",
      clip: "c1",
      options: cinema,
    });
    for (const options of [
      { angle: 0, quality: "fine" },
      { angle: 180, quality: "max" },
      { angle: Number.POSITIVE_INFINITY, quality: "fast" },
      null,
    ]) {
      expect(asPanelMessage({ type: "run", clip: "c1", options })).toBeNull();
    }
  });

  it("estime le temps restant d'après la progression", () => {
    const job = {
      clip: "c1",
      name: "course.mp4",
      label: "Flou",
      progress: 0.25,
      started: 0,
      cancelling: false,
    };
    expect(remaining(job, 10_000)).toBeCloseTo(30);
    expect(remaining({ ...job, progress: null }, 10_000)).toBeNull();
  });
});
