//! Protocole 1 des programmes natifs de Bobine : une requête JSON par ligne sur stdin
//! (`{id, method, params}`), une réponse par ligne sur stdout (`{id, result}` ou
//! `{id, error: {code, message}}`), et des lignes de progression `{progress: {id, value}}`.
//!
//! Méthodes :
//! - `ping` → `"pong"` ;
//! - `info` → GPU choisi (nom, f16, logiciel) ;
//! - `estimate` `{width, height}` → secondes par sous-image, mesurées sur ce GPU ;
//! - `blur` `{frames, first, count, fps, shutter, samples, origin?, after?, last?, smear?,
//!   linear?, dedupe?, cuts?, progress?}` → images à la cadence `fps` (temps du média, à partir
//!   de `origin`), chacune moyenne de `samples` sous-images réparties sur `shutter` secondes
//!   autour d'elle (`shutter.rs`), étalées le long du flux (`smear`), sommées en lumière linéaire
//!   (`linear`). Doublons écartés (`dedupe`) et coupes respectées (`cuts`), comme Scaline.
//!   `after` est le dernier instant de SORTIE déjà rendu.
//!
//! `frames` est le chemin relatif de l'en-tête rendu par `media.frames` (champ `header`) ; `first`
//! et `count` choisissent les images du lot ; les `CONTEXT` images d'avant `first` servent aux
//! sous-images d'avant (recouvrement entre deux lots). La réponse donne `raw`, fichier du dossier
//! de travail à passer à `media.encode.append`.

use crate::frames::{Failure, FrameSet, work_file};
use crate::gpu::{Gather, Gpu, GpuError, Mix, Motion};
use crate::retime::{self, SAME_TIME, Timeline};
use crate::rife::{self, Inferred, Prepared, Rife};
use crate::safetensors::SafeTensors;
use crate::shutter::{self, Sample};
use serde::Deserialize;
use serde_json::{Value, json};
use std::io::Write;
use std::path::PathBuf;
use std::time::Instant;

/// Plus grand nombre d'images rendues par appel (borne le fichier écrit).
const MAX_PER_CALL: usize = 240;
/// Sous-images par image au plus.
pub const MAX_SAMPLES: u32 = 32;
/// Obturateur le plus long accepté, en images sources (un clip accéléré ×4 à 360° en demande 4).
pub const MAX_SHUTTER_FRAMES: f64 = 4.0;
/// Images relues avant `first` : la moitié de l'obturateur le plus long, les sorties de la fin
/// de l'appel précédent (pas encore rendues), et les doublons écartés (`retime::LOOKBACK`).
pub const CONTEXT: usize = 12;
/// Lectures au plus le long du mouvement d'un pixel, par sous-image.
const MAX_TAPS: u32 = 64;

const RIFE_FILE: &str = "rife-4.25.safetensors";

impl From<GpuError> for Failure {
    fn from(e: GpuError) -> Self {
        Failure::new(e.code, e.message)
    }
}

/// GPU et modèle, créés au premier calcul puis gardés tant que le programme vit.
struct Engine {
    gpu: Gpu,
    rife: Option<Rife>,
}

/// État du programme entre deux requêtes.
pub struct State {
    work_dir: PathBuf,
    models_dir: PathBuf,
    allow_f16: bool,
    engine: Option<Engine>,
    next_output: u32,
}

fn model_error(e: String) -> Failure {
    Failure::new("bad_model", e)
}

impl State {
    pub fn new(work_dir: PathBuf, models_dir: PathBuf) -> State {
        State {
            work_dir,
            models_dir,
            allow_f16: true,
            engine: None,
            next_output: 1,
        }
    }

    /// Stockage en f32 même si le GPU sait le f16 (comparaisons numériques).
    pub fn force_f32(mut self) -> State {
        self.allow_f16 = false;
        self
    }

