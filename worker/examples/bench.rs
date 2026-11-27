//! Mesure de qualité et de vitesse sur un plan de test (`scripts/bench.sh` le prépare).
//!
//! Entrée : `hi.raw`, images RGBA filmées 64 fois plus vite que la vidéo à flouter (1 920 im./s pour
//! 30), sans flou, au plus un pixel de mouvement de l'une à l'autre. La vidéo à flouter garde une
//! image sur 64 ; la RÉFÉRENCE est la vraie pose
//! longue : moyenne, en lumière linéaire, des images rapides pendant l'ouverture de l'obturateur.
//! Chaque méthode floute la vidéo à 30 im./s par le protocole (comme dans Bobine) et son écart à
//! la référence est mesuré (PSNR, en dB : plus haut = plus proche), sur toute l'image et sur les
//! seules zones qui bougent. Une planche de contrôle (`<plan>-<angle>.rgba`) met côte à côte le
//! même détail de l'image 6 : source, référence, puis chaque méthode.
//!
//! cargo run --release --example bench -- <dossier> <plan> <largeur> <hauteur> <x> <y>
//! (`x`, `y` : coin du détail de la planche ; modèles dans ../models ou `SMOOTHINE_MODELS_DIR`)

use serde_json::{Value, json};
use smoothine_worker::protocol::{State, handle_line};
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::Instant;

/// Images rapides par image de la vidéo.
const K: usize = 64;
/// Images de la vidéo à flouter ; la première est à `OFFSET` images rapides du début.
const FRAMES: usize = 12;
const OFFSET: usize = 32;
const FPS: f64 = 30.0;
/// Détail de la planche (pixels) et image montrée.
const CROP_W: usize = 256;
const CROP_H: usize = 144;
const SHOWN: usize = 6;

struct Method {
    label: &'static str,
    samples: u32,
    smear: bool,
    linear: bool,
    hybrid: bool,
    /// Seuils du mélange (`mix_lo`, `mix_hi`) ; `None` : ceux par défaut.
    mix: Option<(f32, f32)>,
}

const fn method(label: &'static str, samples: u32, hybrid: bool) -> Method {
    Method {
        label,
        samples,
        smear: true,
        linear: true,
        hybrid,
        mix: None,
    }
}

const METHODS: [Method; 9] = [
    // Seuils hors d'atteinte : le flou vectoriel partout.
    Method {
        mix: Some((2.0, 3.0)),
        ..method("Flou vectoriel seul", 1, true)
    },
    Method {
        smear: false,
        ..method("4 sous-images sans étalement", 4, false)
    },
    method("4 sous-images étalées", 4, false),
    method("8 sous-images étalées", 8, false),
    Method {
        linear: false,
        ..method("8 sous-images, somme en sRGB", 8, false)
    },
    method("Mélange, 2 sous-images", 2, true),
    method("Mélange, 4 sous-images", 4, true),
    method("Mélange, 8 sous-images", 8, true),
    Method {
        mix: Some((0.015, 0.06)),
        ..method("Mélange, 8 sous-images, seuils bas", 8, true)
    },
];

fn to_linear(c: u8) -> f32 {
    let c = f32::from(c) / 255.0;
    if c <= 0.04045 {
        c / 12.92
    } else {
        ((c + 0.055) / 1.055).powf(2.4)
    }
}

fn to_srgb(v: f32) -> u8 {
    let v = v.clamp(0.0, 1.0);
    let c = if v <= 0.003_130_8 {
        v * 12.92
    } else {
        1.055 * v.powf(1.0 / 2.4) - 0.055
    };
    (c * 255.0).round() as u8
}

/// Images rapides lues à la demande dans `hi.raw`.
struct Hi {
    file: File,
    size: usize,
}

impl Hi {
    fn frame(&mut self, n: usize) -> Vec<u8> {
        let mut data = vec![0u8; self.size];
        self.file
            .seek(SeekFrom::Start((n * self.size) as u64))
            .expect("position");
        self.file.read_exact(&mut data).expect("lecture de hi.raw");
        data
    }
}

