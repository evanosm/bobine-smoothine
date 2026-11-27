# Smoothine : note de conception

Lot 0.5-B de Bobine (2026-11-27). Demande de l'utilisateur : « Motion blur comme Topaz ».

## Ce que Topaz fait vraiment

Vérifié le 2026-11-27 sur la documentation de Topaz et son forum :

- Le « motion blur » de Topaz Video est un **retrait** de flou : le filtre Motion Deblur, modèle **Themis**
  (Themis 2 dans l'API), apparu en 3.1. Il vise le flou des mouvements de caméra (panoramique, rotation,
  zoom), s'appuie sur plusieurs images voisines et se combine avec la stabilisation.
- Topaz n'**ajoute** pas de flou de bougé. C'est une demande de ses utilisateurs depuis 2021 (fil « Feature
  Request: Motion Blur », sans réponse de l'éditeur) ; le contournement cité : ralentir ×16 avec les images
  intermédiaires puis mélanger les images, à la main, dans un autre logiciel.
- Les modèles d'images intermédiaires (Apollo, Chronos, Aion) n'ont aucun réglage de flou.

Hypothèse retenue : **ajouter** un flou réaliste guidé par le mouvement, au niveau de qualité de Topaz,
c'est-à-dire en faisant automatiquement et mieux ce que ses utilisateurs font à la main. Le retrait de flou
(façon Themis) est prévu comme second mode, sans code (plus bas).

## Méthode retenue : sous-images RIFE et flou vectoriel, mélangés pixel par pixel

Une caméra garde l'obturateur ouvert une part de chaque image (180° : la moitié) ; ce qui bouge pendant ce
temps laisse une traînée. Smoothine refait cette pose longue :

1. **Sous-images** : pour chaque image, `n` instants répartis sur l'ouverture, centrés sur l'image (l'image
   floutée reste alignée sur l'original). Chacun est calculé par RIFE 4.25 entre les deux images qui
   l'encadrent (déjà dans Scaline, MIT). Les occultations (un objet passe devant le décor) sont justes, car
   RIFE sait ce qui apparaît et disparaît.
2. **Étalement** : chaque sous-image est étalée le long du mouvement sur sa part de l'ouverture : plus de
   marches entre deux sous-images, même avec peu d'entre elles.
3. **Mouvement fiable** : le flux de RIFE près des images sources (t proche de 0 ou 1) ne mesure pas le
   mouvement (le masque ne prend qu'une image ; mesuré : 0,06 px au lieu de 16 sur un carré qui bouge). Le
   mouvement de chaque paire d'images vient donc d'un calcul de RIFE à mi-chemin, une fois par paire, lu là où
   se trouve le contenu du pixel.
4. **Flou vectoriel** de l'image source le long de ce mouvement, une moitié d'obturateur de chaque côté :
   plus fidèle que les sous-images quand tout bouge d'un bloc (panoramique, rotation), car l'image nette n'a
   pas les petites erreurs de RIFE ; faux aux occultations.
5. **Mélange** : là où le flou vectoriel et les sous-images s'accordent, le flou vectoriel ; là où ils
   s'écartent (un objet en recouvre un autre), les sous-images.
6. **Lumière linéaire** : la somme se fait sur la lumière (sRGB décodé), comme un capteur : les lumières
   vives laissent des traînées lumineuses au lieu de s'éteindre.
7. **Immobile** : là où rien ne bouge (moins d'un demi-pixel entre deux images), l'image source est reprise
   telle quelle : un décor fixe ou l'interface d'un jeu restent nets.
8. Comme Scaline : coupes respectées (rien de mélangé d'un plan à l'autre), images répétées des
   enregistrements de jeu écartées, instants réels (cadence variable).

Pourquoi ce choix : voir « Mesures » du README (planches dans `bench/controle/`). En bref, les sous-images
seules perdent 1 à 4 dB sur les mouvements d'ensemble, le flou vectoriel seul est pire que pas de flou sur un
objet qui passe devant le décor ; le mélange garde le meilleur des deux.

Écartés :

- **Fondu d'images voisines** (l'effet « motion blur » de beaucoup d'applis) : à 180° la fenêtre ne
  contient que l'image elle-même, et au-delà il dédouble les objets au lieu de les étaler.
- **Flou vectoriel seul** (façon ReelSmart Motion Blur) : rapide, mais halos et traînées absentes aux
  occultations (mesure ci-dessus).
- **Modèle dédié** (réseaux de synthèse de flou appris) : aucun modèle à poids libres et licence
  commerciale trouvé ; RIFE est déjà dans le paquet de Scaline, vérifié contre PyTorch.

## Réglages

- **Préréglages** : Léger (90°), Cinéma (180°, le flou d'un film), Edit (360°, la traînée des edits).
- **Obturateur** : de 15° à 720° au pas de 15°. L'angle se rapporte aux images de la **séquence** et suit la
  vitesse du clip : un clip accéléré ×2 bouge deux fois plus à l'écran, sa traînée double. Plafonné à quatre
  images du média (au-delà, les lots n'en transmettent pas assez) ; le panneau le dit.
- **Qualité** : Rapide (par défaut, 4 sous-images par demi-image d'obturateur, 0,9 s par image en 1080p sur
  M1 Pro) ou Fine (8, 4,5 s, +1 dB sur un objet rapide devant un décor). Le nombre suit la longueur de
  l'obturateur pour garder le même écart entre deux sous-images.

## Limites

- Une image floutée a besoin de ses voisines : la première et la dernière du média ne sont floutées que
  d'un côté.
- Le flou suit le mouvement entre deux images : une trajectoire très courbe sur une image (hélice, roue)
  est rendue en ligne droite par morceaux.
- RIFE voit mal les mouvements de plus de ~150 px par image en 1080p : la traînée y devient approximative.
- Images reçues réduites à 1920 de côté (plafond de `media.frames`) : un clip 4K est rendu en 1080p.
- Le rendu remplace le média du clip : modifier la vitesse du clip ensuite ne met pas le flou à jour (il
  faut le relancer).

## Licences vérifiées

- RIFE 4.25 (Practical-RIFE, hzwer) : code MIT, poids « sous la même licence » d'après le README du projet.
  Même fichier que Scaline (`rife-4.25.safetensors`, somme dans `models/SHA256SUMS`). Zone grise : Vimeo-90K,
  jeu d'entraînement sans licence publiée.
- Bibliothèques Rust : toutes permissives (`THIRD_PARTY_NOTICES.md`, liste tirée de `Cargo.lock`).
- Plans de test : fabriqués par FFmpeg (ensemble de Mandelbrot, mire `testsrc2`), sans droits de tiers.

## Second mode, non codé : retirer un flou (façon Themis)

Ce que Topaz appelle « motion blur ». Piste : déconvolution guidée par le même flux (le noyau de flou d'un
pixel est le segment de son mouvement pendant l'ouverture), sur plusieurs images voisines, ou un réseau de
défloutage vidéo. Les licences des poids de ces réseaux n'ont pas été vérifiées dans ce lot : à faire une par
une avant tout code, comme pour Scaline. À proposer à l'utilisateur comme lot à part.
