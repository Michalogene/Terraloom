# Lot E1 — Écologie

Branche `feat/e1-ecologie` (partie de `feat/r2-sols`). Contrats 2.5.0, solveur 0.6.0, socle `starter-8`. Décisions D-027 à D-031 de `TRACK_CLAUDE.md`.

## 1. Ce qui change

Avant E1, une couche de dispersion tirait ses individus par bruit bleu (disque de Poisson à rayon variable), modulé par un bruit de bosquets. Chêne et bouleau se partageaient une seule couche « canopée » et étaient choisis au hasard. Aucune espèce n'était liée à son milieu, et le semis était régulier à petite échelle et plat au-delà.

Depuis E1, une couche peut déclarer l'**écologie d'une espèce** (`ScatterLayer.ecology`, contrats 2.5.0, champ facultatif) :

| Champ | Sens |
|---|---|
| `stratum` | `canopy` ou `shrub` : les espèces d'une même strate d'un biome sont résolues **ensemble** |
| `niche.moisture`, `niche.slopeDeg`, `niche.light`, `niche.altitude` | optimum et tolérance par facteur (cloche `(1 − t²)²`), ou `null` si le facteur est indifférent |
| `shadeTolerance` | 0..1 : rapprochement permis d'un voisin plus vigoureux, croissance en pleine lumière |
| `dispersal.meanM`, `dispersal.longShare` | distance moyenne des graines au semencier, part dispersée au loin |

Un biome peut aussi déclarer ses **trouées** (`BiomeRule.stand` : `gapShare`, `gapRadiusM`).

Une couche sans `ecology` garde exactement l'ancien tirage : l'empreinte du monde de banc reste identique à l'octet tant que le catalogue n'en déclare pas (vérifié : `420bc1a06fd1`).

## 2. Le modèle (`world-solver/src/stages/ecology.ts`, `scatter.ts`)

**Le milieu** est calculé sur une grille de 4 m :

- **humidité** : la moitié vient de l'humidité du climat local (biomes), l'autre de l'indice topographique d'humidité (TWI, ramené de 6–13 à 0–1) ;
- **pente** ;
- **altitude relative** : moitié position dans la carte, moitié position topographique (écart à la moyenne sur ≈ 100 m) ;
- **exposition** : éclairement direct d'un soleil de saison de végétation (midi, déclinaison + 12°) sur le versant, plus un tiers de diffus.

**Le peuplement P** vaut 0 dans plusieurs cas :

- dans les trouées : modèle booléen de disques aux bords irréguliers, de couverture `gapShare` ;
- dans les clairières du blueprint (`terrain.features` de genre `clearing`) ;
- sur la roche à nu ;
- au bord de l'eau ;
- le long des chaussées (3 → 12 m) ;
- dans les agglomérations, où il descend à 0,2.

**La lumière** dépend de la strate :

- canopée : exposition × (1 − 0,75 × P lissé sur 16 m). Il fait sombre sous la futaie et clair en lisière ;
- strate arbustive : exposition × (1 − 0,75 × ombre des houppiers réellement posés).

**La densité d'une espèce** vaut la densité de sa couche × P (canopée seulement) × son aptitude de niche.

**Recrutement et compétition**, pour chaque strate d'un biome :

1. Les semenciers sont tirés en proportion de la densité (cellules de 8 m, 3 semis par individu attendu, 6 semis par semencier).
2. Les semis tombent autour du semencier selon une gaussienne (somme de 4 uniformes), d'écart σ = `meanM` / √(π/2). Ils s'établissent avec une probabilité min(1, ρ(arrivée) / ρ(semencier)).
3. Une part `longShare` des semis tombe au hasard dans la cellule.
4. La vigueur d'un semis vaut aptitude × croissance × (0,6 + 0,4 u). La croissance, 1 + (1 − tolérance) × (L − ½) × 1,5, favorise les pionnières en pleine lumière.
5. Toutes les espèces de la strate s'installent ensemble, des plus vigoureuses aux moins vigoureuses (Matérn III ordonné). Chaque individu garde le noyau dur habituel : rayon √(κ/ρ_total), au moins l'espacement de l'espèce à sa taille, réduit de 30 % × tolérance à l'ombre face à un voisin déjà installé.
6. La taille d'un individu vaut ¼ de son aptitude et ¾ de hasard. Elle est bornée par `scaleRange`.
7. Pose, évitements, index d'occupation, lacet et teinte : même code que l'ancien tirage (`commit`).

