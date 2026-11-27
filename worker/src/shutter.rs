//! Obturateur : de quelles sous-images se compose chaque image floutée. Calcul sur le processeur,
//! sans GPU.
//!
//! Une caméra garde l'obturateur ouvert pendant une part de chaque image (180° : la moitié) ; ce
//! qui bouge pendant ce temps laisse une traînée. Ici, l'image de l'instant `center` devient la
//! moyenne de `count` sous-images réparties sur `[center − shutter/2, center + shutter/2]`,
//! chacune calculée par RIFE entre les deux images sources qui l'encadrent. Fenêtre centrée :
//! l'image floutée reste alignée sur l'original (pas de retard d'une demi-image).
//!
//! - Coupes : la fenêtre s'arrête au changement de plan, rien n'est mélangé d'un plan à l'autre.
//! - Bords du clip : au-delà de la première ou de la dernière image, la fenêtre est raccourcie.
//! - Doublons : la frise (`Timeline`) ne garde que les vraies images ; une sous-image qui tombe sur
//!   un doublon écarté est calculée entre ses voisines, comme le reste.

use crate::retime::{SAME_TIME, Timeline};

/// Une sous-image de l'obturateur et sa part (`weight`) dans l'image finale. Indices : ceux des
/// images du lot (comme `Source` de `retime`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Sample {
    /// Image source telle quelle : aucune voisine dans le plan, donc aucun mouvement connu.
    Copy { frame: usize, weight: f32 },
    /// RIFE entre `a` et `b` à l'instant `t` (0 : `a`, 1 : `b`). `span` : part de l'intervalle
    /// a → b que la sous-image représente, sur laquelle elle est étalée le long du flux.
    Between {
        a: usize,
        b: usize,
        t: f32,
        weight: f32,
        span: f32,
    },
}

/// Sous-images de l'image d'instant `center` (secondes, temps du média) pour un obturateur ouvert
/// `shutter` secondes, en `count` parts égales (milieu de chaque part). Vide si la frise l'est.
pub fn samples(line: &Timeline, center: f64, shutter: f64, count: usize) -> Vec<Sample> {
    let n = line.frames.len();
    if n == 0 {
        return Vec::new();
    }
    // Dernière image gardée d'instant ≤ `center`.
    let mut j = line
        .times
        .iter()
        .rposition(|t| *t <= center + SAME_TIME)
        .unwrap_or(0);
    // Juste avant une coupe, l'instant appartient au plan le plus proche (même règle que
    // `Timeline::source_at` : à égalité, l'ancien plan).
    if j + 1 < n && line.cut_after[j] {
        let (ta, tb) = (line.times[j], line.times[j + 1]);
        if center - ta > (tb - ta) * 0.5 + 1e-6 {
            j += 1;
        }
    }
    // Le plan de `center` : de `lo` à `hi`, sans coupe entre les deux.
    let mut lo = j;
    while lo > 0 && !line.cut_after[lo - 1] {
        lo -= 1;
    }
    let mut hi = j;
    while hi + 1 < n && !line.cut_after[hi] {
        hi += 1;
    }
    let (start, end) = (line.times[lo], line.times[hi]);
    if lo == hi {
        return vec![Sample::Copy {
            frame: line.frames[j],
            weight: 1.0,
        }];
    }

    let shutter = shutter.max(0.0);
    // Obturateur fermé : une seule sous-image, l'instant lui-même.
    let count = if shutter > 0.0 { count.max(1) } else { 1 };
    let step = shutter / count as f64;
    let mut out = Vec::new();
    for k in 0..count {
        let tau = center - shutter / 2.0 + (k as f64 + 0.5) * step;
        if tau < start - SAME_TIME || tau > end + SAME_TIME {
            continue;
        }
        let tau = tau.clamp(start, end);
        // Paire qui encadre `tau` : la dernière image du plan d'instant ≤ tau, sauf la dernière.
        let p = (lo..hi).rev().find(|&i| line.times[i] <= tau).unwrap_or(lo);
        let (ta, tb) = (line.times[p], line.times[p + 1]);
        let gap = (tb - ta).max(SAME_TIME);
        out.push(Sample::Between {
            a: line.frames[p],
            b: line.frames[p + 1],
            t: ((tau - ta) / gap).clamp(0.0, 1.0) as f32,
            weight: 0.0,
            span: (step / gap) as f32,
        });
    }
    if out.is_empty() {
        return vec![Sample::Copy {
            frame: line.frames[j],
            weight: 1.0,
        }];
    }
    let weight = 1.0 / out.len() as f32;
    for sample in &mut out {
        if let Sample::Between { weight: w, .. } = sample {
            *w = weight;
        }
    }
    out
}

/// L'image source posée à l'instant d'une image de sortie, et ses voisines dans le même plan :
/// de quoi la flouter le long du mouvement (flou vectoriel), une moitié d'obturateur par côté.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Around {
    pub frame: usize,
    /// Image précédente et suivante du plan, avec l'écart de temps jusqu'à elle (secondes).
    pub before: Option<(usize, f64)>,
    pub after: Option<(usize, f64)>,
}

