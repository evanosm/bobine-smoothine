//! Les opérations de l'obturateur (`gather`, `develop`) comparées à un calcul de référence sur le
//! processeur. Sans GPU (ni logiciel), les tests sont sautés, sauf si `SMOOTHINE_REQUIRE_GPU=1`
//! (la CI installe lavapipe, le Vulkan logiciel de Mesa).

use smoothine_worker::gpu::{Gather, Gpu, Motion};

fn gpu() -> Option<Gpu> {
    // Stockage f32 : les écarts mesurés sont ceux des formules, pas de l'arrondi f16.
    match Gpu::new(false) {
        Ok(gpu) => Some(gpu),
        Err(e) if std::env::var_os("SMOOTHINE_REQUIRE_GPU").is_some() => {
            panic!("GPU exigé : {e:?}")
        }
        Err(e) => {
            eprintln!("aucun GPU, test sauté : {e:?}");
            None
        }
    }
}

fn to_linear(c: f32) -> f32 {
    let c = c.clamp(0.0, 1.0);
    if c <= 0.04045 {
        c / 12.92
    } else {
        ((c + 0.055) / 1.055).powf(2.4)
    }
}

/// Image de 3 canaux `[c][h][w]` : un dégradé horizontal différent par canal.
fn ramp(w: usize, h: usize) -> Vec<f32> {
    let mut out = vec![0f32; 3 * w * h];
    for c in 0..3 {
        for y in 0..h {
            for x in 0..w {
                out[(c * h + y) * w + x] = ((x + 3 * c + y) % w) as f32 / w as f32;
            }
        }
    }
    out
}

/// Accumulateur relu en `[c][h][w]` (3 canaux) depuis ses `vec4<f32>`.
fn read_acc(gpu: &Gpu, acc: &wgpu::Buffer, w: usize, h: usize) -> Vec<f32> {
    let bytes = gpu.read_buffer(acc, (w * h * 16) as u64).expect("lecture");
    let mut out = vec![0f32; 3 * w * h];
    for px in 0..w * h {
        for c in 0..3 {
            let i = (px * 4 + c) * 4;
            out[c * w * h + px] =
                f32::from_le_bytes([bytes[i], bytes[i + 1], bytes[i + 2], bytes[i + 3]]);
        }
    }
    out
}

fn max_diff(a: &[f32], b: &[f32]) -> f32 {
    a.iter()
        .zip(b)
        .map(|(x, y)| (x - y).abs())
        .fold(0.0, f32::max)
}

fn settings(w: usize, h: usize, weight: f32, scale: f32, linear: bool) -> Gather {
    Gather {
        weight,
        scale,
        offset: 0.0,
        max_taps: 48,
        linear,
        width: w as u32,
        height: h as u32,
    }
}

#[test]
fn gather_without_flow_adds_the_weighted_image_in_linear_light() {
    let Some(gpu) = gpu() else { return };
    let (w, h) = (20, 6);
    let img = ramp(w, h);
    let src = gpu.upload(&img, 3, w as u32, h as u32);
    let acc = gpu.accumulator(w as u32, h as u32);
    let mut batch = gpu.batch();
    batch.clear(&acc);
    batch.gather(&src, None, &acc, &settings(w, h, 0.25, 0.0, true));
    batch.gather(&src, None, &acc, &settings(w, h, 0.5, 0.0, true));
    batch.submit();
    let got = read_acc(&gpu, &acc, w, h);
    let expected: Vec<f32> = img.iter().map(|v| 0.75 * to_linear(*v)).collect();
    assert!(max_diff(&got, &expected) < 1e-5);
}

#[test]
fn develop_brings_a_linear_sum_back_to_the_original_image() {
    let Some(gpu) = gpu() else { return };
    let (w, h) = (16, 4);
    let img = ramp(w, h);
    let src = gpu.upload(&img, 3, w as u32, h as u32);
    let acc = gpu.accumulator(w as u32, h as u32);
    let mut batch = gpu.batch();
    batch.clear(&acc);
    batch.gather(&src, None, &acc, &settings(w, h, 1.0, 0.0, true));
    let out = batch.develop(&acc, w as u32, h as u32, true);
    batch.submit();
    let got = gpu.download(&out).expect("lecture");
    assert!(max_diff(&got[..3 * w * h], &img) < 1e-4);
}