Les agrégats naissent de la dispersion, la régularité fine de la compétition et la répartition de la niche. Les lisières viennent de la lumière : les pionnières et le manteau arbustif s'installent là où le couvert s'ouvre.

## 3. Le socle : forêt tempérée

| Espèce (tags) | Strate | Humidité | Pente | Lumière | Altitude | Tolérance à l'ombre | Dispersion |
|---|---|---|---|---|---|---|---|
| chêne (`tree`, `oak`) | canopée | 0,55 ± 0,5 | 6° ± 32 | 0,3 ± 0,75 | 0,35 ± 0,75 | 0,45 | 14 m, 4 % |
| bouleau (`tree`, `birch`) | canopée | 0,75 ± 0,6 | 10° ± 34 | 0,65 ± 0,6 | — | 0,1 | 35 m, 15 % |
| noisetier (`bush`, `hazel`) | arbustive | 0,55 ± 0,5 | 8° ± 34 | 0,6 ± 0,45 | — | 0,5 | 8 m, 5 % |
| buisson d'ombre (`bush`, `shade`) | arbustive | 0,6 ± 0,5 | 10° ± 34 | 0,2 ± 0,4 | — | 0,85 | 6 m, 4 % |

Les trouées couvrent 12 % de la surface, avec des rayons de 9 à 26 m. Les espèces sont sélectionnées par tags : un chêne publié plus tard rejoint l'espèce au lieu d'être écarté par le socle. Les autres biomes ne changent pas.

## 4. Les critères (§0.1) et leurs seuils (D-027)

Le dépôt ne contient aucun relevé de tiges réel distribuable. Les seuils viennent donc de la théorie des semis de points et de la littérature, et restent révisables si l'humain fournit un relevé.

Les critères suivants s'appliquent à chaque espèce de 30 individus au moins, sur les terres analysées : hors eau et rive, hameau, chaussées et bord de carte.

- **Clark-Evans R** (correction de Donnelly), de 0,5 à 1,6 pour les arbres. Repères : 1 au hasard, 2,0 en grille carrée, 2,15 en réseau hexagonal. Les peuplements naturels publiés vont d'environ 0,5 à 1,6 (le pin d'Alep le plus régulier est à 1,6).
- **Pas uniforme** : g(r) dépasse 1,15 quelque part entre 12 et 40 m pour les arbres, ce qui signale des agrégats au-delà de la distance d'inhibition. Un bruit bleu reste à g ≈ 1, comme le montre la mesure de départ.
- **Pas de grille** : le vecteur moyen des orientations des plus proches voisins en 4θ et en 6θ reste sous max(0,1 ; √(13,8 / n)). Le second terme est la valeur critique de Rayleigh à p = 10⁻⁶. Une grille donne plus de 0,8.
- **Clairières** : les trouées (cellules à plus de 10 m de tout tronc, sur les terres boisables, de pente ≤ 34° et de roche < ½) couvrent 5 à 35 % de la surface, avec au moins 3 clairières de 400 m². Repère : 17,7 % dans une vieille chênaie-hêtraie de l'Ohio, mesurés selon la méthode de Runkle.
- **Espèce ↔ milieu** : Mann-Whitney entre le milieu aux pieds de l'espèce et le milieu disponible, avec |z| ≥ 3,29 (p < 0,001) et |AUC − ½| ≥ 0,06 sur au moins un axe. Deux espèces d'une même strate dont les optimums déclarés diffèrent nettement doivent avoir leurs médianes mesurées dans le même ordre.

Le milieu est mesuré **sur le monde exporté**, indépendamment des champs internes du solveur :

- humidité : masque `wetness` (TWI) du `.tlw` ;
- pente : masque `slope` ;
- altitude : hauteurs ;
- lumière : part d'un disque de 10 m hors de tout houppier (le sien exclu) × exposition.

Ces critères sont vérifiés à chaque `verify` (`agent/test/bench.test.ts`). La commande `npm --prefix packages run --silent ecology` rend le rapport, `-- --map <png>` la carte.

## 5. Mesures sur le banc

