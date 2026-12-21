## Backend coffre Markdown (`memoryBackend`)

Par défaut, les mémoires vivent uniquement dans Turso sous `storagePath`. Vous pouvez optionnellement définir un **dossier Markdown générique** comme source de vérité (fichiers `.md` simples compatibles Obsidian/Raneto — pas une intégration spécifique à Obsidian) :

```jsonc
{
  "memoryBackend": "markdown",
  "markdownPath": "~/Documents/LLM-Wiki",
}
```

Les fichiers de coffre créés par le plugin préservent la provenance de capture (`promptId`, `sessionID` et `captureTimestamp`) pour que la réindexation puisse restaurer ces champs. Les fichiers legacy sans ces champs conservent les métadonnées correspondantes déjà dans l'index. Une provenance déjà absente du fichier et de l'index ne peut pas être récupérée automatiquement.

| Clé             | Défaut       | Rôle                                                                                                                                                                 |
| --------------- | ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `memoryBackend` | `"database"` | `"database"` garde le contenu dans Turso. `"markdown"` utilise tous les fichiers `.md` sous `markdownPath` comme source de vérité.                                   |
| `markdownPath`  | —            | Requis quand `memoryBackend` vaut `"markdown"`. Chemin absolu ou `~/…` vers le dossier du coffre. Pas de sous-dossier de mémoires séparé — le chemin _est_ le store. |

Quand le mode Markdown est actif :

- Les mémoires créées par le plugin sont écrites en `{id}.md` avec frontmatter YAML + corps.
- Les notes existantes du dossier (tout style de page Markdown) sont importées/indexées ; Turso n'est qu'un index de recherche sémantique reconstructible.
- Les ajouts/modifications/suppressions de fichiers sont surveillés et réindexés ; l'interface web n'affiche une page latérale **Markdown** (statut, liste des fichiers, réindexation) que dans ce mode.
- Passer à Markdown reconstruit l'index depuis le dossier. Les lignes uniquement en base sans fichier correspondant ne sont abandonnées qu'après un scan lisible et complet d'un coffre non vide. Exportez d'abord avec `memory export` si vous devez garder les anciennes mémoires en base.
- La réconciliation ignore la suppression et avertit quand le coffre est absent, illisible, seulement partiellement scanné ou traité, ou ne contient aucun fichier Markdown ; les mémoires indexées existantes sont conservées. Restaurez ou réparez le coffre, puis réindexez. Pour retirer intentionnellement la mémoire indexée du dernier fichier, supprimez explicitement cette mémoire via l'outil ou l'interface web.
- Un coffre sain et non vide permet toujours la suppression définitive de mémoires indexées dont les fichiers sont absents. Exportez ou sauvegardez d'abord : ces garde-fous ne sont pas une sauvegarde et ne peuvent pas détecter une synchronisation incomplète qui ressemble à un coffre sain et non vide.

## Capture et injection des messages de chat (`chatMessage`)

Ces réglages vivent sous la clé `chatMessage` dans `~/.config/opencode/opencode-mem.jsonc` :

| Option                                                 | Défaut           | Rôle                                                                                                                                                                                                                                                                                                                                                            |
| ------------------------------------------------------ | ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `enabled`                                              | `true`           | Capture les prompts utilisateur rédigés et injecte le contexte mémoire.                                                                                                                                                                                                                                                                                         |
| `recall`                                               | `"relevant"`     | Comment les mémoires injectées sont choisies : `"relevant"` embedde et cherche à chaque tour ; `"both"` complète avec Newest-N. L'ancien `"recent"` est mappé vers `"relevant"`. Le contexte se rafraîchit toujours à chaque tour rédigé (issue #460).                                                                                                          |
| `recallScope`                                          | `"default"`      | Portée du rappel automatique : `"default"` suit `memory.defaultScope`, ou force `"project"` / `"all-projects"`. Lors d'une recherche sur tous les projets, les résultats du projet actuel reçoivent un petit bonus de similarité.                                                                                                                               |
| `similarityThreshold`                                  | (premier niveau) | Plancher optionnel par injection ; sinon utilise le `similarityThreshold` de premier niveau.                                                                                                                                                                                                                                                                    |
| `maxMemories` / `excludeCurrentSession` / `maxAgeDays` | `3` / `true` / — | Combien de mémoires le contexte injecté contient, si les mémoires capturées dans la session actuelle sont exclues, et une coupure d'âge optionnelle en jours.                                                                                                                                                                                                   |
| `filterInjectedPrompts`                                | `true`           | Ignore le texte de prompt injecté par l'hôte ou par d'autres plugins OpenCode (rappels système, directives d'orchestration, notifications de tâches en arrière-plan) pour qu'il ne soit jamais stocké comme si l'utilisateur l'avait tapé.                                                                                                                      |
| `injectionMarkers`                                     | intégrés         | Marqueurs supplémentaires identifiant les blocs injectés ; ajoutés à la liste intégrée, jamais en remplacement.                                                                                                                                                                                                                                                 |
| `captureChildSessions`                                 | `false`          | Capture les prompts des sessions enfants d'orchestrateur (sessions avec un `parentID`, p. ex. les enfants task/subagent d'OpenCode). Leurs messages « utilisateur » sont écrits par l'agent parent, pas par vous, donc par défaut ils ne sont ni stockés, ni auto-capturés, ni utilisés pour l'apprentissage du profil, ni dotés d'un contexte mémoire injecté. |

