# Terraloom — outil du contributeur (`contributor-cli`)

L'outil local qui fait grandir le catalogue : il réclame des micro-tâches à Supabase, les exécute
sur **votre** machine avec **votre** IA (votre clé, dans votre environnement) et **votre** Blender,
puis soumet le résultat à la revue des pairs. Aucun serveur de calcul, aucune clé d'IA transmise
à Terraloom.

> État (jalon C16) : connexion, configuration, diagnostic, boucle de tâches complète
> (réclamation, battements de cœur, soumission, relâche) et fournisseurs d'IA (Anthropic,
> OpenAI, Google Gemini, Ollama) avec plafond de dépense par session. Les exécuteurs par type de
> tâche arrivent au jalon C17 : d'ici là, `run` ne réclame rien.

## Lancer le CLI

Depuis la racine du dépôt (Node 22.12 ou plus récent, dépendances installées par `npm run setup:claude`) :

```sh
npm --prefix packages run cli -- --help
npm --prefix packages run cli -- doctor
```

Dans la suite, `terraloom` désigne `npm --prefix packages run cli --`.

## Première connexion

1. Récupérez l'adresse du projet Supabase (`https://<projet>.supabase.co`) et sa **clé publique**
   (*publishable* `sb_publishable_…` ou ancienne clé `anon`). Ne donnez **jamais** la clé
   `service_role` ni une clé `sb_secret_…` : le CLI les refuse.
2. Connectez-vous ; le projet est mémorisé seulement si la connexion réussit :

   ```sh
   terraloom login --url https://<projet>.supabase.co --anon-key <clé publique>
   ```

   - **Par code e-mail** (par défaut) : un code à usage unique est envoyé ; recopiez-le, ou collez
     le lien complet reçu par e-mail.
   - **Avec GitHub** : `terraloom login --github` ouvre le navigateur ; le retour se fait sur
     `http://127.0.0.1:47615/callback` (autre port : `--port <n>`).
3. Vérifiez : `terraloom status`, puis `terraloom doctor`.

Les variables `TERRALOOM_SUPABASE_URL` et `TERRALOOM_SUPABASE_ANON_KEY` remplacent `--url` et
`--anon-key` (utile en intégration continue).

### Réglages du projet Supabase (une fois, par un mainteneur)

- **Code e-mail** : dans *Authentication > Email Templates > Magic Link*, le modèle doit contenir
  `{{ .Token }}` pour que l'e-mail porte un code à recopier (le lien seul fonctionne aussi :
  il suffit de le coller dans le terminal).
- **GitHub** : activer le fournisseur GitHub (*Authentication > Providers*) et ajouter
  `http://127.0.0.1:47615/callback` aux *Redirect URLs* (*Authentication > URL Configuration*),
  ainsi que tout autre port utilisé avec `--port`.
- Le schéma `supabase/schema.sql` doit avoir été exécuté (`doctor` le vérifie).

## Contribuer

```sh
terraloom run --capabilities llm,vision,blender --save   # capacités de CETTE machine, mémorisées
terraloom run                                            # boucle sans fin ; Ctrl+C pour arrêter
terraloom run --once                                     # s'arrête quand la file est vide
terraloom run --types material.define,logic.review -n 5  # types précis, 5 tâches au plus
```