| | Départ (solveur 0.5.0, R2) | E1 (solveur 0.6.0) |
|---|---|---|
| Arbres | 11 084 (chêne 5 482, bouleau 5 602, au hasard) | 7 756 (chêne 7 227, bouleau 529) |
| R chêne / bouleau | 1,16 / 1,16 | 1,16 / 0,85 |
| g max (12–40 m) chêne / bouleau | 1,10 / 1,10 (plat) | 1,46 / 2,27 |
| Espèce ↔ milieu | aucune (|z| ≤ 2,4 partout) | toutes : le bouleau humide, bas et en lumière (z +8,1, −8,1, +8,6) ; le buisson d'ombre sombre (z −29,5) ; le chêne sur faible pente (z −20,1) ; le noisetier sur faible pente et en demi-ombre |
| Trouées, clairières | 8,4 % (une seule zone de 7 ha dominante) | 14,2 %, 63 clairières ≥ 400 m² |

La carte des espèces est `carte-especes.jpg` : chêne en vert, bouleau en jaune, noisetier en orange, buisson d'ombre en violet. Le banc Godot complet est dans `mesures-E1.json`.

**Banc Godot**, deux passages concordants à ± 1 %. Monde `2ea9678b8e63`, 0 erreur Godot.

| # | Prise de vue | GPU moyen | 99e c. | Primitives |
|---|---|---|---|---|
| 1 | Clairière à midi | 22,8 ms | 24,9 ms | 64,7 M |
| 2 | Sous-bois à contre-jour | 23,1 ms | 24,3 ms | 63,3 M |
| 3 | Lisière le matin | 23,2 ms | 24,0 ms | 69,6 M |
| 4 | Sol rasant | 9,9 ms | 10,3 ms | 22,9 M |
| 5 | Éboulis | 13,1 ms | 13,6 ms | 32,0 M |
| 6 | Berge | 24,2 ms | 24,9 ms | 71,6 M |
| 7 | Crête-vallée | 19,5 ms | 20,2 ms | 51,8 M |
| 8 | Aérienne | 14,3 ms | 14,7 ms | 16,7 M |

Les 99e centiles sont tous sous 25 ms. Cinq moyennes sur huit dépassent 16,6 ms (pire 24,2 ms, contre 23,1 ms en R2), toujours à cause de la végétation : c'est l'objet de T1 (imposteurs, LOD, cuisson en cartes). La répétition du sol reste au seuil : 0,056 en rasante, 0,124 en aérienne.

Le solveur entier n'est pas plus lent : la dispersion écologique prend 1,7 à 2,5 s, contre ≈ 3,1 s pour l'ancien tirage, sur une machine bruitée.

## 6. Prises de vue 1 à 4 (D-017 revue, D-030)

La lisière (3) doit désormais être à au moins 80 m de l'œil de la clairière (1). C'est vérifié par `checkShots`. Nouvelle option : `bench -- --pick-only 1,2,3`.

- **1. Clairière** : elle tombe dans la clairière du blueprint, au sud-ouest.
- **2. Sous-bois** : le cœur de la chênaie.
- **3. Lisière** : à l'ouest de la vallée, loin de la clairière.
- **4. Sol rasant** : rechoisie aussi, car un buisson occupait le premier plan de l'ancien cadrage (validé en R2). Elle est choisie par la même règle, et sa répétition reste à 0,056.

Ces quatre prises sont dans `captures/`. La prise 6, inchangée, sert de comparaison.

## 7. Limites connues

- Le bouleau et le noisetier n'ont pas encore de maillage : Godot les montre par leur forme provisoire (ballons), très visibles en lisière. Les vraies formes arrivent en T1 (bouleau) et en S2 (buissons). E1 ne règle que leur **répartition**.
- Tous les chênes partagent un seul modèle. Seule l'échelle varie (0,75 à 1,3), ce qui garde un air de verger en sous-bois : T1 apportera des silhouettes variées.
- Le bouleau ne fait que 7 % des arbres. C'est cohérent avec une chênaie où il est confiné aux lisières, trouées et rives, mais en deçà d'une « chênaie mêlée de bouleaux » au sens fort.
- Le stade du peuplement (âge, mortalité, bois mort) n'est pas modélisé. Le bois mort viendra en S1, et pourra suivre la mortalité des trouées.
