// Fin de l'obturateur : l'accumulateur (f32) redevient un tenseur de 3 canaux en sRGB (si la
// somme était en lumière linéaire), prêt pour `pack`.
//
// `hybrid` : deux accumulateurs. `acc` tient la moyenne des sous-images de RIFE (juste partout,
// occultations comprises, mais un peu adoucie par les déformations du réseau) ; `vector` le flou
// vectoriel de l'image source le long du mouvement (plus fidèle quand tout bouge d'un bloc :
// panoramique, rotation, zoom ; faux là où un objet passe devant un autre). Là où les deux
// s'accordent, le flou vectoriel est gardé ; là où ils s'écartent (d'au moins `lo`, tout à fait
// au-delà de `hi`, en valeurs sRGB de 0 à 1), un objet en recouvre un autre : les sous-images.

struct P {
    w: u32,
    h: u32,
    linear: u32,
    hybrid: u32,
    lo: f32,
    hi: f32,
    _pad0: u32,
    _pad1: u32,
    _pad2: u32,
    _pad3: u32,
    _pad4: u32,
    _pad5: u32,
}

@group(0) @binding(0) var<uniform> p: P;
@group(0) @binding(1) var<storage, read> acc: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read> vector: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read_write> dst: array<vec4<S>>;

fn to_srgb(c: vec4<f32>) -> vec4<f32> {
    let v = clamp(c, vec4<f32>(0.0), vec4<f32>(1.0));
    let low = v * 12.92;
    let high = 1.055 * pow(v, vec4<f32>(1.0 / 2.4)) - 0.055;
    return select(high, low, v <= vec4<f32>(0.0031308));
}

fn develop(c: vec4<f32>) -> vec4<f32> {
    if (p.linear == 1u) {
        return to_srgb(c);
    }
    return c;
}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
    let x = gid.x;
    let y = gid.y;
    if (x >= p.w || y >= p.h) {
        return;
    }
    let px = y * p.w + x;
    var v = develop(acc[px]);
    if (p.hybrid == 1u) {
        let f = develop(vector[px]);
        let d = abs(v.xyz - f.xyz);
        let k = smoothstep(p.lo, p.hi, max(d.x, max(d.y, d.z)));
        v = mix(f, v, k);
    }
    dst[px] = vec4<S>(v);
}