/// `None` si aucune image source n'est posée à `center` (doublon écarté) ou si elle est seule
/// dans son plan.
pub fn around(line: &Timeline, center: f64) -> Option<Around> {
    let j = line
        .times
        .iter()
        .position(|t| (t - center).abs() <= SAME_TIME)?;
    let before = (j > 0 && !line.cut_after[j - 1])
        .then(|| (line.frames[j - 1], line.times[j] - line.times[j - 1]));
    let after = (j + 1 < line.frames.len() && !line.cut_after[j])
        .then(|| (line.frames[j + 1], line.times[j + 1] - line.times[j]));
    if before.is_none() && after.is_none() {
        return None;
    }
    Some(Around {
        frame: line.frames[j],
        before,
        after,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line(times: &[f64], cuts: &[bool]) -> Timeline {
        Timeline {
            frames: (0..times.len()).collect(),
            times: times.to_vec(),
            cut_after: cuts.to_vec(),
        }
    }

    fn at_30(n: usize) -> Vec<f64> {
        (0..n).map(|i| i as f64 / 30.0).collect()
    }

    fn between(s: &Sample) -> (usize, usize, f32, f32, f32) {
        match *s {
            Sample::Between {
                a,
                b,
                t,
                weight,
                span,
            } => (a, b, t, weight, span),
            Sample::Copy { .. } => panic!("{s:?}"),
        }
    }

    #[test]
    fn a_180_degree_shutter_spreads_samples_over_half_a_frame_around_the_frame() {
        let l = line(&at_30(5), &[false; 4]);
        // 180° à 30 im./s : 1/60 s, quatre parts de 1/240 s centrées sur l'image 2 (±3/16 et ±1/16 d'image).
        let s = samples(&l, 2.0 / 30.0, 1.0 / 60.0, 4);
        assert_eq!(s.len(), 4);
        let expected = [
            (1, 2, 0.8125),
            (1, 2, 0.9375),
            (2, 3, 0.0625),
            (2, 3, 0.1875),
        ];
        for (sample, (ea, eb, et)) in s.iter().zip(expected) {
            let (a, b, t, weight, span) = between(sample);
            assert_eq!((a, b), (ea, eb));
            assert!((t - et).abs() < 1e-4, "{t} au lieu de {et}");
            assert!((weight - 0.25).abs() < 1e-6);
            assert!((span - 0.125).abs() < 1e-4, "{span}");
        }
    }

    #[test]
    fn nothing_is_mixed_across_a_cut() {
        // Coupe entre les images 2 et 3 : l'image 2 ne garde que la moitié avant d'elle.
        let l = line(&at_30(5), &[false, false, true, false]);
        let s = samples(&l, 2.0 / 30.0, 1.0 / 30.0, 4);
        assert_eq!(s.len(), 2);
        for sample in &s {
            let (a, b, _, weight, _) = between(sample);
            assert_eq!((a, b), (1, 2));
            assert!((weight - 0.5).abs() < 1e-6);
        }
        // Et l'image 3, premier du plan suivant, seulement la moitié après.
        let s = samples(&l, 3.0 / 30.0, 1.0 / 30.0, 4);
        assert!(s.iter().all(|x| between(x).0 == 3), "{s:?}");
    }

    #[test]
    fn a_shot_of_a_single_frame_is_copied_as_is() {
        let l = line(&at_30(3), &[true, true]);
        assert_eq!(
            samples(&l, 1.0 / 30.0, 1.0 / 60.0, 8),
            [Sample::Copy {
                frame: 1,
                weight: 1.0
            }]
        );
    }

    #[test]
    fn the_first_frame_of_the_clip_is_blurred_on_one_side_only() {
        let l = line(&at_30(3), &[false, false]);
        let s = samples(&l, 0.0, 1.0 / 60.0, 4);
        assert_eq!(s.len(), 2);
        assert!(s.iter().all(|x| between(x).0 == 0 && between(x).1 == 1));
    }

    #[test]
    fn a_dropped_duplicate_is_blurred_between_its_real_neighbours() {
        // Images 0, 1 (doublon écarté), 2 : la frise saute de 0 à 2.
        let l = Timeline {
            frames: vec![0, 2],
            times: vec![0.0, 2.0 / 60.0],
            cut_after: vec![false],
        };
        let s = samples(&l, 1.0 / 60.0, 1.0 / 120.0, 2);
        let (a, b, t, _, span) = between(&s[0]);
        assert_eq!((a, b), (0, 2));
        assert!((t - 0.4375).abs() < 1e-4, "{t}");
        // Une part de 1/240 s sur un intervalle de 1/30 s.
        assert!((span - 0.125).abs() < 1e-4, "{span}");
    }

    #[test]
    fn a_closed_shutter_gives_the_frame_itself() {
        let l = line(&at_30(3), &[false, false]);
        let s = samples(&l, 1.0 / 30.0, 0.0, 4);
        assert_eq!(s.len(), 1);
        for sample in &s {
            let (a, b, t, _, span) = between(sample);
            assert_eq!((a, b, t, span), (1, 2, 0.0, 0.0));
        }
    }

    #[test]
    fn the_vector_blur_uses_both_neighbours_within_the_shot_only() {
        let l = line(&at_30(4), &[false, true, false]);
        let gap = 1.0 / 30.0;
        assert_eq!(
            around(&l, 1.0 / 30.0),
            Some(Around {
                frame: 1,
                before: Some((0, gap)),
                after: None
            })
        );
        let next = around(&l, 2.0 / 30.0).expect("image 2");
        assert_eq!((next.before, next.after.map(|a| a.0)), (None, Some(3)));
        // Entre deux images (doublon écarté) : pas de flou vectoriel.
        assert_eq!(around(&l, 0.5 / 30.0), None);
    }

    #[test]
    fn weights_always_add_up_to_one() {
        let l = line(&at_30(10), &[false; 9]);
        for count in [1, 2, 3, 5, 8, 16] {
            for center in [0.0, 0.1, 4.0 / 30.0, 9.0 / 30.0] {
                let total: f32 = samples(&l, center, 1.0 / 40.0, count)
                    .iter()
                    .map(|s| match *s {
                        Sample::Copy { weight, .. } | Sample::Between { weight, .. } => weight,
                    })
                    .sum();
                assert!((total - 1.0).abs() < 1e-5, "{count} {center} {total}");
            }
        }
    }
}