/// Référence de l'image `i` pour un obturateur de `angle` degrés : moyenne en lumière linéaire des
/// images rapides de la fenêtre, demi-poids aux deux bouts (intégrale d'un créneau).
fn reference(hi: &mut Hi, i: usize, angle: usize) -> Vec<u8> {
    let half = K * angle / 360 / 2;
    let center = OFFSET + K * i;
    let mut sum = vec![0f32; hi.size];
    let mut total = 0.0;
    for n in center - half..=center + half {
        let weight = if n == center - half || n == center + half {
            0.5
        } else {
            1.0
        };
        let frame = hi.frame(n);
        for (s, c) in sum.iter_mut().zip(&frame) {
            *s += weight * to_linear(*c);
        }
        total += weight;
    }
    sum.iter()
        .enumerate()
        .map(|(j, s)| if j % 4 == 3 { 255 } else { to_srgb(s / total) })
        .collect()
}

/// PSNR (dB) entre deux images RGBA sur les pixels de `mask` (tous si `None`).
fn psnr(a: &[u8], b: &[u8], mask: Option<&[bool]>) -> f64 {
    let mut sum = 0.0f64;
    let mut n = 0usize;
    for (px, (pa, pb)) in a.chunks(4).zip(b.chunks(4)).enumerate() {
        if mask.is_some_and(|m| !m[px]) {
            continue;
        }
        for c in 0..3 {
            let d = f64::from(pa[c]) - f64::from(pb[c]);
            sum += d * d;
        }
        n += 3;
    }
    if n == 0 {
        return f64::NAN;
    }
    let mse = sum / n as f64;
    if mse == 0.0 {
        return 99.0;
    }
    10.0 * (255.0f64 * 255.0 / mse).log10()
}

/// Pixels qui bougent : la référence s'écarte de l'image nette de plus de 4 niveaux.
fn moving(reference: &[u8], sharp: &[u8]) -> Vec<bool> {
    reference
        .chunks(4)
        .zip(sharp.chunks(4))
        .map(|(r, s)| (0..3).any(|c| r[c].abs_diff(s[c]) > 4))
        .collect()
}

fn crop(img: &[u8], w: usize, x: usize, y: usize) -> Vec<Vec<u8>> {
    (y..y + CROP_H)
        .map(|row| img[(row * w + x) * 4..(row * w + x + CROP_W) * 4].to_vec())
        .collect()
}

