//! RIFE 4.25 (Practical-RIFE, `IFNet_HDv3`) : image intermédiaire entre deux images.
//!
//! Un encodeur (`Head`) tire 4 canaux de traits de chaque image. Cinq blocs (`IFBlock`), de la
//! plus grossière (1/16) à la pleine résolution, affinent un flux optique dans les deux sens, un
//! masque de mélange et 8 canaux de traits. Les deux images, déformées par le flux, sont
//! mélangées par la sigmoïde du masque. Même calcul que `IFNet.forward` avec un `timestep` donné,
//! `scale` 1, sans `ensemble` ; l'image est complétée de zéros jusqu'à un multiple de 128 comme
//! le fait `inference_video.py`.

use crate::gpu::{Gpu, GpuError, Tensor, Weights};
use crate::safetensors::SafeTensors;

/// Côtés complétés à un multiple de 128 (la plus petite échelle est 1/16, puis deux pas de 2).
pub const ALIGN: u32 = 128;
/// Échelles des cinq blocs.
const SCALES: [u32; 5] = [16, 8, 4, 2, 1];
/// Largeur (canaux) de chaque bloc.
const WIDTHS: [usize; 5] = [192, 128, 96, 64, 32];
/// Pente de la LeakyReLU(0,2) de RIFE.
const LEAKY: f32 = 0.2;

struct Block {
    conv0a: Weights,
    conv0b: Weights,
    res: Vec<Weights>,
    last: Weights,
}

pub struct Rife {
    head: [Weights; 4],
    blocks: Vec<Block>,
}

/// Les convolutions de RIFE calculent en f32 : en f16, le flux optique s'écarte de quelques
/// niveaux par endroits (13 au pire sur l'image d'essai), pour un gain de temps faible.
fn exact(mut w: Weights) -> Weights {
    w.exact = true;
    w
}

fn leaky(c: usize) -> Vec<f32> {
    vec![LEAKY; c]
}

fn conv(
    gpu: &Gpu,
    st: &SafeTensors,
    name: &str,
    cin: usize,
    cout: usize,
    act: bool,
) -> Result<Weights, String> {
    let w = st.get(&format!("{name}.weight"), &[cout, cin, 3, 3])?;
    let b = st.get(&format!("{name}.bias"), &[cout])?;
    let slope = if act { leaky(cout) } else { Vec::new() };
    Ok(exact(gpu.weights(
        &w.data,
        &b.data,
        &slope,
        cin as u32,
        cout as u32,
        3,
        false,
    )))
}

fn deconv(
    gpu: &Gpu,
    st: &SafeTensors,
    name: &str,
    cin: usize,
    cout: usize,
) -> Result<Weights, String> {
    let w = st.get(&format!("{name}.weight"), &[cin, cout, 4, 4])?;
    let b = st.get(&format!("{name}.bias"), &[cout])?;
    Ok(gpu.weights(&w.data, &b.data, &[], cin as u32, cout as u32, 4, true))
}

impl Rife {
    pub fn load(gpu: &Gpu, st: &SafeTensors) -> Result<Rife, String> {
        let head = [
            conv(gpu, st, "encode.cnn0", 3, 16, true)?,
            conv(gpu, st, "encode.cnn1", 16, 16, true)?,
            conv(gpu, st, "encode.cnn2", 16, 16, true)?,
            deconv(gpu, st, "encode.cnn3", 16, 4)?,
        ];
        let mut blocks = Vec::new();
        for (i, &c) in WIDTHS.iter().enumerate() {
            let p = format!("block{i}");
            let cin = if i == 0 { 15 } else { 28 };
            let mut res = Vec::new();
            for k in 0..8 {
                // ResConv : relu(conv(x) × beta + x). beta est replié dans les poids et le biais.
                let name = format!("{p}.convblock.{k}");
                let w = st.get(&format!("{name}.conv.weight"), &[c, c, 3, 3])?;
                let b = st.get(&format!("{name}.conv.bias"), &[c])?;
                let beta = &st.get(&format!("{name}.beta"), &[1, c, 1, 1])?.data;
                let per_out = c * 9;
                let w: Vec<f32> = w
                    .data
                    .iter()
                    .enumerate()
                    .map(|(j, v)| v * beta[j / per_out])
                    .collect();
                let b: Vec<f32> = b.data.iter().zip(beta).map(|(v, k)| v * k).collect();
                res.push(exact(gpu.weights(
                    &w,
                    &b,
                    &leaky(c),
                    c as u32,
                    c as u32,
                    3,
                    false,
                )));
            }
            blocks.push(Block {
                conv0a: conv(gpu, st, &format!("{p}.conv0.0.0"), cin, c / 2, true)?,
                conv0b: conv(gpu, st, &format!("{p}.conv0.1.0"), c / 2, c, true)?,
                res,
                last: deconv(gpu, st, &format!("{p}.lastconv.0"), c, 52)?,
            });
        }
        Ok(Rife { head, blocks })
    }

