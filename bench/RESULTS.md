# Mesures de Smoothine

Sortie brute de `scripts/bench.sh` (`worker/examples/bench.rs`), Apple M1 Pro (Metal, stockage f16), le
2026-11-27. Plans fabriqués à 1 920 im./s, vidéo floutée à 30 im./s (une image sur 64), référence = vraie pose
longue (moyenne en lumière linéaire des images rapides pendant l'ouverture). PSNR en dB (plus haut = plus
proche de la référence), moyenne des images 1 à 10. « s par image » : temps de calcul en 1280 × 720.
Méthodes « Mélange » = méthode livrée (seuils par défaut 0,03 et 0,12) ; « seuils bas » = 0,015 et 0,06.

### pan, 180° (33 % de l'image bouge)

| Méthode                            | PSNR image (dB) | PSNR zones qui bougent (dB) | s par image |
| ---------------------------------- | --------------- | --------------------------- | ----------- |
| Aucun flou (image nette)           | 16.69           | 11.49                       | 0           |
| Flou vectoriel seul                | 35.38           | 30.20                       | 0.23        |
| 4 sous-images sans étalement       | 24.80           | 19.61                       | 0.48        |
| 4 sous-images étalées              | 32.67           | 27.49                       | 0.45        |
| 8 sous-images étalées              | 32.99           | 27.82                       | 0.90        |
| 8 sous-images, somme en sRGB       | 25.52           | 20.33                       | 0.90        |
| Mélange, 2 sous-images             | 35.33           | 30.15                       | 0.28        |
| Mélange, 4 sous-images             | 34.91           | 29.73                       | 0.45        |
| Mélange, 8 sous-images             | 35.03           | 29.85                       | 0.88        |
| Mélange, 8 sous-images, seuils bas | 33.62           | 28.44                       | 0.85        |

### pan, 360° (40 % de l'image bouge)

| Méthode                            | PSNR image (dB) | PSNR zones qui bougent (dB) | s par image |
| ---------------------------------- | --------------- | --------------------------- | ----------- |
| Aucun flou (image nette)           | 16.09           | 11.75                       | 0           |
| Flou vectoriel seul                | 34.78           | 30.46                       | 0.21        |
| 4 sous-images sans étalement       | 24.90           | 20.56                       | 0.47        |
| 4 sous-images étalées              | 35.36           | 31.09                       | 0.45        |
| 8 sous-images étalées              | 34.99           | 30.69                       | 0.91        |
| 8 sous-images, somme en sRGB       | 25.09           | 20.76                       | 0.90        |
| Mélange, 2 sous-images             | 35.96           | 31.64                       | 0.27        |
| Mélange, 4 sous-images             | 36.27           | 31.96                       | 0.43        |
| Mélange, 8 sous-images             | 36.37           | 32.06                       | 0.90        |
| Mélange, 8 sous-images, seuils bas | 36.03           | 31.72                       | 0.90        |

### objet, 180° (2 % de l'image bouge)

| Méthode                            | PSNR image (dB) | PSNR zones qui bougent (dB) | s par image |
| ---------------------------------- | --------------- | --------------------------- | ----------- |
| Aucun flou (image nette)           | 34.10           | 17.52                       | 0           |
| Flou vectoriel seul                | 32.64           | 18.51                       | 0.20        |
| 4 sous-images sans étalement       | 38.04           | 22.93                       | 0.49        |
| 4 sous-images étalées              | 37.17           | 23.02                       | 0.44        |
| 8 sous-images étalées              | 38.27           | 23.59                       | 0.86        |
| 8 sous-images, somme en sRGB       | 36.98           | 21.32                       | 0.94        |
| Mélange, 2 sous-images             | 33.85           | 19.68                       | 0.26        |
| Mélange, 4 sous-images             | 36.44           | 22.63                       | 0.47        |
| Mélange, 8 sous-images             | 37.37           | 23.10                       | 0.95        |
| Mélange, 8 sous-images, seuils bas | 38.10           | 23.51                       | 0.92        |

### objet, 360° (6 % de l'image bouge)

| Méthode                            | PSNR image (dB) | PSNR zones qui bougent (dB) | s par image |
| ---------------------------------- | --------------- | --------------------------- | ----------- |
| Aucun flou (image nette)           | 30.96           | 18.75                       | 0           |
| Flou vectoriel seul                | 30.86           | 20.05                       | 0.20        |
| 4 sous-images sans étalement       | 37.08           | 26.01                       | 0.45        |
| 4 sous-images étalées              | 36.35           | 26.45                       | 0.46        |
| 8 sous-images étalées              | 38.23           | 28.11                       | 0.94        |
| 8 sous-images, somme en sRGB       | 35.59           | 24.14                       | 0.93        |
| Mélange, 2 sous-images             | 34.01           | 24.28                       | 0.26        |
| Mélange, 4 sous-images             | 35.76           | 25.99                       | 0.44        |
| Mélange, 8 sous-images             | 37.34           | 27.38                       | 0.96        |
| Mélange, 8 sous-images, seuils bas | 38.07           | 27.97                       | 0.94        |

