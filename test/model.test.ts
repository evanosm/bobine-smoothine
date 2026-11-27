import { describe, expect, it } from "vitest";
import {
  chosenVideo,
  frameSize,
  lots,
  mediaOf,
  newSourceIn,
  OVERLAP,
  renderName,
  sourceRange,
} from "../src/model";
import { info, project, SECOND, sequence, videoClip } from "./fixtures";

describe("clip choisi", () => {
  it("prend le clip vidéo sélectionné, sinon celui sous la tête de lecture", () => {
    const a = videoClip("a", 0, 2 * SECOND);
    const b = videoClip("b", 2 * SECOND);
    const seq = sequence([
      { kind: "video", clips: [a, b] },
      { kind: "audio", clips: [videoClip("son")] },
    ]);
    expect(chosenVideo(seq, ["b"], 0)?.clip.id).toBe("b");
    expect(chosenVideo(seq, ["son"], SECOND)?.clip.id).toBe("a");
    expect(chosenVideo(seq, [], 3 * SECOND)?.clip.id).toBe("b");
    expect(chosenVideo(seq, [], 9 * SECOND)).toBeNull();
  });

  it("attend l'analyse du média", () => {
    const clip = videoClip("a");
    const seq = sequence([{ kind: "video", clips: [clip] }]);
    expect(mediaOf(project(seq, [{ id: "m-a", info: null }]), clip)).toBeNull();
    expect(mediaOf(project(seq, [{ id: "m-a", info: info() }]), clip)?.path).toBe("/rushs/m-a.mov");
  });
});

describe("plage et lots", () => {
  it("réduit les images demandées à 1920 de côté, comme Bobine", () => {
    expect(frameSize({ width: 3840, height: 2160 })).toEqual({ width: 1920, height: 1080 });
    expect(frameSize({ width: 1080, height: 1920 })).toEqual({ width: 1080, height: 1920 });
  });

  it("lit la plage du clip élargie d'une image de chaque côté, vitesse comprise", () => {
    const clip = videoClip("a", 0, 2 * SECOND, 3 * SECOND);
    expect(sourceRange(clip, info())).toEqual({ from: 3 - 1 / 25, to: 5 + 1 / 25 });
    const fast = { ...clip, props: { ...clip.props, speed: { rate: 2 } } } as typeof clip;
    expect(sourceRange(fast, info()).to).toBeCloseTo(7 + 1 / 25);
  });

  it("découpe en lots qui reprennent les dernières images du précédent", () => {
    const plan = lots({ from: 0, to: 30 }, 25, { width: 1920, height: 1080 });
    expect(plan.length).toBeGreaterThan(1);
    for (let i = 1; i < plan.length; i++) {
      const previous = plan[i - 1];
      expect(previous?.to).toBeCloseTo((plan[i]?.from ?? 0) + OVERLAP / 25, 6);
    }
    expect(plan.at(-1)?.to).toBe(30);
  });

  it("recale le point d'entrée du clip sur la première image rendue", () => {
    const clip = videoClip("a", 0, SECOND, 3 * SECOND);
    expect(newSourceIn(clip, 2.96)).toBe(Math.round(0.04 * SECOND));
    expect(newSourceIn(clip, 3.5)).toBe(0);
  });

  it("nomme le rendu d'après le fichier d'origine", () => {
    expect(renderName("/rushs/course.mp4", "flou 180")).toBe("course flou 180");
    expect(renderName("C:\\rushs\\course", "flou 360")).toBe("course flou 360");
  });
});
