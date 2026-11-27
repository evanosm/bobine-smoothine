#!/bin/sh
# Mesure de Smoothine sur trois plans synthétiques (FFmpeg), avec une vraie pose longue pour
# référence : chaque plan est fabriqué à 1 920 im./s (un pixel de mouvement au plus d'une image à
# l'autre, sans quoi la référence elle-même aurait des marches), la vidéo à flouter en garde une sur 64
# (30 im./s), la référence moyenne les images rapides pendant l'ouverture de l'obturateur
# (worker/examples/bench.rs). Tableaux sur la sortie standard ; planches de contrôle JPEG dans
# bench/controle/ (suivies par git), plans et fichiers lourds dans bench/work/ (hors git).
#   scripts/bench.sh   trois plans en 1280 × 720, plus le panoramique en 1920 × 1080 (temps)
# Il faut ffmpeg et les modèles (scripts/fetch-models.sh). Sur une machine partagée :
# CARGO_BUILD_JOBS=3.
set -eu
root="$(cd "$(dirname "$0")/.." && pwd)"
work="$root/bench/work"
out="$root/bench/controle"
mkdir -p "$work" "$out"
cd "$work"
W=1280
H=720
N=770
ff() { ffmpeg -hide_banner -loglevel error -y "$@"; }

# Matière : deux vues de l'ensemble de Mandelbrot (détails fins et aplats), une carte de test.
[ -f big.png ] || ff -f lavfi -i "mandelbrot=s=4608x1024:start_x=-0.743643887037151:start_y=0.13182590420533:start_scale=0.0006:outer=normalized_iteration_count:maxiter=2000" -frames:v 1 big.png
[ -f square.png ] || ff -f lavfi -i "mandelbrot=s=1600x1600:start_x=-0.7453:start_y=0.1127:start_scale=0.004:outer=normalized_iteration_count:maxiter=1500" -frames:v 1 square.png
[ -f hud.png ] || ff -f lavfi -i "testsrc2=s=320x240" -frames:v 1 -vf "crop=300:80:10:150" hud.png

# 1. Panoramique rapide : 64 px par image à 30 im./s.
[ -f pan.raw ] || ff -loop 1 -framerate 1920 -i big.png -vf "crop=$W:$H:x='n':y=152" -frames:v $N -f rawvideo -pix_fmt rgba pan.raw
# 2. Objet rapide (80 px par image) sur fond fixe, avec une interface fixe (texte net à garder).
[ -f objet.raw ] || ff -loop 1 -framerate 1920 -i big.png -loop 1 -framerate 1920 -i big.png -loop 1 -framerate 1920 -i hud.png \
  -filter_complex "[0]crop=$W:$H:2600:150[bg];[1]crop=240:240:900:300[obj];[bg][obj]overlay=x='60+1.25*n':y=240[a];[a][2]overlay=20:20" \
  -frames:v $N -f rawvideo -pix_fmt rgba objet.raw
# 3. Rotation : 0,064 rad par image à 30 im./s (environ 45 px par image dans les coins).
[ -f rotation.raw ] || ff -loop 1 -framerate 1920 -i square.png -vf "rotate=a='0.001*n':ow=$W:oh=$H" -frames:v $N -f rawvideo -pix_fmt rgba rotation.raw

# 4. Le panoramique en 1920 × 1080, pour le temps de calcul à la taille d'usage.
[ -f tall.png ] || ff -f lavfi -i "mandelbrot=s=4608x1152:start_x=-0.743643887037151:start_y=0.13182590420533:start_scale=0.0006:outer=normalized_iteration_count:maxiter=2000" -frames:v 1 tall.png
[ -f pan1080.raw ] || ff -loop 1 -framerate 1920 -i tall.png -vf "crop=1920:1080:x='n':y=36" -frames:v $N -f rawvideo -pix_fmt rgba pan1080.raw

cd "$root/worker"
cargo build --release --example bench --quiet
bin="${CARGO_TARGET_DIR:-$root/worker/target}/release/examples/bench"
# Planche : image nette, référence, puis les 9 méthodes de bench.rs, 256 px chacune, 4 px entre.
strip_w=$((11 * 256 + 10 * 4))
for spec in "pan $W $H 880 200" "objet $W $H 700 300" "rotation $W $H 0 560" "pan1080 1920 1080 1300 400"; do
  set -- $spec
  "$bin" "$work" "$1" "$2" "$3" "$4" "$5"
  for angle in 180 360; do
    ff -f rawvideo -pix_fmt rgba -s ${strip_w}x144 -i "$work/$1-$angle.rgba" -frames:v 1 -q:v 3 "$out/$1-$angle.jpg"
  done
done
