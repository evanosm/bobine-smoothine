//! Le protocole 1 de bout en bout, comme Bobine l'utilise : lots d'images écrits dans un dossier
//! de travail (`media.frames`, format `rgba`), requêtes JSON, images rendues lues dans le
//! fichier `raw` de la réponse. Les calculs demandent un GPU (sautés sans GPU, sauf si
//! `SMOOTHINE_REQUIRE_GPU=1`) et le modèle (`models/`, voir `scripts/fetch-models.sh`).

use serde_json::{Value, json};
use smoothine_worker::gpu::Gpu;
use smoothine_worker::protocol::{State, handle_line};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

fn models() -> PathBuf {
    std::env::var_os("SMOOTHINE_MODELS_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| Path::new(env!("CARGO_MANIFEST_DIR")).join("../models"))
}

fn has_gpu() -> bool {
    let ok = Gpu::new(true).is_ok();
    if !ok && std::env::var_os("SMOOTHINE_REQUIRE_GPU").is_some() {
        panic!("GPU exigé");
    }
    if !ok {
        eprintln!("aucun GPU : test sauté");
    }
    ok
}

/// Dossier de travail propre à un test.
fn work_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("smoothine-test-{}-{name}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).expect("dossier de test");
    dir
}

// Assez grand pour RIFE, dont le flux le plus grossier est calculé au 1/16.
const W: usize = 256;
const H: usize = 128;
const FPS: f64 = 25.0;
/// Côté du carré qui bouge ; il occupe les lignes 40 à 87.
const SIDE: usize = 48;
const ROW: usize = 64;

/// Fond texturé fixe avec un carré clair dont le bord gauche est en `x`.
fn frame(x: usize) -> Vec<u8> {
    let mut out = Vec::with_capacity(W * H * 4);
    for py in 0..H {
        for px in 0..W {
            let inside = (x..x + SIDE).contains(&px) && (40..40 + SIDE).contains(&py);
            let v = if inside {
                [240, 230, 200]
            } else {
                // Damier doux : RIFE a de quoi accrocher le fond.
                let k = ((px / 8 + py / 8) % 2) as u8;
                [40 + 20 * k, 50, 70 - 10 * k]
            };
            out.extend_from_slice(&[v[0], v[1], v[2], 255]);
        }
    }
    out
}

/// Écrit un lot comme Bobine : `frames-<n>.json` + `frames-<n>.raw`, 25 im./s à partir de `t0`.
fn write_set(dir: &Path, n: u32, frames: &[Vec<u8>], t0: f64) -> String {
    let raw: Vec<u8> = frames.concat();
    std::fs::write(dir.join(format!("frames-{n}.raw")), raw).expect("raw");
    let header = json!({
        "raw": format!("frames-{n}.raw"),
        "count": frames.len(),
        "width": W,
        "height": H,
        "format": "rgba",
        "fps": 25,
        "every_frame": true,
        "bytes_per_frame": W * H * 4,
        "timestamps": (0..frames.len()).map(|i| t0 + i as f64 / FPS).collect::<Vec<_>>(),
    });
    let name = format!("frames-{n}.json");
    std::fs::write(dir.join(&name), header.to_string()).expect("json");
    name
}

/// Envoie une requête et rend (lignes de progression, réponse).
fn send(state: &mut State, request: Value) -> (Vec<Value>, Value) {
    let mut lines = Vec::new();
    handle_line(state, &request.to_string(), &mut |v| lines.push(v));
    let reply = lines.pop().expect("une réponse");
    (lines, reply)
}

/// Images d'une réponse, découpées.
fn outputs(dir: &Path, reply: &Value) -> Vec<Vec<u8>> {
    let raw =
        std::fs::read(dir.join(reply["result"]["raw"].as_str().expect("raw"))).expect("sortie");
    assert_eq!(raw.len() % (W * H * 4), 0);
    raw.chunks(W * H * 4).map(<[u8]>::to_vec).collect()
}

fn blur(state: &mut State, frames: &str, count: usize, extra: Value) -> Value {
    let mut params = json!({
        "frames": frames, "count": count, "fps": { "num": 25, "den": 1 },
        "shutter": 0.5 / FPS, "samples": 4, "last": true,
    });
    for (k, v) in extra.as_object().expect("objet") {
        params[k] = v.clone();
    }
    send(
        state,
        json!({ "id": 1, "method": "blur", "params": params }),
    )
    .1
}

fn pixel(img: &[u8], x: usize, y: usize) -> [u8; 3] {
    let i = (y * W + x) * 4;
    [img[i], img[i + 1], img[i + 2]]
}

/// Plus grand écart d'un canal entre deux images.
fn max_diff(a: &[u8], b: &[u8]) -> u8 {
    a.iter()
        .zip(b)
        .map(|(x, y)| x.abs_diff(*y))
        .max()
        .unwrap_or(0)
}

#[test]
fn ping_answers_pong_and_an_unknown_method_is_an_error() {
    let mut state = State::new(work_dir("ping"), models());
    let (_, reply) = send(&mut state, json!({ "id": 1, "method": "ping" }));
    assert_eq!(reply, json!({ "id": 1, "result": "pong" }));
    let (_, reply) = send(&mut state, json!({ "id": 2, "method": "upscale" }));
    assert_eq!(reply["error"]["code"], "unknown_method");
}

#[test]
fn frames_outside_the_work_folder_are_refused() {
    let mut state = State::new(work_dir("path"), models());
    let reply = blur(&mut state, "../frames-1.json", 1, json!({}));
    assert_eq!(reply["error"]["code"], "bad_path", "{reply}");
}

#[test]
fn absurd_settings_are_refused_before_any_work() {
    let dir = work_dir("bad");
    let mut state = State::new(dir.clone(), models());
    let set = write_set(&dir, 1, &[frame(10), frame(14)], 0.0);
    for extra in [
        json!({ "samples": 0 }),
        json!({ "samples": 100 }),
        json!({ "shutter": -0.01 }),
        // Obturateur de 5 images : au-delà de ce que les lots se transmettent.
        json!({ "shutter": 5.0 / FPS }),
        json!({ "fps": { "num": 0, "den": 1 } }),
    ] {
        let reply = blur(&mut state, &set, 2, extra.clone());
        assert_eq!(reply["error"]["code"], "bad_params", "{extra}: {reply}");
    }
}

#[test]
fn a_still_scene_comes_out_unchanged() {
    if !has_gpu() {
        return;
    }
    let dir = work_dir("still");
    let mut state = State::new(dir.clone(), models());
    let all = vec![frame(80); 4];
    let set = write_set(&dir, 1, &all, 0.0);
    // `dedupe` faux : des images identiques resteraient sinon des doublons écartés.
    let reply = blur(&mut state, &set, 4, json!({ "dedupe": false }));
    let out = outputs(&dir, &reply);
    assert_eq!(out.len(), 4, "{reply}");
    // Immobile : l'image source est reprise telle quelle (arrondi de la lumière linéaire près).
    for img in &out {
        assert!(max_diff(img, &all[0]) <= 1, "{}", max_diff(img, &all[0]));
    }
}

#[test]
fn a_moving_square_leaves_a_trail_along_its_motion_only() {
    if !has_gpu() {
        return;
    }
    let dir = work_dir("trail");
    let mut state = State::new(dir.clone(), models());
    // Le carré avance de 16 px par image : à 180°, une traînée de ±4 px autour de lui.
    let all: Vec<Vec<u8>> = (0..5).map(|i| frame(48 + 16 * i)).collect();
    let set = write_set(&dir, 1, &all, 0.0);
    let reply = blur(&mut state, &set, 5, json!({ "samples": 8 }));
    let out = outputs(&dir, &reply);
    assert_eq!(out.len(), 5, "{reply}");
    let (img, src) = (&out[2], &all[2]);
    // Image 2 : carré de x = 80 à 127. Devant (x = 129) et derrière (x = 78), il laisse une
    // trace ; son milieu ne bouge pas.
    let bright = |p: [u8; 3]| u16::from(p[0]) + u16::from(p[1]);
    assert!(bright(pixel(img, 129, ROW)) > bright(pixel(src, 129, ROW)) + 60);
    assert!(bright(pixel(img, 78, ROW)) > bright(pixel(src, 78, ROW)) + 60);
    assert!(max_diff(&pixel(img, 104, ROW), &pixel(src, 104, ROW)) <= 4);
    // Au-dessus et au-dessous du carré (mouvement horizontal) et loin devant lui : rien.
    for (x, y) in [(104, 20), (104, 108), (160, ROW), (40, ROW)] {
        let d = max_diff(&pixel(img, x, y), &pixel(src, x, y));
        assert!(d <= 4, "({x}, {y}) : {d}");
    }
}

#[test]
fn a_wider_shutter_leaves_a_longer_trail() {
    if !has_gpu() {
        return;
    }
    let dir = work_dir("angle");
    let mut state = State::new(dir.clone(), models());
    let all: Vec<Vec<u8>> = (0..5).map(|i| frame(48 + 16 * i)).collect();
    let set = write_set(&dir, 1, &all, 0.0);
    let narrow = outputs(
        &dir,
        &blur(&mut state, &set, 5, json!({ "shutter": 0.25 / FPS })),
    );
    let wide = outputs(
        &dir,
        &blur(&mut state, &set, 5, json!({ "shutter": 1.0 / FPS })),
    );
    // À 360°, la traînée atteint 8 px devant le carré ; à 90°, 2 px. 6 px devant (x = 133) :
    // éclairé un huitième du temps à 360°, jamais à 90°.
    let lit = |img: &[u8]| u16::from(pixel(img, 133, ROW)[0]);
    assert!(
        lit(&wide[2]) > lit(&narrow[2]) + 40,
        "{} {}",
        lit(&wide[2]),
        lit(&narrow[2])
    );
}

#[test]
fn two_overlapping_sets_give_one_frame_per_source_frame() {
    if !has_gpu() {
        return;
    }
    let dir = work_dir("sets");
    let mut state = State::new(dir.clone(), models());
    let all: Vec<Vec<u8>> = (0..8).map(|i| frame(4 + 4 * i)).collect();
    // Lot 1 : images 0 à 4. Lot 2 : images 2 à 7 (2 à 4 en recouvrement).
    let first = write_set(&dir, 1, &all[0..5], 0.0);
    let second = write_set(&dir, 2, &all[2..8], 2.0 / FPS);
    let a = blur(&mut state, &first, 5, json!({ "last": false }));
    let b = blur(
        &mut state,
        &second,
        3,
        json!({ "first": 3, "origin": a["result"]["first_time"], "after": a["result"]["last_time"] }),
    );
    let (ra, rb) = (outputs(&dir, &a), outputs(&dir, &b));
    // Lot 1 : la dernière image (4) attend la suivante pour son obturateur ; 0 à 3 rendues.
    assert_eq!(ra.len(), 4, "{a}");
    // Lot 2 : 4 (reprise), 5, 6, 7.
    assert_eq!(rb.len(), 4, "{b}");
    let t = |r: &Value, k: &str| r["result"][k].as_f64().expect("instant");
    assert!((t(&a, "last_time") - 3.0 / FPS).abs() < 1e-6);
    assert!((t(&b, "first_time") - 4.0 / FPS).abs() < 1e-6);
    assert!((t(&b, "last_time") - 7.0 / FPS).abs() < 1e-6);
}

#[test]
fn nothing_is_mixed_across_a_change_of_shot() {
    if !has_gpu() {
        return;
    }
    let dir = work_dir("cut");
    let mut state = State::new(dir.clone(), models());
    let other: Vec<u8> = [220, 110, 35, 255].repeat(W * H);
    let all = vec![frame(40), frame(56), other.clone(), other.clone()];
    let set = write_set(&dir, 1, &all, 0.0);
    let out = outputs(
        &dir,
        &blur(&mut state, &set, 4, json!({ "shutter": 1.0 / FPS })),
    );
    assert_eq!(out.len(), 4);
    // L'image 1, dernière du plan, ne prend rien de l'orange du plan suivant (fond intact).
    assert!(max_diff(&pixel(&out[1], 220, 10), &pixel(&all[1], 220, 10)) <= 4);
    // Et le nouveau plan reste tel quel.
    assert!(max_diff(&out[2], &other) <= 1);
}

#[test]
fn the_estimate_gives_a_time_per_sample() {
    if !has_gpu() {
        return;
    }
    let mut state = State::new(work_dir("estimate"), models());
    let (_, reply) = send(
        &mut state,
        json!({ "id": 1, "method": "estimate", "params": { "width": 64, "height": 32 } }),
    );
    let s = reply["result"]["seconds_per_sample"]
        .as_f64()
        .expect("durée");
    assert!(s > 0.0 && s < 30.0, "{reply}");
}

#[test]
fn the_program_answers_on_stdout_with_an_emptied_environment() {
    let dir = work_dir("process");
    let exe = env!("CARGO_BIN_EXE_smoothine-worker");
    let mut child = Command::new(exe)
        .args(["--bobine-worker", "1"])
        .env_clear()
        .env("BOBINE_WORK_DIR", &dir)
        .env("SMOOTHINE_MODELS_DIR", models())
        .current_dir(&dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .expect("lancement");
    let mut stdin = child.stdin.take().expect("stdin");
    writeln!(stdin, "{}", json!({ "id": 1, "method": "ping" })).expect("écriture");
    writeln!(stdin, "pas du json").expect("écriture");
    writeln!(stdin, "{}", json!({ "id": 2, "method": "ping" })).expect("écriture");
    drop(stdin); // stdin fermé : le programme s'arrête
    let lines: Vec<Value> = BufReader::new(child.stdout.take().expect("stdout"))
        .lines()
        .map(|l| serde_json::from_str(&l.expect("ligne")).expect("json"))
        .collect();
    assert_eq!(
        lines,
        vec![
            json!({ "id": 1, "result": "pong" }),
            json!({ "id": 2, "result": "pong" })
        ]
    );
    assert!(child.wait().expect("fin").success());
}

#[test]
fn the_program_refuses_to_start_without_the_worker_flag() {
    let status = Command::new(env!("CARGO_BIN_EXE_smoothine-worker"))
        .env_clear()
        .stderr(Stdio::null())
        .status()
        .expect("lancement");
    assert_eq!(status.code(), Some(2));
}

#[test]
fn the_end_of_a_long_clip_is_rendered() {
    if !has_gpu() {
        return;
    }
    let dir = work_dir("long");
    let mut state = State::new(dir.clone(), models());
    let all: Vec<Vec<u8>> = (0..5).map(|i| frame(4 + 4 * i)).collect();
    // Dernier lot d'un clip de 40 s (1 000 images de sortie depuis le début du rendu) : seules
    // les images de ce lot comptent pour la limite d'un appel.
    let set = write_set(&dir, 1, &all, 40.0);
    let reply = blur(
        &mut state,
        &set,
        5,
        json!({ "origin": 0.0, "after": 40.0 - 1.0 / FPS }),
    );
    assert_eq!(outputs(&dir, &reply).len(), 5, "{reply}");
}