/// Étale un dégradé le long d'un mouvement de 4 px vers la droite (flux vers a −2, vers b +2,
/// `scale` 1) avec ce décalage, et compare aux lectures bilinéaires attendues (bord répété).
fn check_smear(offset: f32, reads: [f32; 4]) {
    let Some(gpu) = gpu() else { return };
    let (w, h) = (24, 3);
    let img = ramp(w, h);
    let src = gpu.upload(&img, 3, w as u32, h as u32);
    let mut flow = vec![0f32; 4 * w * h];
    for px in 0..w * h {
        flow[px] = -2.0;
        flow[2 * w * h + px] = 2.0;
    }
    let flow = gpu.upload(&flow, 4, w as u32, h as u32);
    let acc = gpu.accumulator(w as u32, h as u32);
    let mut batch = gpu.batch();
    batch.clear(&acc);
    let motion = Motion {
        flow: &flow,
        still: &src,
        t: 0.5,
    };
    let mut g = settings(w, h, 1.0, 1.0, false);
    g.offset = offset;
    batch.gather(&src, Some(motion), &acc, &g);
    batch.submit();
    let got = read_acc(&gpu, &acc, w, h);
    let read = |c: usize, y: usize, sx: f32| -> f32 {
        let sx = sx.clamp(0.0, (w - 1) as f32);
        let x0 = sx.floor() as usize;
        let x1 = (x0 + 1).min(w - 1);
        let l = sx - x0 as f32;
        img[(c * h + y) * w + x0] * (1.0 - l) + img[(c * h + y) * w + x1] * l
    };
    let mut expected = vec![0f32; 3 * w * h];
    for c in 0..3 {
        for y in 0..h {
            for x in 0..w {
                expected[(c * h + y) * w + x] =
                    reads.iter().map(|u| read(c, y, x as f32 + u)).sum::<f32>() / 4.0;
            }
        }
    }
    assert!(max_diff(&got, &expected) < 1e-5);
}

#[test]
fn gather_with_flow_averages_the_image_along_the_motion() {
    // Quatre lectures (une par pixel de mouvement), centrées sur le pixel.
    check_smear(0.0, [-1.5, -0.5, 0.5, 1.5]);
}

#[test]
fn a_half_shutter_reads_only_behind_the_motion() {
    // Moitié « après » du flou vectoriel : le contenu vient d'en arrière de sa trajectoire.
    check_smear(-0.5, [-3.5, -2.5, -1.5, -0.5]);
}

#[test]
fn gather_never_reads_the_padding_beyond_the_real_image() {
    let Some(gpu) = gpu() else { return };
    // Tenseur de 16 de large, image réelle de 10 : les colonnes 10 à 15 valent 1 (blanc).
    let (tw, w, h) = (16, 10, 2);
    let mut img = vec![0.2f32; 3 * tw * h];
    for c in 0..3 {
        for y in 0..h {
            for x in w..tw {
                img[(c * h + y) * tw + x] = 1.0;
            }
        }
    }
    let src = gpu.upload(&img, 3, tw as u32, h as u32);
    let mut flow = vec![0f32; 4 * tw * h];
    for px in 0..tw * h {
        flow[2 * tw * h + px] = 8.0;
    }
    let flow = gpu.upload(&flow, 4, tw as u32, h as u32);
    let acc = gpu.accumulator(tw as u32, h as u32);
    let mut batch = gpu.batch();
    batch.clear(&acc);
    let mut g = settings(w, h, 1.0, 1.0, false);
    g.width = w as u32;
    batch.gather(
        &src,
        Some(Motion {
            flow: &flow,
            still: &src,
            t: 0.5,
        }),
        &acc,
        &g,
    );
    batch.submit();
    let got = read_acc(&gpu, &acc, tw, h);
    for y in 0..h {
        for x in 0..w {
            assert!(
                (got[y * tw + x] - 0.2).abs() < 1e-5,
                "x {x} : {}",
                got[y * tw + x]
            );
        }
    }
}

#[test]
fn where_nothing_moves_the_source_image_is_kept_as_is() {
    let Some(gpu) = gpu() else { return };
    let (w, h) = (12, 2);
    let source = ramp(w, h);
    // L'image de RIFE, adoucie : ici tout à 0,5. Flux nul sauf sur la colonne 11 (4 px).
    let soft = gpu.upload(&vec![0.5; 3 * w * h], 3, w as u32, h as u32);
    let still = gpu.upload(&source, 3, w as u32, h as u32);
    let mut flow = vec![0f32; 4 * w * h];
    for y in 0..h {
        flow[2 * w * h + y * w + 11] = 4.0;
    }
    let flow = gpu.upload(&flow, 4, w as u32, h as u32);
    let acc = gpu.accumulator(w as u32, h as u32);
    let mut batch = gpu.batch();
    batch.clear(&acc);
    let motion = Motion {
        flow: &flow,
        still: &still,
        t: 0.5,
    };
    batch.gather(&soft, Some(motion), &acc, &settings(w, h, 1.0, 0.0, false));
    batch.submit();
    let got = read_acc(&gpu, &acc, w, h);
    for c in 0..3 {
        for y in 0..h {
            for x in 0..w {
                let i = (c * h + y) * w + x;
                let expected = if x == 11 { 0.5 } else { source[i] };
                assert!((got[i] - expected).abs() < 1e-5, "({x}, {y}) : {}", got[i]);
            }
        }
    }
}