- Capacités : `llm` (une IA de texte), `vision` (une IA qui lit les images), `blender`
  (Blender installé, de préférence la version épinglée par `ASSET_STANDARD.blenderVersion` ;
  `TERRALOOM_BLENDER` désigne l'exécutable si besoin). Le serveur n'attribue que les tâches que
  la machine sait faire.
- Pendant l'exécution, le bail de la tâche est prolongé automatiquement.
- **Ctrl+C** interrompt la tâche en cours et la **rend** à la file, sans pénalité. Un second
  Ctrl+C force l'arrêt (le bail expirera alors de lui-même).
- Une tâche que votre machine n'a pas su faire n'est pas retentée en boucle pendant la session.

### Codes de sortie

| Code | Signification |
|---|---|
| 0 | succès (`run` : file vide avec `--once`, ou nombre de tâches atteint) |
| 1 | échec (diagnostic en erreur, trop d'échecs consécutifs, réponse inattendue du serveur) |
| 2 | usage : option invalide, projet non configuré |
| 3 | non connecté ou session refusée : `terraloom login` |
| 4 | quota quotidien de soumissions atteint |
| 5 | aucun exécuteur disponible pour les types demandés |
| 130 | arrêt par Ctrl+C |

## Votre IA

Le CLI appelle **votre** fournisseur avec **votre** clé, lue dans l'environnement de votre
session (jamais dans un fichier, jamais envoyée ailleurs que chez le fournisseur).

| Fournisseur | Clé | Modèle par défaut | Adresse appelée |
|---|---|---|---|
| `anthropic` | `ANTHROPIC_API_KEY` | `claude-opus-5-5` | `https://api.anthropic.com` (SDK officiel) |
| `openai` | `OPENAI_API_KEY` | `gpt-6.2-sol` | `https://api.openai.com/v1/responses` (`store: false`) |
| `google` | `GEMINI_API_KEY` (ou `GOOGLE_API_KEY`) | `gemini-3.8-flash` | `https://generativelanguage.googleapis.com` (clé en en-tête, jamais dans l'adresse) |
| `ollama` | aucune | à préciser (`ollama list`) | `OLLAMA_HOST`, par défaut `127.0.0.1:11434` |

Sans `TERRALOOM_AI_PROVIDER`, le fournisseur est celui dont la clé est présente (Anthropic,
puis OpenAI, puis Gemini), ou Ollama si `TERRALOOM_AI_MODEL` ou `OLLAMA_HOST` est défini.

| Variable | Rôle | Défaut |
|---|---|---|
| `TERRALOOM_AI_PROVIDER` | `anthropic`, `openai`, `google` ou `ollama` | d'après la clé présente |
| `TERRALOOM_AI_MODEL` | modèle | voir ci-dessus |
| `TERRALOOM_AI_MAX_USD` | **plafond de dépense de la session**, en dollars | `1` |
| `TERRALOOM_AI_MAX_TOKENS` | plafond de jetons (entrée + sortie) de la session | aucun |
| `TERRALOOM_AI_MAX_OUTPUT_TOKENS` | jetons de sortie par appel | `16000` (Anthropic : 21 000 au plus) |
| `TERRALOOM_AI_TIMEOUT_S` | délai d'un appel, en secondes | `600` |
| `TERRALOOM_AI_EFFORT` | `low`, `medium`, `high`, `xhigh`, `max` | celui du modèle |
| `TERRALOOM_AI_VISION` | `1` / `0` : impose ou retire la lecture d'images | d'après le modèle |
| `TERRALOOM_AI_PRICE_PER_MTOK` | tarif `entrée,sortie` en $ par million de jetons, pour un modèle hors table | table du CLI |

**Plafond de dépense.** Avant chaque appel, le CLI réserve son coût **au pire** (jetons
d'entrée estimés par excès, sortie maximale) et refuse l'appel si ce pire cas dépasse ce qui reste
du plafond : le plafond n'est donc pas dépassé, aux écarts près entre les estimations du CLI
(table de tarifs, 2 000 jetons comptés par image) et la facturation réelle. Le coût réel, calculé d'après l'usage renvoyé par le fournisseur,
remplace ensuite la réservation. Une erreur HTTP n'est pas comptée ; un appel à l'issue inconnue
(coupure réseau, délai dépassé, interruption) est compté au pire, par prudence. Les tarifs ont
été relevés le 2026-11-22 ; quand une hausse est déjà annoncée, le tarif le plus élevé est
retenu, et un modèle inconnu est compté au tarif le plus élevé de son fournisseur. Ollama est
gratuit : seul le plafond de jetons s'applique.

**Sortie JSON.** Quand le schéma de la réponse s'y prête, il est imposé au décodage par le
fournisseur (`output_config.format` chez Anthropic, `json_schema` strict chez OpenAI,
`responseJsonSchema` chez Gemini) ; sinon (dictionnaires à clés libres, valeurs quelconques), il
figure dans les consignes. Dans tous les cas la réponse est revalidée par les schémas des
contrats avant tout envoi.

**Refus.** Chez Anthropic, pour Claude Fable 5.2 / 5.1, Opus 5.5 / 5 et Sonnet 5.5, le repli
côté serveur (`fallbacks: "default"`) est activé : si le modèle refuse, l'API relance la même
requête sur un modèle de repli, et le coût suit le modèle qui a réellement répondu. Un refus
définitif est signalé comme tel.

## Ce qui est stocké, et où

Dans le dossier de configuration de l'utilisateur (`%APPDATA%\Terraloom` sous Windows,
`~/Library/Application Support/Terraloom` sous macOS, `$XDG_CONFIG_HOME/terraloom` ou
`~/.config/terraloom` ailleurs ; `TERRALOOM_CONFIG_DIR` pour le changer) :

| Fichier | Contenu |
|---|---|
| `config.json` | adresse du projet, clé **publique** Supabase, capacités et types par défaut |
| `session.json` | session Supabase Auth (jetons d'accès et de rafraîchissement) ; `terraloom logout` l'efface |

Les deux fichiers sont écrits de façon atomique et en accès privé (`0600`, dossier `0700` ;
sous Windows, les droits du profil utilisateur s'appliquent).

## Sécurité

- **Votre clé d'IA ne quitte jamais votre machine, sauf vers votre fournisseur.** Le CLI la lit
  dans l'environnement (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`…), ne l'écrit
  nulle part et ne l'affiche jamais (`doctor` ne montre que le nom des variables présentes).
  Elle n'est transmise qu'à l'adresse officielle de son fournisseur, en en-tête ; les variables
  qui redirigeraient le SDK Anthropic (`ANTHROPIC_BASE_URL`) sont ignorées. Une réponse du modèle
  qui recopierait un secret est jetée.
- Avant chaque envoi à Supabase, le résultat est contrôlé : s'il contient la valeur d'une
  variable secrète de l'environnement, ou une chaîne en forme de clé d'API connue, l'envoi est
  **bloqué** et la tâche rendue. Les messages affichés sont masqués de la même façon.
- Le schéma de `config.json` est strict : un champ inconnu (une clé d'IA rangée par erreur,
  par exemple) rend le fichier invalide au lieu d'être conservé.
- Le CLI n'écrit dans aucune table : tout passe par les quatre fonctions du protocole
  (`claim_task`, `heartbeat_task`, `release_task`, `submit_task`), contrôlées côté serveur.

## Limites connues

- La concurrence réelle de `claim_task` (deux CLI sur un vrai projet) n'est éprouvée que contre
  un faux serveur qui en reproduit la sémantique ; à vérifier sur un vrai projet Supabase.
- `claim_task` ne sait pas écarter une tâche précise : pour ne pas retenter une tâche déjà
  essayée en tête de file, le CLI en garde brièvement le bail pour atteindre la suivante. Au
  niveau de confiance 0 (un seul bail), il ne peut pas passer outre et attend qu'un autre
  contributeur la prenne.
- La connexion (code e-mail, GitHub) n'a pas encore été essayée contre un vrai projet Supabase.
- Les fournisseurs d'IA sont éprouvés contre des réponses simulées, aux formes relevées dans la
  documentation officielle de chaque API le 2026-11-22 ; aucun appel réel n'a encore été fait.