    fn engine(&mut self) -> Result<&mut Engine, Failure> {
        if self.engine.is_none() {
            let gpu = Gpu::new(self.allow_f16)?;
            eprintln!(
                "smoothine : GPU {} ({}{})",
                gpu.adapter,
                if gpu.f16 { "f16" } else { "f32" },
                if gpu.software { ", logiciel" } else { "" }
            );
            self.engine = Some(Engine { gpu, rife: None });
        }
        self.engine
            .as_mut()
            .ok_or_else(|| Failure::new("no_gpu", "GPU unavailable"))
    }

    fn rife(&mut self) -> Result<(&Gpu, &Rife), Failure> {
        let path = self.models_dir.join(RIFE_FILE);
        let engine = self.engine()?;
        if engine.rife.is_none() {
            let st = SafeTensors::load(&path).map_err(model_error)?;
            engine.rife = Some(Rife::load(&engine.gpu, &st).map_err(model_error)?);
        }
        let net = engine
            .rife
            .as_ref()
            .ok_or_else(|| Failure::new("bad_model", "model not loaded"))?;
        Ok((&engine.gpu, net))
    }

    /// Nouveau fichier de sortie dans le dossier de travail (nom relatif, chemin complet).
    fn output(&mut self) -> Result<(String, std::io::BufWriter<std::fs::File>), Failure> {
        let name = format!("smoothine-{}.raw", self.next_output);
        self.next_output += 1;
        let path = work_file(&self.work_dir, &name)?;
        let file = std::fs::File::create(path).map_err(write_failed)?;
        Ok((name, std::io::BufWriter::new(file)))
    }
}

/// Traite une ligne reçue. `emit` écrit une ligne JSON sur stdout (progression puis réponse).
/// Une ligne illisible ou sans `id` est ignorée (rien à quoi répondre).
pub fn handle_line(state: &mut State, line: &str, emit: &mut dyn FnMut(Value)) {
    let Ok(request) = serde_json::from_str::<Value>(line) else {
        eprintln!("smoothine : requête illisible ignorée");
        return;
    };
    let id = request["id"].clone();
    if id.is_null() {
        eprintln!("smoothine : requête sans id ignorée");
        return;
    }
    let method = request["method"].as_str().unwrap_or("");
    let params = &request["params"];
    let mut last_percent = -1i64;
    let mut progress = |value: f64| {
        // Une ligne par pour cent au plus : Bobine n'en affiche que quelques-unes par seconde.
        let percent = (value.clamp(0.0, 1.0) * 100.0).floor() as i64;
        if percent != last_percent {
            last_percent = percent;
            emit(json!({ "progress": { "id": id, "value": percent as f64 / 100.0 } }));
        }
    };
    let outcome = match method {
        "ping" => Ok(json!("pong")),
        "info" => info(state),
        "estimate" => estimate(state, params),
        "blur" => blur(state, params, &mut progress),
        other => Err(Failure::new(
            "unknown_method",
            other.chars().take(64).collect::<String>(),
        )),
    };
    emit(match outcome {
        Ok(result) => json!({ "id": id, "result": result }),
        Err(f) => json!({ "id": id, "error": { "code": f.code, "message": f.message } }),
    });
}

fn bad_params(error: serde_json::Error) -> Failure {
    Failure::new("bad_params", error.to_string())
}

fn info(state: &mut State) -> Result<Value, Failure> {
    let gpu = &state.engine()?.gpu;
    Ok(json!({
        "adapter": gpu.adapter,
        "f16": gpu.f16,
        "software": gpu.software,
        "version": env!("CARGO_PKG_VERSION"),
    }))
}

#[derive(Debug, Deserialize)]
struct EstimateParams {
    width: u32,
    height: u32,
}

/// Image d'essai : un dégradé (les calculs ne dépendent pas du contenu).
fn test_image(w: u32, h: u32, shift: u32) -> Vec<u8> {
    let mut out = Vec::with_capacity((w * h * 4) as usize);
    for y in 0..h {
        for x in 0..w {
            out.extend_from_slice(&[(x + shift) as u8, y as u8, (x ^ y) as u8, 255]);
        }
    }
    out
}

