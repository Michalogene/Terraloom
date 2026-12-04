# P0 — Plan de rebasage Blender 4.5.17 LTS

## Constat
- Les artefacts N2 des quatre pilotes de 3C-1 (`boulder_01`, `tree_stump_01`, `dead_tree_trunk`, `shrub_04`) ont été normalisés par **Blender 5.2.3**. L'épinglage est **4.5 LTS** (`ASSET_STANDARD.blenderVersion`, CI 4.5.17), qui est la seule version où le rejeu (porte G2) a un sens.
- Le **chêne** et l'atlas de feuilles ne dépendent pas de Blender : `build-files.ts --tree` passe par le pipeline Python pur du blender-sdk. Ils ne sont pas concernés.
- Seul `build-files.ts --models` lance Blender (`--background --factory-startup --python ingest.py`), via `TERRALOOM_BLENDER`.

## Étapes (lot P1, avec le banc de référence)
1. `TERRALOOM_BLENDER=C:\Users\miche\Tools\blender\blender-4.5.17-windows-x64\blender.exe` ; vérifier `blender --version` = 4.5.17.
2. `build-files.ts --models` deux fois, dans deux dossiers de travail vides ; comparer octet à octet les GLB, imposteurs et vignettes produits (rejeu G2 réel, jamais fait jusqu'ici).
3. Si les deux passes diffèrent : trouver la source de non-déterminisme (ordre des objets, horodatage glTF, `metricsHash`) avant toute publication.
4. Comparer avec les octets 5.2 de `starter-6` :
   - identiques : rien à republier, on consigne « 4.5.17 = 5.2 sur les pilotes » ;
   - différents (attendu) : nouvel index N2, catalogue `starter-7`, et l'ancien `starter-6` reste en ligne pour les projets verrouillés.
5. Consigner la version de Blender dans le rapport de build de chaque artefact N2, s'il n'y figure pas déjà, pour qu'une dérive se voie.
6. `verify:claude` avec `TERRALOOM_BLENDER` et `TERRALOOM_GODOT` ; essai N2 sans jeton contre la release (après publication par l'humain) ; import Godot réel.

## Ce qui reste à l'humain
Publier la release `starter-7` (action externe), puis valider la planche avant/après des quatre pilotes si les octets ont changé.

## Risques
- Le glTF exporté par 4.5 peut différer de 5.2 (normales, tangentes, ordre des attributs) : c'est attendu, pas un bogue.
- `--factory-startup` garantit l'absence d'extensions utilisateur ; garder ce drapeau.
