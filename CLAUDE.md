# Matchscape

Un match réel, rejoué en 3D dans le navigateur, sans coupure.

- `pipeline/` (Python) : StatsBomb Open Data vers `web/public/match/`. Lancer depuis ce dossier :
  `uv run python -m matchscape.export`
- `web/` (TypeScript, three.js, React) : `npm run dev`, `npm test`, `npm run build`

## Règles

- **Le match est une fonction du temps.** Aucune découpe en séquences : c'est ce qui causait les saccades de la v1.
- **La boucle de rendu ne passe jamais par React.** L'interface reçoit un résumé quatre fois par seconde.
- **Rien de nouveau ne doit apparaître pour la première fois en plein match** : ce qui sera dessiné l'est d'abord
  pendant le chauffage (`Engine.start`), sinon la première apparition coûte une image.
- `at_feet` (pipeline/matchscape/ball.py) et `feet` (web/src/engine/replay.ts) sont la même formule.
- Ne jamais présenter le mouvement comme celui du vrai match : c'est une estimation, et son erreur est mesurée
  dans `pipeline/reports/`.
- Commentaires du code en anglais, documentation en français, commits conventionnels.

La v1 (match fictif, moteur heuristique) reste sur le tag `v1`.