    /// Traits d'une image (4 canaux, même taille).
    fn encode(&self, batch: &mut crate::gpu::Batch, img: &Tensor) -> Tensor {
        let x = batch.conv(img, &self.head[0], 2, true, None);
        let x = batch.conv(&x, &self.head[1], 1, true, None);
        let x = batch.conv(&x, &self.head[2], 1, true, None);
        batch.deconv(&x, &self.head[3])
    }

    /// Un bloc sur `cat` (pleine résolution) à l'échelle 1/`s` ; rend 13 canaux à pleine
    /// résolution : flux (4, déjà multiplié par `s`), masque (1), traits (8).
    fn block(&self, batch: &mut crate::gpu::Batch, i: usize, cat: &Tensor) -> Tensor {
        let s = SCALES[i];
        let blk = &self.blocks[i];
        // Le flux (canaux 24 à 27, groupe 6) change d'échelle avec l'image.
        let flow_group = if i == 0 { (0, 0) } else { (6, 7) };
        let small;
        let x = if s == 1 {
            cat
        } else {
            small = batch.resize(cat, cat.w / s, cat.h / s, 1.0 / s as f32, flow_group);
            &small
        };
        let f = batch.conv(x, &blk.conv0a, 2, true, None);
        let mut f = batch.conv(&f, &blk.conv0b, 2, true, None);
        for r in &blk.res {
            f = batch.conv(&f, r, 1, true, Some(&f));
        }
        let tmp = batch.deconv(&f, &blk.last);
        let tmp = batch.shuffle(&tmp, 2, None);
        if s == 1 {
            tmp
        } else {
            batch.resize(&tmp, cat.w, cat.h, s as f32, (0, 1))
        }
    }

    /// Image intermédiaire de deux images RGBA 8 bits de `w` × `h`, à l'instant `t` entre les
    /// deux (0 : `a`, 1 : `b`, 0,5 : à mi-chemin). RIFE 4.x reçoit `t` en entrée de chaque bloc :
    /// un seul calcul par image, quel que soit le rapport de cadence (24 → 60, 30 → 144).
    pub fn between(
        &self,
        gpu: &Gpu,
        a: &[u8],
        b: &[u8],
        w: u32,
        h: u32,
        t: f32,
    ) -> Result<Vec<u8>, GpuError> {
        let pa = self.prepare(gpu, a, w, h);
        let pb = self.prepare(gpu, b, w, h);
        let merged = self.infer(gpu, &pa, &pb, t).merged;
        let mut batch = gpu.batch();
        let out = gpu.image_buffer(w, h);
        batch.pack(&merged, &out, w, h, 0, 0);
        batch.submit();
        gpu.read_buffer(&out, u64::from(w * h * 4))
    }

