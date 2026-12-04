# Publication de la chaîne P0 → S1 et de la release `starter-9`

À faire par l'humain (action GitHub). La chaîne est linéaire : `main` (= `origin/main`) est l'ancêtre de `feat/s1-mineral`, qui contient dans l'ordre `feat/p0-cadre`, `feat/p1-banc`, `feat/r1-relief`, `feat/r2-sols`, `feat/e1-ecologie` puis S1 et sa clôture. Une avance rapide de `main` suffit, sans commit de fusion.

## 1. Publier la release N2 `starter-9` (avant la fusion)

Le catalogue `starter-9` cite ses 85 fichiers N2 à l'adresse `https://github.com/Michalogene/Terraloom/releases/download/starter-9/<nom>` (D-021, D-035). Tant que la release n'existe pas, un utilisateur sans cache local retombe sur les formes N0.

```powershell
git push origin feat/s1-mineral
```

```powershell
gh release create starter-9 (Get-ChildItem packages/starter-catalog/n2 | ForEach-Object FullName) --target feat/s1-mineral --title "starter-9 — minéral et bois mort (lot S1)" --notes "Fichiers N2 du socle starter-9 : scans CC0 (Poly Haven) normalisés, LOD par meshoptimizer. 85 fichiers, 13,7 Mo, chacun épinglé par son SHA-256 dans packages/starter-catalog/src/files.generated.ts."
```

```powershell
gh release view starter-9 --json assets --jq ".assets | length"
```

La dernière commande doit afficher 85. Ensuite, Claude peut vérifier chaque fichier publié contre son SHA-256 (cache vidé, téléchargement réel).

## 2. Avancer `main`

```powershell
git push origin feat/s1-mineral:main
```

Variante avec une Pull Request (même résultat, historique linéaire si on choisit « Rebase and merge ») :

```powershell
gh pr create --base main --head feat/s1-mineral --title "Lots P0 à S1 : cadre photoréaliste, banc, relief, sols, écologie, minéral et bois mort" --body "Chaîne P0 → S1 (TRACK_CLAUDE.md, décisions D-001 à D-039)."
```

Les branches intermédiaires (`feat/p0-cadre` … `feat/e1-ecologie`) n'ont pas besoin d'être poussées : leurs commits sont dans `feat/s1-mineral`.

## 3. Après

Le lot L1 se poursuit sur `feat/l1-lumiere`, partie de `feat/s1-mineral` : il reste une avance rapide de `main` une fois L1 validé.