### rotation, 180° (28 % de l'image bouge)

| Méthode                            | PSNR image (dB) | PSNR zones qui bougent (dB) | s par image |
| ---------------------------------- | --------------- | --------------------------- | ----------- |
| Aucun flou (image nette)           | 20.21           | 14.68                       | 0           |
| Flou vectoriel seul                | 36.31           | 30.83                       | 0.20        |
| 4 sous-images sans étalement       | 28.31           | 22.79                       | 0.47        |
| 4 sous-images étalées              | 32.74           | 27.23                       | 0.45        |
| 8 sous-images étalées              | 32.03           | 26.51                       | 0.92        |
| 8 sous-images, somme en sRGB       | 28.34           | 22.82                       | 1.15        |
| Mélange, 2 sous-images             | 34.25           | 28.74                       | 0.27        |
| Mélange, 4 sous-images             | 34.92           | 29.41                       | 0.50        |
| Mélange, 8 sous-images             | 33.49           | 27.98                       | 0.93        |
| Mélange, 8 sous-images, seuils bas | 32.34           | 26.82                       | 0.94        |

### rotation, 360° (33 % de l'image bouge)

| Méthode                            | PSNR image (dB) | PSNR zones qui bougent (dB) | s par image |
| ---------------------------------- | --------------- | --------------------------- | ----------- |
| Aucun flou (image nette)           | 18.87           | 14.03                       | 0           |
| Flou vectoriel seul                | 36.15           | 31.37                       | 0.22        |
| 4 sous-images sans étalement       | 28.61           | 23.79                       | 0.48        |
| 4 sous-images étalées              | 34.97           | 30.18                       | 0.47        |
| 8 sous-images étalées              | 35.20           | 30.40                       | 0.96        |
| 8 sous-images, somme en sRGB       | 28.62           | 23.80                       | 0.97        |
| Mélange, 2 sous-images             | 35.96           | 31.18                       | 0.29        |
| Mélange, 4 sous-images             | 36.06           | 31.28                       | 0.45        |
| Mélange, 8 sous-images             | 36.25           | 31.47                       | 0.97        |
| Mélange, 8 sous-images, seuils bas | 35.77           | 30.98                       | 0.86        |

En 1920 × 1080 (même panoramique, pour le temps de calcul à la taille d'usage) :

### pan1080, 180° (53 % de l'image bouge)

| Méthode                            | PSNR image (dB) | PSNR zones qui bougent (dB) | s par image |
| ---------------------------------- | --------------- | --------------------------- | ----------- |
| Aucun flou (image nette)           | 14.18           | 11.27                       | 0           |
| Flou vectoriel seul                | 33.63           | 30.73                       | 0.37        |
| 4 sous-images sans étalement       | 22.95           | 20.04                       | 0.90        |
| 4 sous-images étalées              | 30.68           | 27.79                       | 0.82        |
| 8 sous-images étalées              | 30.62           | 27.73                       | 3.71        |
| 8 sous-images, somme en sRGB       | 23.03           | 20.12                       | 3.47        |
| Mélange, 2 sous-images             | 33.24           | 30.33                       | 0.47        |
| Mélange, 4 sous-images             | 33.15           | 30.24                       | 0.92        |
| Mélange, 8 sous-images             | 32.86           | 29.95                       | 4.45        |
| Mélange, 8 sous-images, seuils bas | 31.34           | 28.43                       | 4.98        |

### pan1080, 360° (59 % de l'image bouge)

| Méthode                            | PSNR image (dB) | PSNR zones qui bougent (dB) | s par image |
| ---------------------------------- | --------------- | --------------------------- | ----------- |
| Aucun flou (image nette)           | 13.58           | 11.20                       | 0           |
| Flou vectoriel seul                | 33.63           | 31.26                       | 0.38        |
| 4 sous-images sans étalement       | 22.40           | 20.02                       | 0.81        |
| 4 sous-images étalées              | 33.16           | 30.79                       | 0.80        |
| 8 sous-images étalées              | 32.83           | 30.46                       | 2.80        |
| 8 sous-images, somme en sRGB       | 22.73           | 20.35                       | 3.54        |
| Mélange, 2 sous-images             | 34.15           | 31.78                       | 0.48        |
| Mélange, 4 sous-images             | 34.29           | 31.92                       | 0.84        |
| Mélange, 8 sous-images             | 34.33           | 31.95                       | 3.60        |
| Mélange, 8 sous-images, seuils bas | 34.02           | 31.64                       | 3.68        |