/// Mesure la durée d'une sous-image sur ce GPU (une fois pour charger, une fois pour mesurer).
fn estimate(state: &mut State, params: &Value) -> Result<Value, Failure> {
    let p: EstimateParams = serde_json::from_value(params.clone()).map_err(bad_params)?;
    check_input_size(p.width, p.height)?;
    let (gpu, net) = state.rife()?;
    let a = net.prepare(gpu, &test_image(p.width, p.height, 0), p.width, p.height);
    let b = net.prepare(gpu, &test_image(p.width, p.height, 7), p.width, p.height);
    let (pw, ph) = rife::padded(p.width, p.height);
    let acc = gpu.accumulator(pw, ph);
    let g = Gather {
        weight: 1.0,
        scale: 0.25,
        offset: 0.0,
        max_taps: MAX_TAPS,
        linear: true,
        width: p.width,
        height: p.height,
    };
    let once = || -> Result<(), Failure> {
        let r = net.infer(gpu, &a, &b, 0.25);
        let motion = Motion {
            flow: &r.flow,
            still: &a.img,
            t: 0.25,
        };
        let mut batch = gpu.batch();
        batch.gather(&r.merged, Some(motion), &acc, &g);
        batch.submit();
        gpu.read_buffer(&acc, 16)?;
        Ok(())
    };
    once()?;
    let start = Instant::now();
    once()?;
    let seconds = start.elapsed().as_secs_f64();
    Ok(json!({
        "seconds_per_sample": seconds,
        "adapter": gpu.adapter,
        "software": gpu.software,
    }))
}

fn check_input_size(w: u32, h: u32) -> Result<(), Failure> {
    if !(2..=4096).contains(&w) || !(2..=4096).contains(&h) {
        return Err(Failure::new("bad_params", "frame size out of range"));
    }
    Ok(())
}

/// Part du travail d'un appel dans la barre de progression de toute la tâche : [début, part].
#[derive(Debug, Clone, Copy, Deserialize)]
struct Span(f64, f64);

impl Span {
    fn at(&self, local: f64) -> f64 {
        self.0 + self.1 * local.clamp(0.0, 1.0)
    }
}

/// Images `first..first + count` du lot, bornées au lot et à `MAX_PER_CALL`.
fn range(set: &FrameSet, first: usize, count: usize) -> Result<std::ops::Range<usize>, Failure> {
    if first >= set.count || count == 0 || count > MAX_PER_CALL {
        return Err(Failure::new("bad_params", "first or count out of range"));
    }
    Ok(first..(first + count).min(set.count))
}

/// Écriture en échec ; `disk_full` si le disque est plein (le plugin le dit clairement).
fn write_failed(e: std::io::Error) -> Failure {
    use std::io::ErrorKind::{QuotaExceeded, StorageFull};
    if matches!(e.kind(), StorageFull | QuotaExceeded) {
        return Failure::new("disk_full", "not enough disk space");
    }
    Failure::new("write_failed", e.to_string())
}

fn result(raw: String, count: usize, width: u32, height: u32, times: &[f64]) -> Value {
    json!({
        "raw": raw,
        "count": count,
        "width": width,
        "height": height,
        "first_time": times.first(),
        "last_time": times.last(),
    })
}

/// Cadence en fraction (images par seconde) : 29,97 = 30000 / 1001.
#[derive(Debug, Clone, Copy, Deserialize)]
struct Rate {
    num: u32,
    den: u32,
}

