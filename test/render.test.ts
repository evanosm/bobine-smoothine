// Le rendu de bout en bout contre un faux Bobine et un faux programme natif qui suivent le
// protocole : lots d'images d'un média à cadence fixe (`every_frame`), images déjà rendues sautées
// (`after`), dernières images d'un appel gardées pour le suivant (obturateur), encodage dans l'ordre.
import { BobineError, type FramesResult } from "@bobine/plugin-sdk";
import { describe, expect, it } from "vitest";
import {
  diskNeeded,
  framesPerCall,
  type Host,
  type Job,
  type Rendered,
  render,
} from "../src/render";

/** Faux hôte : un média de `count` images à `fps`, qui note tout ce que le plugin demande. */
function fakeHost(fps: number, count: number, options: { failAt?: number; size?: number[] } = {}) {
  const times = Array.from({ length: count }, (_, i) => i / fps);
  const sets = new Map<string, number[]>();
  const appended: { session: string; raw: string; times: number[] }[] = [];
  const outputs = new Map<string, number[]>();
  const calls: { method: string; params: Record<string, unknown>; timeout: number }[] = [];
  const log: string[] = [];
  let n = 0;
  const host: Host = {
    async frames(request): Promise<FramesResult> {
      log.push(`frames ${request.from.toFixed(3)} ${request.to.toFixed(3)}`);
      expect(request.every_frame).toBe(true);
      const set = times.filter((t) => t >= request.from - 1e-6 && t < request.to - 1e-6);
      n += 1;
      sets.set(`frames-${n}.json`, set);
      const [width, height] = options.size ?? [request.width, request.height];
      return {
        header: `frames-${n}.json`,
        raw: `frames-${n}.raw`,
        count: set.length,
        width: width ?? 0,
        height: height ?? 0,
      };
    },
    async call<T>(method: string, params: unknown, timeout: number): Promise<T> {
      const p = params as Record<string, unknown>;
      calls.push({ method, params: p, timeout });
      if (options.failAt !== undefined && calls.length === options.failAt) {
        throw new BobineError("gpu_failed", "boom");
      }
      // Comme `protocol.rs` : sorties à `origin + k / fps`, les CONTEXT (12) images d'avant
      // l'appel relues ; hors dernier appel, l'obturateur de la sortie doit tenir dans l'appel.
      const set = sets.get(String(p.frames)) ?? [];
      const first = Number(p.first);
      const end = Math.min(set.length, first + Number(p.count));
      const line = set.slice(Math.max(0, first - 12), end);
      const after = p.after as number | null;
      const origin = (p.origin as number | null) ?? (set[first] as number);
      const lastTime = line.at(-1) as number;
      const until =
        p.last === true ? (set[end - 1] as number) + 1e-4 : lastTime - Number(p.shutter) / 2 + 1e-4;
      const emitted: number[] = [];
      for (let k = 0; ; k++) {
        const t = origin + k / fps;
        if (t > until) break;
        if (after === null || t > after + 1e-4) emitted.push(t);
      }
      const raw = `smoothine-${calls.length}.raw`;
      outputs.set(raw, emitted);
      const result: Rendered = {
        raw,
        count: emitted.length,
        width: 8,
        height: 8,
        first_time: emitted[0] ?? null,
        last_time: emitted.at(-1) ?? null,
      };
      return result as T;
    },
    async encodeBegin(request) {
      log.push(
        `begin ${request.width}x${request.height} ${request.fps.num}/${request.fps.den} ${request.frames}`,
      );
      return { session: "s1" };
    },
    async encodeAppend(request) {
      appended.push({ ...request, times: outputs.get(request.raw) ?? [] });
      return { frames: appended.reduce((a, b) => a + b.times.length, 0) };
    },
    async encodeFinish() {
      log.push("finish");
      return { media: "m-rendu" };
    },
    async encodeCancel() {
      log.push("cancel");
    },
  };
  return { host, appended, calls, log };
}

function job(range: { from: number; to: number }, fps = 25, over: Partial<Job> = {}): Job {
  return {
    media: "m1",
    range,
    fps: { num: fps, den: 1 },
    frame: { width: 1920, height: 1080 },
    shutter: 0.5 / fps,
    samples: 8,
    passes: 9,
    name: "course flou 180",
    ...over,
  };
}