    /// Envoie une image RGBA 8 bits de `w` × `h` sur le GPU et calcule ses traits : une fois par
    /// image source, réutilisée par tous les calculs où elle sert.
    pub fn prepare(&self, gpu: &Gpu, rgba: &[u8], w: u32, h: u32) -> Prepared {
        let (pw, ph) = padded(w, h);
        let buffer = gpu.image_buffer(w, h);
        gpu.queue.write_buffer(&buffer, 0, rgba);
        let mut batch = gpu.batch();
        let img = batch.unpack(&buffer, w, h, 0, 0, pw, ph);
        let feat = self.encode(&mut batch, &img);
        batch.submit();
        Prepared { img, feat }
    }

    /// Image intermédiaire à l'instant `t` (complétée jusqu'à un multiple de `ALIGN`), son flux
    /// optique et son masque de mélange (voir `Inferred`).
    pub fn infer(&self, gpu: &Gpu, a: &Prepared, b: &Prepared, t: f32) -> Inferred {
        let (img0, img1, f0, f1) = (&a.img, &b.img, &a.feat, &b.feat);
        let (pw, ph) = (img0.w, img0.h);
        let mut batch = gpu.batch();

        // Bloc 0 : [img0, img1, f0, f1, timestep] (15 canaux).
        let cat = gpu.tensor(15, pw, ph);
        batch.copy(img0, 0, &cat, 0, 3);
        batch.copy(img1, 0, &cat, 3, 3);
        batch.copy(f0, 0, &cat, 6, 4);
        batch.copy(f1, 0, &cat, 10, 4);
        batch.fill(&cat, 14, 1, t);
        let mut tmp = self.block(&mut batch, 0, &cat);
        let mut flow = gpu.tensor(4, pw, ph);
        batch.copy(&tmp, 0, &flow, 0, 4);
        batch.submit();

        for i in 1..SCALES.len() {
            let mut batch = gpu.batch();
            let w0 = batch.warp(img0, &flow, 0);
            let w1 = batch.warp(img1, &flow, 2);
            let wf0 = batch.warp(f0, &flow, 0);
            let wf1 = batch.warp(f1, &flow, 2);
            // [img0 déformée, img1 déformée, traits déformés ×2, timestep, masque, traits, flux].
            let cat = gpu.tensor(28, pw, ph);
            batch.copy(&w0, 0, &cat, 0, 3);
            batch.copy(&w1, 0, &cat, 3, 3);
            batch.copy(&wf0, 0, &cat, 6, 4);
            batch.copy(&wf1, 0, &cat, 10, 4);
            batch.fill(&cat, 14, 1, t);
            batch.copy(&tmp, 4, &cat, 15, 9);
            batch.copy(&flow, 0, &cat, 24, 4);
            tmp = self.block(&mut batch, i, &cat);
            flow = batch.add(&flow, &tmp, 4);
            batch.submit();
        }

        let mut batch = gpu.batch();
        let w0 = batch.warp(img0, &flow, 0);
        let w1 = batch.warp(img1, &flow, 2);
        let merged = batch.blend(&w0, &w1, &tmp, 4);
        batch.submit();
        Inferred {
            merged,
            flow,
            mask: tmp,
        }
    }
}

/// Taille de calcul de RIFE pour une image de `w` × `h` (côtés complétés à un multiple d'`ALIGN`).
pub fn padded(w: u32, h: u32) -> (u32, u32) {
    (w.div_ceil(ALIGN) * ALIGN, h.div_ceil(ALIGN) * ALIGN)
}

/// Une image source sur le GPU (3 canaux, complétée) et ses traits (4 canaux).
pub struct Prepared {
    pub img: Tensor,
    pub feat: Tensor,
}

/// Résultat de RIFE à un instant, complété jusqu'à un multiple d'`ALIGN`.
pub struct Inferred {
    /// L'image intermédiaire (3 canaux).
    pub merged: Tensor,
    /// Flux optique en pixels : canaux 0-1 vers `a`, 2-3 vers `b` (la sortie en x lit `a` en
    /// x + flux). Le flux vers l'image la plus lointaine n'est fiable que là où le masque la prend.
    pub flow: Tensor,
    /// Sortie du dernier bloc (13 canaux) : le canal 4 est le masque avant sigmoïde (poids de `a`).
    pub mask: Tensor,
}
