# Terraloom (`@terraloom/agent`)

Cœur local de Terraloom pour l'IA de code du développeur. **Une bibliothèque** (`createTerraloom`), deux façades :
le CLI et le serveur MCP. Aucun modèle appelé, aucune clé, aucune télémétrie, aucune base de données.

## CLI

Paquet installé : `terraloom <commande>`. Depuis le dépôt (les chemins sont relatifs au dossier d'où npm est lancé) :

```
npm --prefix packages run --silent terraloom -- <commande>
```

| Commande | Rôle |
|---|---|
| `search [mots…] [--kind] [--category] [--tag]… [--biome] [--limit] [--offset]` | chercher dans le catalogue |
| `describe <id> [--kind]` | fiche complète d'une entrée |
| `brief --prompt "…" [--size 1024] [--seed 1] [--no-schema]` | consignes, ids disponibles et JSON Schema du blueprint |
| `validate --blueprint <fichier\|->` | problèmes à corriger, champ par champ (code 1 si invalide) |
| `preview --blueprint <fichier\|-> [--out x.png] [--overwrite] [--image-size 640]` | plan PNG vu du dessus + rapport du solveur |
| `build --blueprint <fichier\|-> [--godot dossier] [--create] [--enable-plugin] [--overwrite \| --overwrite-path …]` | écrit le monde dans un projet Godot 4.4+ |
| `lock [--update]` | affiche, crée ou remplace `terraloom.lock` |
| `schema [opération]` | JSON Schema des entrées |
| `mcp` | serveur MCP sur stdio (ci-dessous) |

Communs : `--project <dossier>` (défaut : dossier courant), `--catalog-url`, `--catalog-sha256`, `--quiet`.
Sortie standard : un objet JSON. Codes : 0 réussite, 1 échec, 2 mauvaise utilisation, 130 interruption.

## Serveur MCP

`terraloom mcp [--project dossier]` sert les mêmes opérations sur stdio, pour l'IA de code. Le dossier de projet est fixé au
lancement (`--project`, sinon le dossier courant) : aucun outil ne peut le changer, et les « roots » du client sont ignorées.

Chaque appel rend un bloc de texte JSON (`ok`, `data`, `catalog`, `notices`, ou `error`) ; `preview` et `build` y ajoutent
l'image en bloc MCP. Progression et annulation sont prises en charge ; la sortie standard ne porte que le protocole.

### Essayer en local (rien n'est publié)

Le plus court : un dossier de démonstration **hors du dépôt**, outil installé et `.mcp.json` écrit.

```
npm --prefix packages run --silent demo:agent -- C:/Workspace/terraloom-demo C:/chemin/vers/Godot_v4.7.2-stable_win64.exe
```

Ouvrir ensuite `terraloom-demo/projet` dans Claude Code, accepter le serveur `terraloom`, et demander un monde.

À la main : fabriquer l'archive autonome (un fichier JavaScript sans dépendance, le greffon Godot, les licences) :

```
npm --prefix packages run --silent pack:agent
```

L'archive est `packages/agent/build/terraloom-0.1.0.tgz`. L'installer dans un dossier d'outils, **hors** du projet Godot :

```
npm install --prefix C:/outils/terraloom C:/chemin/vers/terraloom-0.1.0.tgz
```

Puis, à la racine du projet à ouvrir dans Claude Code, un fichier `.mcp.json` :

```json
{
  "mcpServers": {
    "terraloom": {
      "type": "stdio",
      "command": "node",
      "args": ["C:/outils/terraloom/node_modules/terraloom/dist/terraloom.mjs", "mcp", "--project", "C:/chemin/du/projet"],
      "env": { "TERRALOOM_GODOT": "C:/chemin/vers/Godot_v4.7.2-stable_win64.exe" }
    }
  }
}
```

`TERRALOOM_GODOT` est facultatif : Terraloom ne lance jamais Godot, il rend la commande à l'agent (`open` et `run` dans la
réponse de `build`). Sans installation, par npx : `npx --yes --package C:/chemin/vers/terraloom-0.1.0.tgz terraloom mcp --project …`
(sous Windows, dans `.mcp.json` : `"command": "cmd"`, `"args": ["/c", "npx", …]`).

Une demande comme « Crée un hameau en forêt et ouvre-le dans Godot » suffit ensuite.

