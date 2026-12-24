# Matchscape

**La finale de la Coupe du monde 2022, rejouée en 3D dans le navigateur, du coup d'envoi au dernier tir au but, sans une seule coupure. Le mouvement est reconstruit à partir de données réelles.**

![Python](https://img.shields.io/badge/Python-NumPy%20%2B%20SciPy-3776AB?logo=python&logoColor=white)
![Three.js](https://img.shields.io/badge/three.js-WebGL%202-000000?logo=three.js)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)
![React](https://img.shields.io/badge/React-18-61DAFB?logo=react&logoColor=black)
[![CI](https://github.com/Aminebousmah/Matchscape/actions/workflows/ci.yml/badge.svg)](https://github.com/Aminebousmah/Matchscape/actions/workflows/ci.yml)

**[Voir le match](https://aminebousmah.github.io/Matchscape/)**

![L'action du deuxième but argentin](docs/images/but-di-maria.png)

> **C'est une reconstitution, pas une retransmission.** Buts, passes, tirs, remplacements et cartons sont réels. La position des joueurs entre deux observations est estimée, et l'erreur de cette estimation est mesurée plus bas.

## Le problème

[StatsBomb Open Data](https://github.com/statsbomb/open-data) décrit chaque action d'un match : qui, où, quand. Une partie des actions est accompagnée d'une « image 360 », la position des joueurs visibles à cet instant. Mais ces silhouettes sont **anonymes**, il en manque souvent, et rien n'existe entre deux images.

Pour en faire un match continu, il faut répondre à deux questions : **qui est qui**, et **par où est-il passé**.

```mermaid
flowchart LR
    A["Événements<br/>qui, où, quand"] --> C
    B["Images 360<br/>positions anonymes"] --> C["Identification<br/>affectation hongroise,<br/>distance de Mahalanobis"]
    P["Placement appris<br/>régression ridge<br/>par joueur"] --> C
    C --> D["Trajectoires<br/>Kalman + lissage RTS"]
    D --> C
    D --> E["Ballon<br/>roulé, en l'air, conduit"]
    E --> F["Binaire continu<br/>467 Ko"]
    F --> G["Rendu three.js"]
```

- **Un placement attendu** pour chaque joueur, appris sur le match lui-même : une régression selon la position du ballon et l'équipe en possession.
- **Un suivi multi-cibles.** Chaque silhouette est attribuée au joueur le plus probable, en tenant compte de l'incertitude sur sa position du moment.
- **Un filtre de Kalman suivi d'un lissage de Rauch-Tung-Striebel.** Il cherche la trajectoire la plus probable d'un corps qui a de l'inertie, en utilisant le passé et le futur. Position et vitesse sont continues par construction.

Au passage, une particularité non documentée des données : certaines images 360 sont enregistrées dans le repère de l'adversaire. Sans correction, des gardiens se retrouvent dans le mauvais but (`frame_viewpoint`, dans `source.py`).

## Est-ce fidèle ?

15 % des images 360 sont cachées au moteur, puis comparées à ce qu'il a deviné.

| Écart avec la vraie position | Médiane | 90 % des cas sous |
|---|---:|---:|
| **Image isolée cachée** | **2,67 m** | 6,76 m |
| Bloc de 10 secondes caché | 4,99 m | 11,36 m |
| Simple schéma tactique, sans suivi | 9,01 m | 20,38 m |

Pour situer : deux vraies images prises à moins d'une seconde d'intervalle diffèrent déjà de 2,46 m en médiane. L'erreur est calculée après appariement des silhouettes, puisqu'elles sont anonymes : elle est donc un peu optimiste, de la même façon pour toutes les lignes du tableau.

## Pourquoi c'est fluide

La première version saccadait. Mesures faites sur le même PC (AMD Vega intégrée, 1280 × 720, Chrome), pendant 15 secondes :

| | Avant | Maintenant |
|---|---:|---:|
| Images par seconde | 21,5 | **58,7** |
| Durée médiane d'une image | 49,8 ms | **16,6 ms** |
| 99e centile | 67,3 ms | **17 ms** |
| Images de plus de 33 ms | 73 % | **0,2 %** |
| Triangles par image | environ 3 millions | 156 000 |

L'écran étant à 60 Hz, 16,6 ms est le meilleur résultat possible. Ce qui a changé :

1. **Le match est une fonction du temps.** L'ancienne version enchaînait 317 séquences, et chaque raccord cassait la vitesse des joueurs. Ici on demande « où est tout le monde à l'instant t ? », pour n'importe quel t.
2. **Les 22 joueurs tiennent en deux appels de dessin.** Maillage réduit de 41 093 à 3 532 triangles, animations précalculées, déformation sur la carte graphique.
3. **Les allures se mélangent en continu.** Marche, course et sprint partagent la même foulée et sont dosés selon la vitesse : pas de transition, donc pas d'à-coup.
4. **La boucle de rendu ne passe jamais par React.**
5. **Le coup d'envoi attend.** Tout ce qui sera affiché est dessiné une première fois derrière l'écran de chargement.
6. **Les arrêts de jeu sont accélérés en douceur**, pas coupés.

Les tests parcourent le match entier image par image, à 60 images par seconde, et échouent si un joueur ou le ballon fait un saut.

## Lancer

```bash
cd web
npm install
npm run dev
```

Espace : pause. Flèches : 10 secondes en avant ou en arrière. Le match est déjà dans le dépôt. Pour le reconstruire depuis les fichiers publics de StatsBomb, ou en choisir un autre :

```bash
cd pipeline
uv sync
uv run python -m matchscape.export --match 3869685
uv run python -m matchscape.evaluate --block 10
```

Le match choisi doit posséder des images 360. Les tenues de l'Argentine et de la France sont définies à la main ; les autres équipes reçoivent des couleurs par défaut.

## Structure

```
pipeline/matchscape/
  source.py      lecture StatsBomb, repère et horloge uniques
  tracks.py      identification des silhouettes, trajectoires
  smoother.py    Kalman et Rauch-Tung-Striebel vectorisés
  ball.py        trajectoire du ballon, touche par touche
  export.py      binaire compact pour le navigateur
  evaluate.py    mesure de l'erreur sur des images cachées
web/src/engine/  horloge, interpolation, animation, joueurs, stade, caméra
web/src/ui/      score, frise, statistiques, radar
web/tools/       préparation du modèle de joueur
```

## Limites

- **Un seul match est publié et a été testé.** Un autre match avec images 360 devrait passer, je ne l'ai pas vérifié.
- **Les duels sont approximatifs.** Avec 2,67 m d'erreur médiane, deux joueurs au contact peuvent apparaître un peu écartés, ou se chevaucher.
- **Pas de corps à corps.** Les gestes viennent d'une bibliothèque d'animations : ils sont joués au bon moment, pas copiés sur ceux des vrais joueurs. Tous les joueurs ont le même visage.
- **La mi-temps dure 28 secondes**, le temps de changer de côté.
- **Fluidité mesurée sur un seul PC.** Sur une machine plus lente, la définition baisse automatiquement avant la cadence.

La première version, avec son match fictif et son moteur heuristique, reste disponible sur le [tag `v1`](https://github.com/Aminebousmah/Matchscape/tree/v1).

## Crédits

Données : [StatsBomb Open Data](https://github.com/statsbomb/open-data). Animations : [Mixamo](https://www.mixamo.com/).