#[derive(Debug, Deserialize)]
struct BlurParams {
    frames: String,
    #[serde(default)]
    first: usize,
    count: usize,
    /// Dernier instant de sortie déjà rendu (appel précédent) : seuls les suivants sont rendus.
    #[serde(default)]
    after: Option<f64>,
    /// Cadence de sortie, en temps du média : l'image k tombe à `origin + k × den / num`.
    fps: Rate,
    /// Instant de l'image de sortie 0 ; par défaut, celui de la première image de l'appel.
    #[serde(default)]
    origin: Option<f64>,
    /// Dernier appel : les images de la fin sont rendues même si l'obturateur dépasse le clip.
    #[serde(default)]
    last: bool,
    /// Durée d'ouverture de l'obturateur, en secondes du média.
    shutter: f64,
    /// Sous-images calculées par RIFE pour chaque image.
    samples: u32,
    /// Chaque sous-image étalée le long du flux sur sa part de l'obturateur (sans marches).
    #[serde(default = "yes")]
    smear: bool,
    /// Somme en lumière linéaire, comme un capteur (sinon sur les valeurs sRGB).
    #[serde(default = "yes")]
    linear: bool,
    /// Flou vectoriel de l'image source gardé là où il s'accorde avec les sous-images (plus fidèle
    /// quand tout bouge d'un bloc) ; `false` : les sous-images seules.
    #[serde(default = "yes")]
    hybrid: bool,
    /// Seuils de ce mélange (écart sRGB de 0 à 1) ; réglés par les mesures (`examples/bench.rs`).
    #[serde(default = "mix_lo")]
    mix_lo: f32,
    #[serde(default = "mix_hi")]
    mix_hi: f32,
    /// Recalcule les images répétées (doublons d'enregistrement) ; `false` : chaque image compte.
    #[serde(default = "yes")]
    dedupe: bool,
    /// Rien de mélangé d'un plan à l'autre ; `false` : RIFE calcule aussi à travers une coupe.
    #[serde(default = "yes")]
    cuts: bool,
    #[serde(default)]
    progress: Option<Span>,
}

/// Durée d'une image du lot : écart médian entre deux instants (1/30 s pour une image seule).
fn frame_duration(times: &[f64]) -> f64 {
    let mut gaps: Vec<f64> = times
        .windows(2)
        .map(|pair| pair[1] - pair[0])
        .filter(|gap| *gap > SAME_TIME)
        .collect();
    if gaps.is_empty() {
        return 1.0 / 30.0;
    }
    gaps.sort_by(f64::total_cmp);
    gaps[gaps.len() / 2]
}

/// Images gardées (doublons écartés si `dedupe`) de `lo..end` et coupes entre elles (si `cuts`),
/// d'après les vignettes.
fn timeline(
    set: &mut FrameSet,
    lo: usize,
    end: usize,
    dedupe: bool,
    cuts: bool,
) -> Result<Timeline, Failure> {
    let mut thumbs = Vec::new();
    for index in lo..end {
        thumbs.push(retime::thumb(&set.frame(index)?, set.width, set.height));
    }
    let duplicate: Vec<bool> = (0..thumbs.len())
        .map(|j| {
            dedupe && j > 0 && retime::is_duplicate(&retime::change(&thumbs[j - 1], &thumbs[j]))
        })
        .collect();
    let kept = retime::kept(&duplicate);
    let frames: Vec<usize> = (lo..end).filter(|i| kept[i - lo]).collect();
    let cut_after = frames
        .windows(2)
        .map(|pair| {
            cuts && retime::is_cut(&retime::change(
                &thumbs[pair[0] - lo],
                &thumbs[pair[1] - lo],
            ))
        })
        .collect();
    let times = frames.iter().map(|&i| set.timestamps[i]).collect();
    Ok(Timeline {
        frames,
        times,
        cut_after,
    })
}

/// Images sources envoyées au GPU pendant un appel, avec leurs traits : les dernières restent
/// (une fenêtre d'obturateur en couvre quelques-unes), les autres sont renvoyées au besoin.
struct Cache(Vec<(usize, Prepared)>);