Les exclusions de session et d'âge s'appliquent avant la limite de mémoires injectées, si bien que les mémoires exclues ne consomment pas d'emplacements qui pourraient contenir des mémoires éligibles. Mettre `chatMessage.maxMemories` à `0` désactive l'injection des mémoires de projet tout en permettant l'injection du profil utilisateur quand elle est activée.

Les tags de mémoires injectées identifient `selection="recent"` ou `selection="semantic"`. Les sélections récentes (y compris le repli et le remplissage récent dans `both`) n'ont pas de score numérique. Les sélections sémantiques portent un `retrieval_score` fini quand il est disponible ; c'est un signal de classement qui peut inclure le bonus de projet actuel, pas une probabilité de pertinence ou d'exactitude factuelle. Les scores absents ou invalides sont omis. Cela remplace l'ancien attribut de prompt `relevance="...%"` sans changer la sélection, l'ordre, le contenu ou la provenance des mémoires. La compaction conserve son format existant.

Quand le rappel sémantique échoue (par exemple, embedding indisponible), `relevant` et `both` se replient sur la liste récente existante avec les mêmes restrictions de portée, nombre, session et âge. Une recherche réussie sans correspondance éligible reste vide en `relevant` ; `both` se remplit toujours depuis les récentes comme d'habitude. Les avertissements de shard partiel ne déclenchent pas le repli d'échec. Si le repli récent échoue aussi, le rappel reste vide et non fatal. Le repli de requête absente et le comportement de rafraîchissement par tour sont inchangés.

## Mise à jour à la capture (optionnel)

Chemin opt-in qui garde les mémoires à jour quand les faits changent. Quand `updateOnCaptureEnabled` vaut `true`, l'auto-capture embedde le nouveau résumé, cherche des mémoires similaires au-dessus d'`updateOnCaptureSimilarityThreshold` (défaut `0.75`), et demande au modèle de capture de choisir `add`, `update` (réécriture sur place) ou `supersede` (sauvegarde de la nouvelle + suppression douce de l'ancienne en corbeille). Les mémoires épinglées sont ignorées. Désactivé par défaut pour que les installations existantes gardent le comportement ajout-seul.

```jsonc
"updateOnCaptureEnabled": true,
"updateOnCaptureSimilarityThreshold": 0.75,
"updateOnCaptureMaxCandidates": 5,
```

Astuce : avec `Xenova/nomic-embed-text-v1`, activer `embeddingUseTaskPrefixes: true` (et optionnellement abaisser le `similarityThreshold` du rappel) améliore souvent la qualité des correspondances pour les mémoires longues. En 3.0 la valeur par défaut est `true` ; après mise à niveau, ré-embeddez ou définissez `embeddingUseTaskPrefixes: false`.

## Dreaming (consolidation optionnelle des mémoires)

Passe d'arrière-plan opt-in qui trouve les mémoires **liées** (via `dreaming.relatedThreshold`, défaut `0.75`, indépendant d'`deduplicationSimilarityThreshold`), demande à l'`opencodeProvider` / `opencodeModel` configuré (avec `memoryModel` / `memoryApiUrl` en repli, même ordre de canaux que l'auto-capture) de `merge`, `update`, `supersede`, `keep` ou `flag` les contradictions, et supprime doucement les lignes remplacées vers une corbeille récupérable. Les mémoires épinglées ne sont jamais touchées. Mettez `dreaming.crossProject: true` (ou `memory.defaultScope: "all-projects"`) pour grouper au-delà des tags de projet ; la portée utilisateur reste séparée. Configurez sous `dreaming` dans `opencode-mem.jsonc`. `dreaming.enabled` (défaut `false`) ne contrôle que l'exécution planifiée en arrière-plan — le bouton **Dream** de l'interface web et `POST /api/v2/dreaming/run` fonctionnent toujours quand il est false (mode manuel seul). Les lignes supprimées doucement sont purgées définitivement après `dreaming.trashRetentionDays` lors du nettoyage normal. L'interface web expose aussi la **Corbeille** (restauration).

