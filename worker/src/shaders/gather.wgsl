// Obturateur : ajoute une image (3 canaux, de 0 à 1) à l'accumulateur, pondérée par `weight`.
//
// Avec un mouvement (`use_flow`), l'image est une sous-image de RIFE à l'instant `t` entre deux
// images sources a et b, et `flow` le flux de RIFE calculé à mi-chemin (t = 0,5) entre elles :
// mouvement D = flux vers b − flux vers a, en pixels de a à b. Le flux de RIFE près de t = 0 ou 1
// ne mesure pas le mouvement (le masque ne prend qu'une image), d'où ce flux à mi-chemin, lu là
// où le contenu du pixel se trouve à t = 0,5 : x + (0,5 − t) × D.
// - Étalement : `taps` lectures bilinéaires sur ([-0,5 ; 0,5] + `offset`) × D × `scale` (part de
//   l'intervalle a → b que représente la sous-image), une par pixel de longueur, de 1 à
//   `max_taps` : les sous-images se rejoignent sans marches. `offset` ±0,5 : un seul côté (flou
//   vectoriel de l'image source, de part et d'autre d'elle).
// - Immobile (D de moins d'un demi-pixel) : `still`, l'image source la plus proche, nette, plutôt
//   que celle de RIFE, adoucie par ses déformations bilinéaires (fond fixe, interface de jeu).
// `w` × `h` : l'image réelle (lectures bornées à elle) ; `stride` : largeur des tenseurs (complétés).
// `linear` : la somme se fait en lumière linéaire (sRGB décodé), comme un vrai capteur.

struct P {
    w: u32,
    h: u32,
    stride: u32,
    use_flow: u32,
    linear: u32,
    max_taps: u32,
    weight: f32,
    scale: f32,
    t: f32,
    offset: f32,
    _pad1: u32,
    _pad2: u32,
}

@group(0) @binding(0) var<uniform> p: P;
@group(0) @binding(1) var<storage, read> src: array<vec4<S>>;
@group(0) @binding(2) var<storage, read> flow: array<vec4<S>>;
@group(0) @binding(3) var<storage, read> still: array<vec4<S>>;
@group(0) @binding(4) var<storage, read_write> acc: array<vec4<f32>>;

fn to_linear(c: vec4<f32>) -> vec4<f32> {
    let v = clamp(c, vec4<f32>(0.0), vec4<f32>(1.0));
    let low = v / 12.92;
    let high = pow((v + 0.055) / 1.055, vec4<f32>(2.4));
    return select(high, low, v <= vec4<f32>(0.04045));
}

// Coins et poids d'une lecture bilinéaire en (sx, sy), bord répété.
struct Taps {
    i00: u32,
    i10: u32,
    i01: u32,
    i11: u32,
    lx: f32,
    ly: f32,
}

fn taps_at(sx: f32, sy: f32) -> Taps {
    let cx = clamp(sx, 0.0, f32(p.w - 1u));
    let cy = clamp(sy, 0.0, f32(p.h - 1u));
    let x0 = u32(floor(cx));
    let y0 = u32(floor(cy));
    let x1 = min(x0 + 1u, p.w - 1u);
    let y1 = min(y0 + 1u, p.h - 1u);
    return Taps(y0 * p.stride + x0, y0 * p.stride + x1, y1 * p.stride + x0, y1 * p.stride + x1,
        cx - f32(x0), cy - f32(y0));
}

fn mix4(k: Taps, a: vec4<f32>, b: vec4<f32>, d: vec4<f32>, e: vec4<f32>) -> vec4<f32> {
    return (a * (1.0 - k.lx) + b * k.lx) * (1.0 - k.ly) + (d * (1.0 - k.lx) + e * k.lx) * k.ly;
}

fn sample(sx: f32, sy: f32) -> vec4<f32> {
    let k = taps_at(sx, sy);
    let v = mix4(k, vec4<f32>(src[k.i00]), vec4<f32>(src[k.i10]), vec4<f32>(src[k.i01]),
        vec4<f32>(src[k.i11]));
    if (p.linear == 1u) {
        return to_linear(v);
    }
    return v;
}

// Mouvement D de a à b (pixels) lu dans le flux à mi-chemin.
fn motion(sx: f32, sy: f32) -> vec2<f32> {
    let k = taps_at(sx, sy);
    let f = mix4(k, vec4<f32>(flow[k.i00]), vec4<f32>(flow[k.i10]), vec4<f32>(flow[k.i01]),
        vec4<f32>(flow[k.i11]));
    return vec2<f32>(f.z - f.x, f.w - f.y);
}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
    let x = gid.x;
    let y = gid.y;
    if (x >= p.w || y >= p.h) {
        return;
    }
    let px = y * p.stride + x;
    let fx = f32(x);
    let fy = f32(y);
    var sum = vec4<f32>(0.0);
    if (p.use_flow == 1u) {
        // Le contenu du pixel à l'instant t était en x + (0,5 − t) × D à mi-chemin (une itération).
        let shift = 0.5 - p.t;
        let first = motion(fx, fy);
        let m = motion(fx + shift * first.x, fy + shift * first.y);
        let d = m * p.scale;
        let taps = clamp(u32(ceil(length(d))), 1u, p.max_taps);
        for (var i = 0u; i < taps; i++) {
            let u = (f32(i) + 0.5) / f32(taps) - 0.5 + p.offset;
            sum += sample(fx + d.x * u, fy + d.y * u);
        }
        sum /= f32(taps);
        let moving = smoothstep(0.5, 1.5, max(length(first), length(m)));
        var fixed = vec4<f32>(still[px]);
        if (p.linear == 1u) {
            fixed = to_linear(fixed);
        }
        sum = mix(fixed, sum, moving);
    } else {
        sum = sample(fx, fy);
    }
    acc[px] += sum * p.weight;
}