const all = (appended: { times: number[] }[]) => appended.flatMap((a) => a.times);

describe("rendu par lots", () => {
  it("floute chaque image de la plage une fois, dans l'ordre, sur plusieurs lots et appels", async () => {
    const { host, appended, calls, log } = fakeHost(25, 300);
    // Lots de 48 images en 1080p (384 Mo), 12 reprises du précédent.
    const result = await render(host, job({ from: 2, to: 10 }), 0.05);
    expect(result).toEqual({ media: "m-rendu", first: 2 });
    const times = all(appended);
    // 8 s à 25 im./s : 200 images, chacune une fois malgré les recouvrements.
    expect(times.length).toBe(200);
    for (const [i, t] of times.entries()) expect(t).toBeCloseTo(2 + i / 25, 6);
    expect(calls.length).toBeGreaterThan(2);
    expect(calls.every((c) => c.method === "blur")).toBe(true);
    // La session s'ouvre avec le premier lot (taille des images reçues).
    expect(log.slice(0, 2)).toEqual(["frames 2.000 3.440", "begin 1920x1080 25/1 200"]);
    expect(log.at(-1)).toBe("finish");
  });

  it("envoie l'obturateur, les sous-images et le dernier appel au programme natif", async () => {
    const { host, calls } = fakeHost(30, 90);
    await render(host, job({ from: 0, to: 3 }, 30, { shutter: 1 / 60, samples: 4 }), 0.05);
    const p = calls[0]?.params;
    expect(p).toMatchObject({ shutter: 1 / 60, samples: 4, fps: { num: 30, den: 1 } });
    expect(calls.filter((c) => c.params.last === true).length).toBe(1);
    expect(calls.at(-1)?.params.last).toBe(true);
  });

  it("ouvre le rendu aux côtés pairs quand les images reçues sont impaires", async () => {
    const { host, log } = fakeHost(25, 50, { size: [1279, 719] });
    await render(host, job({ from: 0, to: 2 }), 0.05);
    expect(log[1]).toBe("begin 1278x718 25/1 50");
  });

  it("annule l'encodage si le calcul échoue, sans rien importer", async () => {
    const { host, log } = fakeHost(25, 250, { failAt: 2 });
    await expect(render(host, job({ from: 0, to: 8 }), 0.05)).rejects.toThrow("boom");
    expect(log).not.toContain("finish");
    expect(log.at(-1)).toBe("cancel");
  });

  it("s'arrête à l'étape suivante quand l'utilisateur annule", async () => {
    const { host, log, calls } = fakeHost(25, 250);
    const signal = { cancelled: false };
    const original = host.call.bind(host);
    host.call = async <T>(method: string, params: unknown, timeout: number) => {
      signal.cancelled = true;
      return original<T>(method, params, timeout);
    };
    await expect(render(host, job({ from: 0, to: 8 }), 0.05, signal)).rejects.toMatchObject({
      code: "cancelled",
    });
    expect(calls.length).toBe(1);
    expect(log.at(-1)).toBe("cancel");
  });
});

describe("taille des appels et place disque", () => {
  it("vise ~45 s de calcul et 256 Mo écrits par appel", () => {
    const j = job({ from: 0, to: 10 });
    // 1080p : 8 Mo par image, le volume borne à 32 images.
    expect(framesPerCall(j, 1e-6)).toBe(Math.floor((256 * 1024 * 1024) / (1920 * 1080 * 4)));
    // 360p : le temps borne (9 calculs de 0,05 s par image → 100 images en 45 s).
    const small = job({ from: 0, to: 10 }, 25, { frame: { width: 640, height: 360 } });
    expect(framesPerCall(small, 0.05)).toBe(Math.floor(45 / (9 * 0.05)));
    // GPU très lent : une image par appel au moins.
    expect(framesPerCall(j, 100)).toBe(1);
  });

  it("demande la place du ProRes de toutes les images, plus 2 Go", () => {
    const need = diskNeeded(job({ from: 0, to: 10 }));
    expect(need).toBeCloseTo((1920 * 1080 * 250 * 3) / 8 + 2e9);
  });
});