## Bibliothèque

```ts
const tl = createTerraloom({ projectDir });
const r = await tl.call("preview", { blueprintFile: "monde.json" }); // jamais d'exception pour un échec attendu
if (r.ok) r.attachments[0].bytes; // PNG
else r.error; // { code, message, hint, details }
```

`OPERATIONS` (titre, description, schéma Zod, `writes`) et `operationJsonSchema(nom)` ont suffi à déclarer les outils MCP ;
`callUnknown(nom, entrée)` valide une entrée non typée.

## Catalogue et verrou

`terraloom.lock` présent : exactement ce catalogue, SHA-256 exigé. Sinon `TERRALOOM_CATALOG_URL` s'il est défini (empreinte
`TERRALOOM_CATALOG_SHA256`, à défaut empreinte de contenu portée par la version), sinon le catalogue de départ, sans réseau.
Jamais de repli silencieux. `build` crée le verrou s'il n'existe pas. Les fichiers du catalogue ne sont téléchargés que
depuis l'origine de l'instantané ; cache : `TERRALOOM_CACHE_DIR` ou le dossier de cache de l'utilisateur.

Le catalogue de départ livre ses propres fichiers (GLB et textures, URI `terraloom-starter:`) : ils sont lus sur le disque,
dans `catalog/` du paquet autonome ou `packages/starter-catalog/files/` du dépôt, et vérifiés octet par octet contre
l'index du socle, sans réseau. Un fichier absent ou modifié arrête `build` (`catalog.file_missing`, `catalog.hash_mismatch`).
`build` les compte dans `package.catalogFiles.builtin`. Un projet verrouillé sur une version antérieure du socle doit
régénérer son verrou (`terraloom lock --update`).

Ces textures livrées sont des **aperçus** (512 px au plus, ARCHITECTURE.md §2.4). Quand un matériau décrit des versions
complètes (`MaterialDef.files`), `build` prend la résolution demandée (`--texture-quality 1k|2k|4k`, outil MCP :
`textureQuality`, 2K par défaut ; la plus grande version qui ne la dépasse pas), la télécharge chez l'éditeur CC0
(Poly Haven, `dl.polyhaven.org` seulement), vérifie taille et SHA-256 et la met en cache. Le socle pèse environ 47 Mo
de textures en 2K, 12 Mo en 1K, téléchargés une fois. Hors ligne (`TERRALOOM_OFFLINE=1`) ou en cas d'échec, l'aperçu
reste : le monde est complet, moins détaillé, et `package.textures` (ainsi qu'un avis) le dit. Chaque requête porte le
seul en-tête `User-Agent: terraloom-agent`, le même pour tous.

Les modèles lourds (LOD détaillés, imposteurs) et l'atlas de feuilles complet sont des **artefacts N2** (lot 3C) :
fabriqués par Terraloom, publiés sur GitHub Releases (une release par version du socle, `STARTER_N2_RELEASE`).
`build` les télécharge depuis les seules releases du dépôt Terraloom, suit la redirection de GitHub vers son
stockage (`release-assets.githubusercontent.com`, rien d'autre), vérifie taille et SHA-256 et les met en cache.
Hors ligne ou en cas d'échec, chaque asset garde son dernier niveau livré avec Terraloom (N0, 48 Ko au plus pour
un scan), renuméroté et visible aussi loin que l'imposteur qu'il remplace : `package.assets` (et un avis) le dit.

## Garde-fous

- **Confinement** : lecture et écriture limitées au dossier de projet fixé par l'hôte ; liens et jonctions vers l'extérieur refusés.
  Seul `--blueprint` du CLI lit un fichier nommé par la personne, où qu'il soit.
- **Rien d'écrasé sans accord** : tout est calculé puis comparé avant la première écriture ; un conflit n'écrit rien.
  `project.godot` n'est modifié qu'avec `--enable-plugin`. Une scène d'ouverture existante est gardée, sauf si elle est nommée.
- **Anti-injection** : les consignes viennent du code. Les textes libres du catalogue n'apparaissent que sous `untrusted`
  (search, describe), nettoyés et bornés ; `brief`, `validate`, `preview`, `build` n'en contiennent aucun.
  Limite : un identifiant (slug, 96 caractères au plus) est lui aussi choisi par un contributeur.
