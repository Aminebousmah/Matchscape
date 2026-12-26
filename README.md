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

**Sommaire** : [Ce qu'on peut faire](#ce-quon-peut-faire) · [Le problème](#le-problème) · [La méthode](#la-méthode-pas-à-pas) · [Est-ce fidèle ?](#est-ce-fidèle-) · [Fluidité](#pourquoi-cest-fluide) · [Lancer](#lancer) · [Tests](#tests) · [Limites](#limites)

## Ce qu'on peut faire

- **Regarder** la finale entière : temps réglementaire, prolongation et tirs au but, soit 2 h 29 de temps simulé. Les arrêts de jeu passent en accéléré.
- **Changer de caméra** : tribune, pelouse ou vue tactique.
- **Sauter à un but** depuis le menu, ou n'importe où sur la frise.
- **Suivre le match en chiffres** : score, possession, tirs et buts attendus, à jour à chaque instant.
- **Tout voir d'en haut** sur le radar.

| Commande | Effet |
|---|---|
| Espace | Lecture ou pause |
| Flèches gauche et droite | 10 secondes en arrière ou en avant |
| Bouton × | Vitesse : ×0,5, ×1, ×2, ×4 |
| `?t=600` dans l'adresse | Démarrer à la 600e seconde |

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

## La méthode, pas à pas

### Les joueurs

- **Un placement attendu** pour chaque joueur, appris sur le match lui-même : une régression selon la position du ballon et l'équipe en possession.
- **Un suivi multi-cibles.** Chaque silhouette est attribuée au joueur le plus probable, en tenant compte de l'incertitude sur sa position du moment.
- **Un filtre de Kalman suivi d'un lissage de Rauch-Tung-Striebel.** Il cherche la trajectoire la plus probable d'un corps qui a de l'inertie, en utilisant le passé et le futur. Position et vitesse sont continues par construction.

Identifier et placer dépendent l'un de l'autre. Le moteur fait donc deux tours : il attribue les silhouettes, réapprend le placement de chacun, puis recommence. Une observation qui contredit toutes les autres perd du poids. Si un joueur dépasse quand même 9 m/s, soit 32 km/h, les observations autour de ce sprint sont affaiblies jusqu'à ce que la course redevienne humaine.

| Source | Confiance (écart type) |
|---|---:|
| Le joueur touche le ballon ici | 0,8 m |
| Silhouette d'une image 360 | 1,5 m |
| Placement attendu | 22 m |

Le placement attendu ne pèse donc presque rien dès que quelqu'un a vu le joueur.

### Le ballon

Le ballon n'est **pas** lissé : ses changements brutaux de vitesse sont ce qui fait qu'une frappe ressemble à une frappe. Sa trajectoire est une suite de 2 920 points clés, reliés par quatre types de tronçons :

| Tronçon | Comportement |
|---|---|
| **Au sol** | Passe qui roule |
| **En l'air** | Courbe dont la hauteur dépend du temps de vol |
| **Conduit** | Attaché aux pieds du porteur |
| **Arrêté** | Ramené à l'endroit de la reprise |

Aucun ballon ne dépasse 36 m/s. Un but n'est annoncé qu'au moment où le ballon affiché entre dans la cage.

### Le fichier envoyé au navigateur

Une position tous les 0,4 s, arrondie à 2 cm, pour 35 joueurs. Au lieu des positions, le fichier stocke les variations de leurs variations : presque uniquement de petits nombres, que gzip compresse très bien. Le match entier tient en 467 Ko. Le navigateur retrouve le mouvement continu par interpolation cubique.

### Un piège dans les données

Une particularité non documentée : certaines images 360 sont enregistrées dans le repère de l'adversaire. Sans correction, des gardiens se retrouvent dans le mauvais but (`frame_viewpoint`, dans `source.py`).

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

Le match est déjà dans le dépôt : Node.js suffit.

Pour le reconstruire depuis les fichiers publics de StatsBomb, ou en choisir un autre :

```bash
cd pipeline
uv sync
uv run python -m matchscape.export --match 3869685
uv run python -m matchscape.evaluate --block 10
```

Le match choisi doit posséder des images 360. Les tenues de l'Argentine et de la France sont définies à la main ; les autres équipes reçoivent des couleurs par défaut.

## Tests

```bash
cd pipeline
uv run pytest -q
```

```bash
cd web
npm test
```

| Où | Ce qui est vérifié |
|---|---|
| **Pipeline** | Repère et horloge, détection des images 360 inversées, lissage meilleur que les observations brutes, une silhouette par joueur, vitesse du ballon, fichier relu à l'identique |
| **Web** | Aucun saut de joueur ni de ballon, bon score et bons buteurs, ballon dans la cage à chaque but, onze joueurs par équipe, horloge qui ne recule jamais |

À chaque modification, la CI reconstruit aussi le match **depuis les fichiers publics de StatsBomb** et recalcule l'erreur. Le site n'est publié que si les tests passent.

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