## Choisir / configurer les embeddings

Les embeddings alimentent la recherche de similarité des mémoires et du profil utilisateur. Configurez-les dans le même fichier (`~/.config/opencode/opencode-mem.jsonc`). Il n'y a **pas de backend MLX** — les embeddings locaux utilisent `@huggingface/transformers` avec ONNX, pas Apple MLX.

**Local (défaut) :** ne définissez qu'`embeddingModel`. Au premier usage, le modèle est téléchargé depuis Hugging Face et mis en cache sous `{storagePath}/.cache` (défaut `~/.opencode-mem/data/.cache`). Les poids restent résidents jusqu'à `embeddingIdleTimeoutMs` d'inactivité (défaut 10 minutes) ; la prochaine opération de mémoire les réchauffe depuis le cache local (environ une seconde, pas un re-téléchargement). `embeddingIdleTimeoutMs: 0` les garde chargés pendant toute la vie du processus.

**Distant (compatible OpenAI) :** définissez à la fois `embeddingApiUrl` et `embeddingApiKey`. Le plugin appelle alors `{embeddingApiUrl}/embeddings` avec un jeton Bearer. `embeddingApiKey` accepte les mêmes formats de secret que `memoryApiKey` (`literal`, `env://…`, `file://…`).

**Docker / distant uniquement (#525) :** `@huggingface/transformers` et `onnxruntime-node` sont des `optionalDependencies` (installées par défaut). La seule config ne réduit pas `node_modules` — après install, supprimer `node_modules/@huggingface/transformers`, `onnxruntime-node` et `onnxruntime-web` (~740 Mo). N’utilisez pas `install --omit=optional` seul (supprime aussi les bindings Turso par plateforme).

| Clé                        | Rôle                                                                                                                                                               |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `embeddingModel`           | Identifiant Hugging Face (local) ou nom de modèle API (distant). Défaut : `Xenova/nomic-embed-text-v1`                                                             |
| `embeddingDimensions`      | Remplacement optionnel ; omettez-le en général — les dimensions sont lues depuis une carte intégrée                                                                |
| `embeddingPooling`         | Pooling local : `"mean"` (défaut), `"cls"` ou `"last_token"`. Non défini → petit préréglage de modèle connu ou `"mean"`                                            |
| `embeddingQueryPrefix`     | Préfixe pour les embeddings de tâche de requête. Non défini → préréglage du modèle ou Nomic quand `embeddingUseTaskPrefixes` est true. Un `""` explicite désactive |
| `embeddingDocumentPrefix`  | Préfixe pour les embeddings de tâche de document (mêmes règles de résolution qu'`embeddingQueryPrefix`)                                                            |
| `embeddingUseTaskPrefixes` | Préfixes Nomic `search_query:` / `search_document:` opt-in quand les préfixes personnalisés/préréglés ne sont pas définis. Défaut `true`                           |
| `embeddingDtype`           | Remplacement optionnel du dtype ONNX local (p. ex. `"q8"`, `"fp32"`). Une fois défini, passé à `pipeline({ dtype })` de transformers.js                            |
| `embeddingIdleTimeoutMs`   | Libère le modèle local après ce nombre de millisecondes d'inactivité. Défaut `600000` (10 minutes). `0` le garde chargé pendant toute la vie du processus          |
| `embeddingApiUrl`          | URL de base d'une API d'embeddings compatible OpenAI (pas de chemin au-delà de `/v1`)                                                                              |
| `embeddingApiKey`          | Clé API pour cet endpoint (requise avec `embeddingApiUrl`)                                                                                                         |

Modèles locaux recommandés :

| Modèle                               | Dims | Notes                                              |
| ------------------------------------ | ---- | -------------------------------------------------- |
| `Xenova/nomic-embed-text-v1`         | 768  | Défaut ; multilingue, contexte 8192 ; pooling mean |
| `Xenova/jina-embeddings-v2-base-en`  | 768  | Anglais uniquement, contexte 8192                  |
| `Xenova/jina-embeddings-v2-small-en` | 512  | Plus rapide, contexte 8192                         |
| `Xenova/all-MiniLM-L6-v2`            | 384  | Très rapide, contexte 512                          |
| `Xenova/all-mpnet-base-v2`           | 768  | Bonne qualité, contexte 512                        |
| `Xenova/bge-m3`                      | 1024 | Multilingue ; pooling CLS automatique              |
| `intfloat/multilingual-e5-large`     | 1024 | Préfixes `query:` / `passage:` automatiques        |

Exemple — embeddings OpenAI distants :

```jsonc
{
  "embeddingApiUrl": "https://api.openai.com/v1",
  "embeddingApiKey": "env://OPENAI_API_KEY",
  "embeddingModel": "text-embedding-3-small",
}
```

Exemple — bge-m3 local (le pooling vaut CLS par défaut via le préréglage ; remplacez si besoin) :

```jsonc
{
  "embeddingModel": "Xenova/bge-m3",
  // "embeddingPooling": "cls",
  // "embeddingDtype": "q8",
}
```

Changer `embeddingModel`, les dimensions, le pooling ou les préfixes de tâche peut exiger de ré-embedder les mémoires stockées pour que les vecteurs de stockage et de requête restent alignés. Choisissez de préférence un modèle (et des réglages de pooling/préfixes) une fois pour toutes et gardez-les pour un répertoire de données donné. Les miroirs Hugging Face connus des mêmes poids (par ex. métadonnées héritées `baai/bge-m3` vs config `Xenova/bge-m3`) sont traités comme le même espace vectoriel et n’imposent pas de ré-embedding.

**Non pris en charge — Mac Intel (`darwin/x64`) :** la persistance locale exige `@tursodatabase/database`, qui ne publie pas de binding natif Mac Intel. Les releases figées d'`onnxruntime-node` (`1.24.1+`, y compris la `1.31.1` épinglée) manquent aussi de darwin/x64. Utilisez un Mac Apple Silicon, Linux ou Windows, ou un endpoint distant via `embeddingApiUrl` + `embeddingApiKey` (exemple ci-dessus). Sur les plateformes prises en charge, `opencode-mem` épingle `onnxruntime-node@1.31.1` (correctif de démontage Ort::Env depuis `1.24.1` / #225) et charge transformers via un shim de résolution CJS pour que les installations imbriquées d'OpenCode gardent ce binding. Transformers est résolu en chemin absolu avant l'installation de ce shim pour que l'hôte Bun `--compile` d'OpenCode n'échoue pas avec `Cannot find module '@huggingface/transformers' from ''`. Après une mise à niveau, videz le cache de plugins imbriqué d'OpenCode (`~/.cache/opencode/packages/opencode-mem@*`) et réinstallez.

## Portée des mémoires

- `scope: "project"` : n'interroge que le projet actuel. C'est le défaut.
- `scope: "all-projects"` : interroge `search` / `list` sur tous les shards de projet.
- `memory.defaultScope` définit la portée de requête par défaut quand aucune portée explicite n'est fournie.

## Authentification Basic HTTP de l'interface web

Quand `webServerHost` vaut autre chose que loopback (par exemple `0.0.0.0`), l'interface web est joignable par n'importe qui sur le réseau. Pour garder vos mémoires hors du LAN, protégez le serveur web avec une authentification HTTP Basic via le même fichier de config que pour tout le reste :

```jsonc
{
  "webServerHost": "0.0.0.0", // optionnel : joindre l'interface depuis le LAN
  "webServerAuthPassword": "pick-a-strong-one",
  "webServerAuthUsername": "admin", // optionnel, par défaut l'utilisateur OS actuel
}
```

| Champ                   | Défaut                   | Effet                                                                                                                                       |
| ----------------------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `webServerAuthPassword` | _(vide)_                 | Une fois défini, le serveur exige des identifiants HTTP Basic à chaque requête. Laissez vide pour garder le comportement ouvert par défaut. |
| `webServerAuthUsername` | utilisateur OS (`$USER`) | Nom d'utilisateur exigé par le défi Basic Auth.                                                                                             |

`webServerAuthPassword` accepte les mêmes formats de secret que `memoryApiKey` :

- une chaîne littérale (simple, convient aux machines personnelles),
- `env://SOME_ENV_VAR` pour tirer la valeur de l'environnement au démarrage,
- `file:///path/to/secret` pour la lire depuis un fichier (`chmod 600` recommandé — le plugin avertit si le fichier est lisible par tous).

Le navigateur affiche sa boîte de dialogue Basic Auth native et mémorise les identifiants pour la session en cours ; fermer toutes les fenêtres du navigateur les oublie, si bien que rouvrir le navigateur exige de se reconnecter. Les identifiants sont comparés avec une vérification à temps constant, et la réponse 401 non authentifiée porte `Cache-Control: no-store` pour qu'aucun cache intermédiaire ne la rejoue. CORS est aussi assoupli une fois l'authentification active, pour que d'autres outils du même LAN puissent parler à l'API après authentification.