/// Images gardées sur le GPU (la fenêtre la plus longue en touche 5 ou 6).
const CACHED: usize = 8;

impl Cache {
    /// Envoie les images `indices` sur le GPU si elles n'y sont pas déjà ; les plus anciennes des
    /// autres laissent leur place.
    fn load(
        &mut self,
        set: &mut FrameSet,
        gpu: &Gpu,
        net: &Rife,
        indices: &[usize],
    ) -> Result<(), Failure> {
        for &index in indices {
            if self.0.iter().any(|(i, _)| *i == index) {
                continue;
            }
            let image = set.frame(index)?;
            let prepared = net.prepare(gpu, &image, set.width as u32, set.height as u32);
            if self.0.len() >= CACHED
                && let Some(old) = self.0.iter().position(|(i, _)| !indices.contains(i))
            {
                self.0.remove(old);
            }
            self.0.push((index, prepared));
        }
        Ok(())
    }

    fn get(&self, index: usize) -> Result<&Prepared, Failure> {
        self.0
            .iter()
            .find(|(i, _)| *i == index)
            .map(|(_, p)| p)
            .ok_or_else(|| Failure::new("internal", "frame not loaded"))
    }
}

/// RIFE à mi-chemin de chaque paire d'images sources (son flux donne le mouvement de la paire),
/// gardé pour les sous-images suivantes de la même paire : deux images de sortie voisines
/// partagent leurs paires.
struct Pairs(Vec<((usize, usize), Inferred)>);

/// Paires gardées (une fenêtre d'obturateur en touche deux ou trois).
const PAIRS: usize = 4;

impl Pairs {
    fn get(
        &mut self,
        gpu: &Gpu,
        net: &Rife,
        pair: (usize, usize),
        a: &Prepared,
        b: &Prepared,
    ) -> &Inferred {
        let pos = match self.0.iter().position(|(p, _)| *p == pair) {
            Some(pos) => pos,
            None => {
                if self.0.len() >= PAIRS {
                    self.0.remove(0);
                }
                self.0.push((pair, net.infer(gpu, a, b, 0.5)));
                self.0.len() - 1
            }
        };
        &self.0[pos].1
    }
}

