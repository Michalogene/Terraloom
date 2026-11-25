# @terraloom/agent

Cœur local de Terraloom pour l'IA de code du développeur. **Une bibliothèque** (`createTerraloom`), deux façades :
le CLI (ici) et le serveur MCP (étape 1B). Aucun modèle appelé, aucune clé, aucune télémétrie, aucune base de données.

## CLI

Depuis le dépôt (les chemins sont relatifs au dossier d'où npm est lancé) :

```
npm --prefix packages run --silent terraloom -- <commande>
```

| Commande | Rôle |
|---|---|
| `search [mots…] [--kind] [--category] [--tag]… [--biome] [--limit] [--offset]` | chercher dans le catalogue |
| `describe <id> [--kind]` | fiche complète d'une entrée |
| `brief --prompt "…" [--size 1024] [--seed 1] [--no-schema]` | consignes, ids disponibles et JSON Schema du blueprint |
| `validate --blueprint <fichier\|->` | problèmes à corriger, champ par champ (code 1 si invalide) |
| `preview --blueprint <fichier\|-> [--out x.png] [--overwrite] [--image-size 768]` | plan PNG vu du dessus + rapport du solveur |
| `build --blueprint <fichier\|-> [--godot dossier] [--create] [--enable-plugin] [--overwrite \| --overwrite-path …]` | écrit le monde dans un projet Godot 4.4+ |
| `lock [--update]` | affiche, crée ou remplace `terraloom.lock` |
| `schema [opération]` | JSON Schema des entrées |

Communs : `--project <dossier>` (défaut : dossier courant), `--catalog-url`, `--catalog-sha256`, `--quiet`.
Sortie standard : un objet JSON. Codes : 0 réussite, 1 échec, 2 mauvaise utilisation, 130 interruption.

## Bibliothèque

```ts
const tl = createTerraloom({ projectDir });
const r = await tl.call("preview", { blueprintFile: "monde.json" }); // jamais d'exception pour un échec attendu
if (r.ok) r.attachments[0].bytes; // PNG
else r.error; // { code, message, hint, details }
```

`OPERATIONS` (titre, description, schéma Zod, `writes`) et `operationJsonSchema(nom)` suffisent à déclarer les outils MCP ;
`callUnknown(nom, entrée)` valide une entrée non typée.

## Catalogue et verrou

`terraloom.lock` présent : exactement ce catalogue, SHA-256 exigé. Sinon `TERRALOOM_CATALOG_URL` s'il est défini (empreinte
`TERRALOOM_CATALOG_SHA256`, à défaut empreinte de contenu portée par la version), sinon le catalogue de départ, sans réseau.
Jamais de repli silencieux. `build` crée le verrou s'il n'existe pas. Les fichiers du catalogue ne sont téléchargés que
depuis l'origine de l'instantané ; cache : `TERRALOOM_CACHE_DIR` ou le dossier de cache de l'utilisateur.

## Garde-fous

- **Confinement** : lecture et écriture limitées au dossier de projet fixé par l'hôte ; liens et jonctions vers l'extérieur refusés.
  Seul `--blueprint` du CLI lit un fichier nommé par la personne, où qu'il soit.
- **Rien d'écrasé sans accord** : tout est calculé puis comparé avant la première écriture ; un conflit n'écrit rien.
  `project.godot` n'est modifié qu'avec `--enable-plugin`. Une scène d'ouverture existante est gardée, sauf si elle est nommée.
- **Anti-injection** : les consignes viennent du code. Les textes libres du catalogue n'apparaissent que sous `untrusted`
  (search, describe), nettoyés et bornés ; `brief`, `validate`, `preview`, `build` n'en contiennent aucun.
  Limite : un identifiant (slug, 96 caractères au plus) est lui aussi choisi par un contributeur.
