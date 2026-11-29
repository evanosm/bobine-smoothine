# Smoothine

Plugin maison de [Bobine](https://genez.app/bobine) : ajoute à un clip vidéo un flou de bougé réaliste, guidé
par le mouvement de chaque pixel, pour les edits, le jeu vidéo et le motion design. Le calcul tourne sur le GPU
de la machine, sans réseau, ou, si tu le choisis, dans le cloud de Bobine contre des crédits (voir plus bas). Le
résultat est un nouveau média, proposé avant d'être appliqué ; l'original reste dans le projet.

Licence MIT. Gratuit. Bobine 0.7.1 ou plus, SDK 0.8.1 (`media.frames` avec `every_frame`, `media.encode`,
`ReplaceClipMedia` ; panneau : `selection`, `media.thumbnail`, `plugin.post`, `native.stop` ; rendu dans le cloud :
`cloud.render`, permission `cloud:render`). Le nombre d'images passé à `media.encode.begin` (`frames`) fait refuser
d'emblée un rendu sans place sur le disque.

Conception, méthode retenue et limites : [`docs/conception.md`](docs/conception.md).

## Ce que voit l'utilisateur

Une commande, **Ajouter un flou de bougé**, dans le menu du clip et le menu Plugins : elle prend le clip vidéo
sélectionné, sinon celui sous la tête de lecture, avec les réglages de « Mes extensions » (flou `léger`,
`cinéma` ou `edit` ; qualité `rapide` ou `fine`).

**Panneau Smoothine** (onglet de la bibliothèque) : il agit sur le clip vidéo sélectionné ; sans sélection, il
affiche « Sélectionner un clip ». De haut en bas : l'image du clip sous la tête de lecture, son nom et ses
faits ; trois préréglages (Léger 90°, Cinéma 180°, Edit 360°) ; l'obturateur (curseur de 15° à 720°) ; la
qualité (Rapide, Fine) ; le nombre d'images et le temps mesuré sur le GPU ; le bouton « Ajouter le flou ». Pas
de texte d'aide permanent : la seule remarque possible dit que l'obturateur a été plafonné (clip très
accéléré).

L'angle se rapporte aux images de la séquence et suit la vitesse du clip : à 180°, un clip accéléré ×2 a une
traînée deux fois plus longue, comme une caméra qui aurait filmé ce mouvement plus rapide. Plafond : quatre
images du média.

Le rendu part dans la logique du plugin (`bobine.post`) et continue si le panneau se ferme. Sa carte « En
cours », en haut du panneau même sans sélection, montre le clip, la progression, le temps restant et le bouton
Annuler (le rendu s'arrête à l'étape suivante, le calcul natif tout de suite par `native.stop`, le fichier
partiel est supprimé). À la fin, une proposition « Remplacer le média du clip » : Appliquer ou Annuler. Disque
plein : refus avant de commencer (`disk_full` de `media.encode.begin`), avec la place nécessaire.

## Rendu dans le cloud

Sous « Ajouter le flou », le panneau propose **Rendre dans le cloud**, avec la durée et le prix annoncés avant de
lancer, à côté du temps mesuré sur la machine : « Sur cette machine : environ 2 h 10 » puis « Dans le cloud : environ
6 min, 150 crédits ». Le cloud n'est mis en avant que si le rendu local dépasse 3 minutes ou si la machine n'a qu'un
GPU logiciel (WARP, lavapipe) ; sinon il reste un second choix discret. Les commandes de menu rendent toujours sur la
machine.

- **Ce qui part** : la partie du clip utilisée (Bobine recopie la plage sans la réencoder) et les réglages du flou
  (obturateur en secondes du média, qualité). Le projet, les autres médias et le jeton du compte restent sur la
  machine : le plugin ne voit jamais le jeton.
- **Prix** : en crédits du compte Bobine, annoncé avant le rendu et débité tel quel. Repère pour une minute de rush
  1080p à 30 im./s : 60 crédits en Rapide, 100 en Fine, proportionnel aux pixels et à la cadence, 5 crédits au moins.
  Le rendu cloud demande une offre payante (Starter ou plus).
- **Effacement** : le clip envoyé et le résultat sont effacés des serveurs sous 24 h. Détails :
  [genez.app/confidentialite](https://genez.app/confidentialite).
- **Échec ou annulation** : un échec rend les crédits (le message le dit). Annuler pendant l'envoi du clip est gratuit ;
  dès qu'une machine de calcul est demandée (file d'attente ou calcul), annuler débite un minimum (`min_credits` de
  l'estimation, 3 crédits sinon) et le panneau le fait confirmer. Après une annulation, « Rendre dans le cloud »
  attend 30 s.
- **Attente d'une machine** : en file, la carte « En cours » affiche « En attente d'une machine de calcul… » et le temps
  écoulé ; après 2 min, « Rendre sur ma machine à la place » annule la tâche (coût confirmé) et lance le même rendu en
  local. Sans machine libre après 10 min, le serveur abandonne (`no_capacity`, rien n'est débité) et le panneau propose
  « Rendre sur ma machine ».
- **Accord** : il se donne une fois, à la création du compte. Un compte sans accord voit « Accepte les conditions dans
  ton compte pour rendre dans le cloud. » (refus `consent` de l'estimation ou `consent_required` de `start`).

Le rendu cloud suit le même chemin que le local : il part de la logique du plugin (`bobine.post`) et continue si le
panneau se ferme. La carte « En cours » montre la phase (envoi du clip, file d'attente, calcul, téléchargement,
import), la progression, le temps restant annoncé par Bobine et le bouton Annuler (`cloud.render.cancel`). À la fin,
la même proposition « Remplacer le média du clip ». Refus montrés sous le bouton : compte non connecté, crédits
insuffisants, clip trop long (10 min) ou trop large (4096 px), offre Gratuite (le cloud demande Starter ou plus),
hors ligne, compte sans accord, trop de rendus ou d'annulations cette heure-ci (avec le délai avant de réessayer),
rendu cloud en pause jusqu'au lendemain.

```
panneau                         logique du plugin              Bobine
cloud.render.estimate ─────────────────────────────────────▶  prix, durée, raison d'un refus
post({ type: "cloud" }) ──────▶ cloud.render.start ────────▶  recopie, envoie, suit la tâche
carte « En cours » ◀─ status ◀─ cloud.progress ◀────────────  envoi, file, calcul, téléchargement, import
                                cloud.done { media } ◀──────  média importé
                                project.propose(ReplaceClipMedia)
```

Contrat de l'hôte : `docs/plugins/cloud-gpu.md` §5.1 du dépôt de Bobine. Code : `src/cloud.ts`.

## Comment ça marche

```
plugin (iframe)                         Bobine                          programme natif (Rust, wgpu)
native.call("estimate")  ────────────────────────────────────────────▶  mesure une sous-image sur ce GPU
pour chaque lot (≤ 384 Mo d'images, 12 reprises du précédent) :
  media.frames(every_frame, rgba) ─────▶ frames-<n>.raw/json
  (premier lot) media.encode.begin ────▶ session ProRes, taille des images reçues (côtés pairs)
  native.call("blur") ─────────────────────────────────────────────────▶ smoothine-<n>.raw (RGBA)
  media.encode.append(raw) ────────────▶ encode, supprime raw
media.encode.finish      ──────────────▶ import → { media }
project.propose(ReplaceClipMedia { clip, media, source_in })
```

- Une image floutée par image du média, à la même cadence : la durée et la synchro du son ne bougent pas.
- `blur` reçoit l'obturateur en secondes du média (`angle / 360 × vitesse du clip / cadence de la séquence`)
  et le nombre de sous-images. Hors dernier appel, les dernières images attendent l'appel suivant (leur
  obturateur déborde) ; les 12 images d'avant `first` servent aux sous-images d'avant.
- Appels au programme natif : ~45 s de calcul et 256 Mo écrits au plus chacun (le délai de Bobine est 10 min).

### Programme natif (`worker/`)

Protocole 1 des programmes natifs de Bobine (lignes JSON, `--bobine-worker 1`, seul `BOBINE_WORK_DIR` dans
l'environnement). Méthodes `ping`, `info`, `estimate`, `blur` (détail dans `worker/src/protocol.rs`). Le modèle
est lu dans `models/` du paquet, à côté de `bin/`.

- `shutter.rs` : instants des sous-images (centrés sur l'image), paires qui les encadrent, coupes et bords.
- `rife.rs`, `gpu.rs` et la plupart des shaders viennent de Scaline (RIFE 4.25 en WGSL, vérifié contre
  PyTorch). Différence : l'image est complétée en répétant son bord, pas en noir (sinon des franges sombres
  apparaissent aux bords dans un panoramique).
- `shaders/gather.wgsl` : ajoute une sous-image à l'accumulateur (f32, lumière linéaire), étalée le long du
  mouvement de la paire (flux de RIFE à mi-chemin), l'image source reprise là où rien ne bouge.
- `shaders/develop.wgsl` : mélange sous-images et flou vectoriel, retour en sRGB.

## Mesures

`scripts/bench.sh` fabrique trois plans à 1 920 im./s avec FFmpeg (ensemble de Mandelbrot : détails très fins
et aplats ; mire `testsrc2` pour l'interface), garde une image sur 64 (30 im./s) et prend pour référence la
vraie pose longue : la moyenne, en lumière linéaire, des images rapides pendant l'ouverture. Écart à la
référence en PSNR (dB, plus haut = plus proche), moyenne des images 1 à 10, sur toute l'image et sur les zones
qui bougent. Apple M1 Pro (Metal, f16), le 2026-11-27.

PSNR sur toute l'image, 1280 × 720 (tous les tableaux, zones qui bougent comprises : `bench/RESULTS.md`) :

| Méthode                             | Pan 180° | Pan 360° | Objet 180° | Objet 360° | Rotation 180° | Rotation 360° | s par image |
| ----------------------------------- | -------- | -------- | ---------- | ---------- | ------------- | ------------- | ----------- |
| Aucun flou                          | 16,7     | 16,1     | 34,1       | 31,0       | 20,2          | 18,9          | 0           |
| Flou vectoriel seul                 | 35,4     | 34,8     | 32,6       | 30,9       | 36,3          | 36,2          | 0,2         |
| 8 sous-images seules                | 33,0     | 35,0     | 38,3       | 38,2       | 32,0          | 35,2          | 0,9         |
| 8 sous-images, somme en sRGB        | 25,5     | 25,1     | 37,0       | 35,6       | 28,3          | 28,6          | 0,9         |
| 4 sous-images sans étalement        | 24,8     | 24,9     | 38,0       | 37,1       | 28,3          | 28,6          | 0,5         |
| **Mélange, 4 sous-images (Rapide)** | 34,9     | 36,3     | 36,4       | 35,8       | 34,9          | 36,1          | 0,45        |
| **Mélange, 8 sous-images (Fine)**   | 35,0     | 36,4     | 37,4       | 37,3       | 33,5          | 36,3          | 0,95        |

Ce qu'on en tire :

- Le flou vectoriel seul est le meilleur quand tout bouge d'un bloc, mais **pire que pas de flou** dès qu'un
  objet passe devant le décor (traînée absente, halo) : inutilisable seul.
- Les sous-images seules sont justes aux occultations mais perdent 1 à 4 dB sur les mouvements d'ensemble
  (petites erreurs de RIFE sur les détails fins).
- Le mélange garde le meilleur des deux : moyenne de 36,0 dB sur les six cas (Fine) contre 35,3 (sous-images
  seules) et 34,4 (flou vectoriel seul).
- Sans étalement, 4 sous-images laissent des marches (−10 dB sur le panoramique) ; la somme en sRGB éteint les
  lumières (−7 à −10 dB) : les deux sont gardés.
- 2 sous-images (Rapide envisagé) : 33,9 dB sur l'objet à 180°, sous l'image nette. Rapide = 4.

Temps en 1920 × 1080 (panoramique, 180°, version 1.0.1) : **Rapide 0,68 s par image**, Fine 1,21 s, flou
vectoriel seul 0,32 s. Soit environ 3 min 20 pour 10 s de vidéo à 30 im./s en Rapide, 6 min en Fine. En 1.0 :
0,9 s et 4,5 s ; Fine coûtait quatre fois Rapide parce que chaque calcul de RIFE créait et remettait à zéro ses
tampons : ils sont maintenant repris d'une réserve, et l'image d'avant est relue pendant que le GPU calcule la
suivante (qualité identique au centième de dB). En 1080p, Fine ne gagne rien sur le panoramique. **Rapide est la
qualité par défaut**, Fine sert aux objets rapides devant un décor (+1 dB).

Sous Windows, le programme embarque depuis la 1.0.1 le compilateur de shaders DXC : sans lui, wgpu prenait l'ancien
FXC, sans f16 (tenseurs en f32, deux fois plus de mémoire lue). Aucune mesure sous Windows à ce jour.

Essai écarté (branche `essai/sous-images-flux`) : tirer chaque sous-image du seul calcul de RIFE à mi-chemin de la
paire, sans RIFE par sous-image. Cinq à huit fois plus rapide et juste sur un panoramique, mais le décor qu'un objet
va recouvrir est déjà caché à mi-chemin : objet à 180°, 32,7 dB contre 37,4 (34,1 sans flou). RIFE en demi-échelle :
−1,6 dB sur le panoramique pour un gain faible.

Planches de contrôle dans `bench/controle/` (`<plan>-<angle>.jpg`) : le même détail de l'image 6, de gauche à
droite : image nette, référence, puis les neuf méthodes dans l'ordre de `bench/RESULTS.md`.

Limites de la mesure : plans synthétiques (pas de bruit de capteur ni de compression), un seul GPU, PSNR
seulement (pas de mesure perceptive). Aucun clip réel de jeu ou de téléphone mesuré.

## Modèle

`rife-4.25.safetensors` (11 Mo) : le fichier de Scaline, publié dans la release
[`modeles-1`](https://github.com/evanosm/bobine-scaline/releases/tag/modeles-1) de son dépôt, somme dans
`models/SHA256SUMS`. Origine : [Practical-RIFE](https://github.com/hzwer/Practical-RIFE) 4.25. Licence MIT
(code et poids) ; zone grise du jeu d'entraînement Vimeo-90K notée dans `THIRD_PARTY_NOTICES.md`.

## Développer

```sh
scripts/fetch-models.sh   # modèle (release modeles-1 de Scaline), somme vérifiée
pnpm install              # SDK pris dans ../bobine-plugin-sdk
pnpm lint && pnpm typecheck && pnpm test
cd worker && cargo test   # GPU requis pour les calculs (sautés sinon)
CARGO_TARGET_DIR=/tmp/smoothine-target pnpm build   # package/ : JS, modèle, programme de cette machine
pnpm check                # mêmes règles que Bobine
scripts/bench.sh          # mesures (ffmpeg ; ~15 Go dans bench/work/, hors git)
```

Ne jamais compiler dans `package/` : un `target/` y dépasse les plafonds d'un paquet. Essai dans Bobine : source
« dev » pointant sur `package/` (`extensions.json`), Bobine 0.4.3 ou plus.

CI (`.github/workflows/ci.yml`, à chaque push, Ubuntu seulement) : clippy, tests du programme natif sur
lavapipe, Biome, typecheck, tests du plugin, `bobine-plugin check`. Au tag `v<version>` (`release.yml`) :
programme compilé et testé sur les quatre plateformes, un paquet `.bobine-ext` (< 50 Mo, vérifié) joint à la
release. Publication sur la marketplace : manuelle, compte admin.