fn blur(
    state: &mut State,
    params: &Value,
    progress: &mut dyn FnMut(f64),
) -> Result<Value, Failure> {
    let p: BlurParams = serde_json::from_value(params.clone()).map_err(bad_params)?;
    let rate = f64::from(p.fps.num) / f64::from(p.fps.den.max(1));
    if p.fps.den == 0 || !(rate > 0.0 && rate <= 1000.0) {
        return Err(Failure::new("bad_params", "fps out of range"));
    }
    if p.samples == 0 || p.samples > MAX_SAMPLES {
        return Err(Failure::new("bad_params", "samples out of range"));
    }
    let mut set = FrameSet::open(&state.work_dir, &p.frames)?;
    let range = range(&set, p.first, p.count)?;
    let frame = frame_duration(&set.timestamps);
    if !p.shutter.is_finite() || p.shutter < 0.0 || p.shutter > MAX_SHUTTER_FRAMES * frame + 1e-6 {
        return Err(Failure::new("bad_params", "shutter out of range"));
    }
    let span = p.progress.unwrap_or(Span(0.0, 1.0));
    let line = timeline(
        &mut set,
        range.start.saturating_sub(CONTEXT),
        range.end,
        p.dedupe,
        p.cuts,
    )?;
    let origin = p.origin.unwrap_or(set.timestamps[range.start]);
    let until = if p.last {
        set.timestamps[range.end - 1] + SAME_TIME
    } else {
        // L'obturateur d'une sortie plus tardive dépasserait l'appel : l'appel suivant la rend.
        line.times.last().copied().unwrap_or(origin) - p.shutter / 2.0 + SAME_TIME
    };
    // Images rendues par CET appel : de la dernière déjà rendue (`after`) à `until`. `origin` est
    // l'instant de la toute première image du rendu : compter depuis lui refusait la fin de tout
    // clip de plus de 480 images de sortie (bug de la 1.0.0 et de la 1.0.1).
    let from = p.after.map_or(origin, |a| a.max(origin));
    if !origin.is_finite()
        || !from.is_finite()
        || ((until - from) * rate).abs() > (2 * MAX_PER_CALL) as f64
    {
        return Err(Failure::new(
            "bad_params",
            "too many output frames for one call",
        ));
    }
    let outputs = retime::output_times(origin, rate, p.after, until);
    let (name, mut out) = state.output()?;
    let (gpu, net) = state.rife()?;
    let (w, h) = (set.width as u32, set.height as u32);
    // Sortie aux côtés pairs (l'encodeur les exige) : la dernière colonne ou ligne d'une image
    // impaire est laissée.
    let (ow, oh) = (w & !1, h & !1);
    let (pw, ph) = rife::padded(w, h);
    let acc = gpu.accumulator(pw, ph);
    let vector = gpu.accumulator(pw, ph);
    let image = gpu.image_buffer(ow, oh);
    let mut cache = Cache(Vec::new());
    let mut pairs = Pairs(Vec::new());
    let mut times = Vec::new();
    // Relecture lancée de l'image précédente et son instant (voir la fin de la boucle).
    let mut pending = None;
    let total = outputs.len().max(1) as f64;
    for (n, &time) in outputs.iter().enumerate() {
        let list = shutter::samples(&line, time, p.shutter, p.samples as usize);
        let mut batch = gpu.batch();
        batch.clear(&acc);
        batch.submit();
        for (k, sample) in list.iter().enumerate() {
            let mut g = Gather {
                weight: 1.0,
                scale: 0.0,
                offset: 0.0,
                max_taps: MAX_TAPS,
                linear: p.linear,
                width: w,
                height: h,
            };
            match *sample {
                Sample::Copy { frame, weight } => {
                    cache.load(&mut set, gpu, net, &[frame])?;
                    g.weight = weight;
                    let mut batch = gpu.batch();
                    batch.gather(&cache.get(frame)?.img, None, &acc, &g);
                    batch.submit();
                }
                Sample::Between {
                    a,
                    b,
                    t,
                    weight,
                    span,
                } => {
                    g.weight = weight;
                    g.scale = if p.smear { span } else { 0.0 };
                    // Sans étalement, une sous-image posée sur une image source est l'image elle-même.
                    let edge = if t < 1e-3 {
                        Some(a)
                    } else if t > 1.0 - 1e-3 {
                        Some(b)
                    } else {
                        None
                    };
                    match edge {
                        Some(frame) if !p.smear => {
                            cache.load(&mut set, gpu, net, &[frame])?;
                            let mut batch = gpu.batch();
                            batch.gather(&cache.get(frame)?.img, None, &acc, &g);
                            batch.submit();
                        }
                        _ => {
                            cache.load(&mut set, gpu, net, &[a, b])?;
                            let (pa, pb) = (cache.get(a)?, cache.get(b)?);
                            // Le mouvement de la paire : RIFE à mi-chemin, une fois par paire.
                            let mid = pairs.get(gpu, net, (a, b), pa, pb);
                            // À mi-chemin, la sous-image est celle déjà calculée.
                            let own;
                            let merged = if (t - 0.5).abs() < 1e-3 {
                                &mid.merged
                            } else {
                                own = net.infer(gpu, pa, pb, t).merged;
                                &own
                            };
                            let still = if t < 0.5 { &pa.img } else { &pb.img };
                            let motion = Motion {
                                flow: &mid.flow,
                                still,
                                t,
                            };
                            let mut batch = gpu.batch();
                            batch.gather(merged, Some(motion), &acc, &g);
                            batch.submit();
                        }
                    }
                }
            }
            progress(span.at((n as f64 + (k + 1) as f64 / list.len().max(1) as f64) / total));
        }
        // Flou vectoriel de l'image source, mélangé aux sous-images là où il s'accorde avec elles.
        let around = if p.hybrid && p.shutter > 0.0 {
            shutter::around(&line, time)
        } else {
            None
        };
        if let Some(around) = around {
            let mut batch = gpu.batch();
            batch.clear(&vector);
            batch.submit();
            let sides = [(around.before, true), (around.after, false)];
            let count = sides.iter().filter(|(side, _)| side.is_some()).count() as f32;
            for (side, is_before) in sides {
                let Some((other, gap)) = side else { continue };
                let frame = around.frame;
                let pair = if is_before {
                    (other, frame)
                } else {
                    (frame, other)
                };
                cache.load(&mut set, gpu, net, &[pair.0, pair.1])?;
                let (pa, pb) = (cache.get(pair.0)?, cache.get(pair.1)?);
                let mid = pairs.get(gpu, net, pair, pa, pb);
                let img = &cache.get(frame)?.img;
                let g = Gather {
                    weight: 1.0 / count,
                    // Une moitié d'obturateur, en part de l'intervalle entre les deux images.
                    scale: (p.shutter / 2.0 / gap.max(SAME_TIME)) as f32,
                    // Le contenu vu après l'image vient d'avant lui sur sa trajectoire, et
                    // inversement : la moitié « après » lit en arrière du mouvement.
                    offset: if is_before { 0.5 } else { -0.5 },
                    max_taps: MAX_TAPS,
                    linear: p.linear,
                    width: w,
                    height: h,
                };
                let motion = Motion {
                    flow: &mid.flow,
                    still: img,
                    t: if is_before { 1.0 } else { 0.0 },
                };
                let mut batch = gpu.batch();
                batch.gather(img, Some(motion), &vector, &g);
                batch.submit();
            }
        }
        let mix = Mix {
            lo: p.mix_lo,
            hi: p.mix_hi,
        };
        let mut batch = gpu.batch();
        let developed = batch.develop_with(&acc, around.map(|_| (&vector, mix)), pw, ph, p.linear);
        batch.pack(&developed, &image, ow, oh, 0, 0);
        batch.submit();
        // L'image d'avant est lue pendant que le GPU calcule celle-ci : il n'attend plus la
        // relecture, l'écriture du fichier ni la préparation de l'image suivante.
        let read = gpu.start_read(&image, u64::from(ow) * u64::from(oh) * 4);
        if let Some((previous, at)) = pending.replace((read, time)) {
            out.write_all(&gpu.finish_read(previous)?)
                .map_err(write_failed)?;
            times.push(at);
        }
        progress(span.at((n + 1) as f64 / total));
    }
    if let Some((last, at)) = pending {
        out.write_all(&gpu.finish_read(last)?)
            .map_err(write_failed)?;
        times.push(at);
    }
    out.flush().map_err(write_failed)?;
    gpu.trim();
    Ok(result(name, times.len(), ow, oh, &times))
}

/// Dossier des modèles : `<dossier du plugin>/models`, le programme étant dans `<plugin>/bin/`.
/// `SMOOTHINE_MODELS_DIR` le remplace (essais hors de Bobine ; Bobine vide l'environnement).
pub fn models_dir() -> Option<PathBuf> {
    if let Some(dir) = std::env::var_os("SMOOTHINE_MODELS_DIR") {
        return Some(PathBuf::from(dir));
    }
    let exe = std::env::current_exe().ok()?;
    Some(exe.parent()?.parent()?.join("models"))
}

/// Valeur par défaut `true` d'un champ booléen absent (serde).
fn yes() -> bool {
    true
}

/// Seuils par défaut du mélange sous-images / flou vectoriel (`BlurParams::mix_lo`, `mix_hi`).
fn mix_lo() -> f32 {
    0.03
}

fn mix_hi() -> f32 {
    0.12
}