fn send(state: &mut State, request: Value) -> Value {
    let mut lines = Vec::new();
    handle_line(state, &request.to_string(), &mut |v| lines.push(v));
    lines.pop().expect("une réponse")
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.len() != 7 {
        eprintln!("usage : bench <dossier> <plan> <largeur> <hauteur> <x> <y>");
        std::process::exit(2);
    }
    let dir = PathBuf::from(&args[1]);
    let scene = &args[2];
    let num = |i: usize| args[i].parse::<usize>().expect("nombre");
    let (w, h, cx, cy) = (num(3), num(4), num(5), num(6));
    let mut hi = Hi {
        file: File::open(dir.join(format!("{scene}.raw"))).expect("hi.raw"),
        size: w * h * 4,
    };

    // La vidéo à flouter : une image rapide sur 16, à 30 im./s.
    let sharp: Vec<Vec<u8>> = (0..FRAMES).map(|i| hi.frame(OFFSET + K * i)).collect();
    let work = dir.join(format!("{scene}-work"));
    std::fs::create_dir_all(&work).expect("dossier de travail");
    std::fs::write(work.join("frames-1.raw"), sharp.concat()).expect("images");
    let header = json!({
        "raw": "frames-1.raw", "count": FRAMES, "width": w, "height": h, "format": "rgba",
        "timestamps": (0..FRAMES).map(|i| i as f64 / FPS).collect::<Vec<_>>(),
    });
    std::fs::write(work.join("frames-1.json"), header.to_string()).expect("en-tête");
    let models = std::env::var_os("SMOOTHINE_MODELS_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| Path::new(env!("CARGO_MANIFEST_DIR")).join("../models"));
    let mut state = State::new(work.clone(), models);
    // Premier appel : GPU et modèle chargés hors mesure.
    send(
        &mut state,
        json!({ "id": 0, "method": "estimate", "params": { "width": w, "height": h } }),
    );

    // Images mesurées : sans les bords, où la fenêtre est raccourcie.
    let measured = 1..FRAMES - 1;
    for angle in [180, 360] {
        let refs: Vec<Vec<u8>> = (0..FRAMES).map(|i| reference(&mut hi, i, angle)).collect();
        let masks: Vec<Vec<bool>> = refs.iter().zip(&sharp).map(|(r, s)| moving(r, s)).collect();
        let moving_share =
            masks[SHOWN].iter().filter(|m| **m).count() as f64 / masks[SHOWN].len() as f64;
        println!(
            "\n### {scene}, {angle}° ({:.0} % de l'image bouge)\n",
            moving_share * 100.0
        );
        println!("| Méthode | PSNR image (dB) | PSNR zones qui bougent (dB) | s par image |");
        println!("| --- | --- | --- | --- |");
        let score = |images: &[Vec<u8>]| -> (f64, f64) {
            let n = measured.len() as f64;
            let all: f64 = measured
                .clone()
                .map(|i| psnr(&images[i], &refs[i], None))
                .sum();
            let mov: f64 = measured
                .clone()
                .map(|i| psnr(&images[i], &refs[i], Some(&masks[i])))
                .sum();
            (all / n, mov / n)
        };
        let (all, mov) = score(&sharp);
        println!("| Aucun flou (image nette) | {all:.2} | {mov:.2} | 0 |");
        let mut strip = vec![
            crop(&sharp[SHOWN], w, cx, cy),
            crop(&refs[SHOWN], w, cx, cy),
        ];
        for method in &METHODS {
            let start = Instant::now();
            let mut params = json!({
                "frames": "frames-1.json", "count": FRAMES, "fps": { "num": 30, "den": 1 },
                "shutter": angle as f64 / 360.0 / FPS, "samples": method.samples,
                "smear": method.smear, "linear": method.linear, "hybrid": method.hybrid,
                "last": true, "dedupe": false, "cuts": false,
            });
            if let Some((lo, hi)) = method.mix {
                params["mix_lo"] = json!(lo);
                params["mix_hi"] = json!(hi);
            }
            let reply = send(
                &mut state,
                json!({ "id": 1, "method": "blur", "params": params }),
            );
            let seconds = start.elapsed().as_secs_f64() / FRAMES as f64;
            let raw = reply["result"]["raw"]
                .as_str()
                .unwrap_or_else(|| panic!("{reply}"));
            let data = std::fs::read(work.join(raw)).expect("sortie");
            std::fs::remove_file(work.join(raw)).ok();
            let images: Vec<Vec<u8>> = data.chunks(w * h * 4).map(<[u8]>::to_vec).collect();
            assert_eq!(images.len(), FRAMES, "{reply}");
            let (all, mov) = score(&images);
            println!("| {} | {all:.2} | {mov:.2} | {seconds:.2} |", method.label);
            strip.push(crop(&images[SHOWN], w, cx, cy));
        }
        // Planche : les détails côte à côte, séparés de 4 px de blanc.
        let gap = [255u8, 255, 255, 255].repeat(4);
        let mut out = Vec::new();
        for row in 0..CROP_H {
            for (k, part) in strip.iter().enumerate() {
                if k > 0 {
                    out.extend_from_slice(&gap);
                }
                out.extend_from_slice(&part[row]);
            }
        }
        let strip_w = strip.len() * CROP_W + (strip.len() - 1) * 4;
        let name = format!("{scene}-{angle}.rgba");
        std::fs::write(dir.join(&name), out).expect("planche");
        eprintln!("planche {name} : {strip_w} × {CROP_H}");
    }
}
