# OpenCode Memory

[![npm version](https://img.shields.io/npm/v/opencode-mem.svg)](https://www.npmjs.com/package/opencode-mem)
[![npm downloads](https://img.shields.io/npm/dm/opencode-mem.svg)](https://www.npmjs.com/package/opencode-mem)
[![license](https://img.shields.io/npm/l/opencode-mem.svg)](https://www.npmjs.com/package/opencode-mem)
[![GitHub stars](https://img.shields.io/github/stars/tickernelz/opencode-mem.svg)](https://github.com/tickernelz/opencode-mem)
[![Website](https://img.shields.io/badge/website-opencode--mem.zhafron.my.id-blue)](https://opencode-mem.zhafron.my.id)
[![Docs](https://img.shields.io/badge/docs-opencode--mem.zhafron.my.id%2Fdocs-blue)](https://opencode-mem.zhafron.my.id/docs/)

![OpenCode Memory Banner](../pics/banner.png)

Langues : [🇬🇧](../../README.md) | [🇩🇪](./README.de.md) | [🇨🇳](./README.zh.md) | [🇸🇦](./README.ar.md) | [🇹🇷](./README.tr.md) | [🇳🇱](./README.nl.md) | **🇫🇷**

Un système de mémoire persistante pour les agents de codage IA, qui permet de conserver le contexte à long terme entre les sessions grâce à une base de données vectorielle locale.

## Fonctionnalités principales

- **Base de données locale :** Turso embarqué avec recherche vectorielle native, stocké sous `storagePath`. Pas de base vectorielle séparée.
- **Extraction intelligente de mémoires à partir des prompts (auto-capture) :** quand une session devient inactive, une requête IA en arrière-plan transforme le travail technique en mémoires de projet persistantes.
- **Rappel automatique :** les mémoires pertinentes et le profil utilisateur sont injectés dans le contexte du modèle (`chatMessage`).
- **Apprentissage du profil utilisateur :** un résumé trans-projets de vos préférences, schémas et flux de travail.
- **Hygiène des mémoires :** déduplication intelligente, mise à jour à la capture optionnelle et consolidation « dreaming » optionnelle avec corbeille récupérable.
- **Support IA multi-fournisseurs :** tout fournisseur configuré dans OpenCode (`opencodeProvider` / `opencodeModel`), ou une API manuelle : OpenAI Chat Completions, OpenAI Responses, Anthropic, MiniMax.
- **Embeddings :** plus de 12 modèles d'embedding locaux sur CPU (pas besoin de GPU) ou toute API d'embeddings compatible OpenAI.
- **Interface web complète :** chronologie unifiée mémoires–prompts, profil utilisateur, bibliothèque de skills, coffre Markdown et statistiques de santé, avec authentification HTTP Basic optionnelle.
- **Confidentialité :** balises `<private>`, masquage des identifiants avant capture et chiffrement au repos optionnel.
- **Portabilité :** backend coffre Markdown optionnel, et modes `export` / `import` / `migrate` de l'outil `memory` pour les projets déplacés ou copiés.

## Masquage des identifiants dans les mémoires

Avant que l'auto-capture n'envoie le contexte à son fournisseur de résumé configuré (y compris le repli), le plugin retire les identifiants reconnaissables du texte utilisateur, du texte de l'assistant, des entrées d'outils, des preuves de résultats d'outils conservées et du contexte de mémoires antérieures. Les prompts/preuves en attente sont assainis avant persistance ; les résumés et tags générés sont assainis à nouveau avant l'embedding et l'écriture de nouvelles mémoires. L'outil `add` explicite de `memory` utilise la même frontière d'écriture. Cela s'applique aux mémoires Turso comme aux mémoires Markdown créées par le plugin, sans appel de modèle ni dépendance supplémentaire.

Les formats reconnus incluent les jetons GitHub pris en charge, les formes de clés API OpenAI/Anthropic/OpenRouter/Google, les jetons Slack, les identifiants de clé d'accès AWS, les identifiants « bearer » et les clés privées PEM, ainsi que les affectations d'identifiants détectées prudemment. Les remplacements conservent le contexte utile alentour. La protection `<private>...</private>` existante demeure : les régions imbriquées ou non fermées échouent en mode fermé. Un début de clé privée PEM non fermé masque de même jusqu'à la fin du texte. L'assainissement précède les limites de longueur de capture, afin qu'une troncature ne laisse pas derrière elle une partie d'un identifiant reconnu. Les chaînes de diagnostic du plugin utilisent le même assainisseur ; les correspondances ne sont jamais signalées séparément.

**Limites :** il s'agit d'une protection au mieux pour les copies de mémoires du plugin, pas pour la conversation originale d'OpenCode, les requêtes du modèle principal ou le trafic des outils. Les mots de passe arbitraires, les valeurs « bearer » composées uniquement de lettres, les jetons personnalisés/encodés, les valeurs obscurcies et les identifiants répartis sur plusieurs messages peuvent ne pas être reconnus. Utilisez `<private>` pour les autres textes sensibles. Les hachages, UUID et longues chaînes arbitraires ne sont pas traités comme des secrets. Les mémoires déjà stockées ne sont ni analysées ni réécrites. Les ajouts via le web/l'API, les imports, la réconciliation du Markdown édité par l'utilisateur, les migrations et la génération du profil/dreaming empruntent des chemins distincts et ne sont pas couverts par cette garantie capture/ajout. Les modifications de contenu et de tags via le client mémoire partagé sont assainies lorsqu'elles sont fournies, mais les champs historiques non touchés sont préservés (et peuvent encore être ré-embeddés par le comportement d'édition existant). Le contenu nouvellement capturé/ajouté est déjà masqué lorsqu'il est ensuite recherché, affiché ou injecté ; ce n'est pas un nettoyage à la lecture des données historiques. Gardez les identifiants hors des entrées de mémoire autant que possible, et révoquez tout identifiant déjà divulgué.

## Prérequis

Ce plugin utilise Turso embarqué (`@tursodatabase/database`) avec des vecteurs `F32_BLOB` et une recherche cosinus exacte via `vector_distance_cos`. Aucune base vectorielle séparée ni build SQLite personnalisé n'est requis.

**Runtime recommandé :**

- Bun
- Environnement de plugin OpenCode standard
- Un accès Internet au premier usage si vous utilisez le modèle d'embedding local par défaut, car le modèle est téléchargé par `@huggingface/transformers`.
- Pour les installations depuis les sources/en développement, lancez `bun install` avant de builder ou de tester. Le paquet publié du plugin installe ses dépendances runtime automatiquement via OpenCode.

**Plateformes testées en CI :** Linux, Windows et macOS 15 / macOS 26 sur Apple Silicon (`darwin/arm64`). **Les Mac Intel (`darwin/x64`) ne sont pas pris en charge** — `@tursodatabase/database` et les releases figées d'`onnxruntime-node` ne livrent pas de binding natif x64. Les anciennes versions de macOS ne sont pas exclues par cette matrice ; elles sont simplement hors du jeu actuel de runners hébergés par GitHub.

**Notes :**

- Les embeddings vectoriels sont stockés et recherchés directement dans Turso ; les insertions stockent des vecteurs `F32_BLOB` pour un classement cosinus exact.
- La recherche vectorielle utilise la distance cosinus exacte via `vector_distance_cos` (pas de DiskANN / index approximatif), avec un classement hybride par mots-clés optionnel quand une chaîne de requête est fournie (`@tursodatabase/database` ne livre pas FTS5).
- Les recherches de session utilisent une colonne `session_id` indexée (remplie rétroactivement depuis `metadata.sessionID` au schéma v2).
- L'auto-capture et l'apprentissage du profil utilisateur exigent un fournisseur IA capable de renvoyer une sortie structurée/par appel d'outil. La recherche/ajout/liste de mémoires fonctionnent même sans configuration de fournisseur pour l'auto-capture.

### Besoins matériels / ressources

opencode-mem ne nécessite **pas** de GPU. Les embeddings locaux tournent sur CPU via `@huggingface/transformers` et ONNX (il n'y a pas de backend MLX). Pas besoin de VRAM supplémentaire.

| Charge de travail | Ressources supplémentaires typiques |
| --- | --- |
| **Embeddings locaux** (`Xenova/nomic-embed-text-v1` par défaut) | Environ **0,5–2 Go de RAM** pendant que le modèle est chargé, selon l'identifiant Hugging Face choisi. Le premier usage télécharge le modèle ; le cache disque se trouve sous `{storagePath}/.cache` (par défaut `~/.opencode-mem/data/.cache`) et représente souvent **des centaines de Mo à ~1–2 Go** par modèle. |
| **Embeddings distants** (`embeddingApiUrl` + `embeddingApiKey`) | RAM ML locale négligeable — seulement la surcharge plugin + Turso. |
| **Base de données / plugin** | Turso sur disque sous `storagePath`. La taille croît avec le nombre de mémoires stockées, pas avec la mémoire GPU. |

Les limites de plateforme ci-dessus s'appliquent toujours (pas de Mac Intel `darwin/x64` ; utilisez Apple Silicon, Linux, Windows ou un endpoint d'embedding distant). Voir [Choisir / configurer les embeddings](#choisir--configurer-les-embeddings).

### Migration depuis les anciens shards SQLite

Les anciens index libSQL/DiskANN ne sont plus convertis automatiquement. Fermez toutes les sessions OpenCode, sauvegardez `storagePath` et lancez `opencode-mem@3.1.1` une fois sur ce même chemin. Vérifiez vos mémoires avant la mise à jour. Cette étape est inutile pour les bases Turso neuves ou déjà migrées.

Checklist complète 2.x→3.0 : [docs/MIGRATION-3.0.md](https://github.com/tickernelz/opencode-mem/blob/40ba2ff/docs/MIGRATION-3.0.md).

Sur macOS et Linux, plusieurs sessions OpenCode peuvent partager le même `storagePath` via le `multiprocess_wal` expérimental de Turso (tous les processus doivent utiliser le même mode — redémarrez toutes les sessions après la mise à niveau). Sur Windows, le moteur rejette ce drapeau, si bien qu'une seule session OpenCode à la fois peut posséder les bases de mémoires.

`tursoMultiprocessWal: false` ouvre plutôt en mode propriétaire unique : les autres processus échouent alors avec `database is locked` au lieu de partager le store. C'est le choix le plus sûr si des outils étrangers au plugin touchent les mêmes fichiers, car un processus SQLite externe _en écriture_ périme l'index WAL de Turso et sa propre écriture suivante est silencieusement perdue. `tursoAutoHeal` (par défaut `true`) déplace les fichiers annexes d'index `-shm`/`-tshm` d'un store vers `storagePath/recovery/<db>-<timestamp>/` et réessaie une fois quand une ouverture échoue avec un index WAL périmé, après avoir vérifié une copie de la base principale. Un `-wal` non vide n'est jamais déplacé, donc les transactions validées mais non checkpointées survivent ; seul un `-wal` absent ou de 0 octet est retiré. Les sessions concurrentes sérialisent la réparation via `storagePath/recovery/<db>.lock`.

Si un shard devient incompatible (par exemple après un changement d'`embeddingDimensions`), les écritures sont bloquées et la base originale reste intacte. Utilisez la migration re-embed de l'interface web pour construire et vérifier un remplacement avant qu'il ne soit mis en place. L'ancien shard reste disponible sous `<shard>.db.pre-reembed-<pid>-<timestamp>.bak`. Les migrations manuelles de dimensions utilisent `.turso-operation.lock` ; les autres processus du plugin refusent les nouvelles écritures de mémoires jusqu'à la fin de la migration.

## Migrations de schéma

Les shards Turso locaux et les bases auxiliaires (`metadata.db`, `user-prompts.db`, `user-profiles.db`, `ai-sessions.db`) sont mis à niveau avec des migrations `PRAGMA user_version` ordonnées dans `src/storage/turso/schema-migrations.ts`. Les migrations sont idempotentes : le démarrage du plugin n'applique que les versions en attente.

## Premiers pas

Pour OpenCode v2, ajoutez le paquet à la liste native `plugins` :

```jsonc
{
  "plugins": ["opencode-mem@3"],
}
```

OpenCode charge aussi automatiquement le compagnon `./tui` du paquet pour que les toasts d'auto-capture / de profil / d'erreur s'affichent dans le TUI (les plugins serveur ne peuvent pas appeler `ui.toast` directement). Pas besoin d'une deuxième entrée dans `plugins`. Si vous utilisez un TUI CLI seul face à un serveur OpenCode distant, enregistrez `opencode-mem/tui` dans la liste de plugins de ce CLI (par exemple `cli.json`) pour que le compagnon puisse s'abonner aux événements RPC de toast.

Préférez `opencode-mem@3` pour rester sur la ligne 3.x plutôt que `@latest` : OpenCode installe et recharge à chaud les plugins écrits `name@latest` (et les plages semver) au démarrage et environ toutes les 24 h, y compris d'un major à l'autre (`2.x` → `3.0`). Ce chemin hôte **ne lit pas** `autoUpdate` dans `opencode-mem.jsonc`. Restez en 2.x avec `opencode-mem@2` ou `opencode-mem@latest-2`. Une version exacte (p. ex. `opencode-mem@3.0.4`) n'est pas installée automatiquement par OpenCode.

Avec `autoUpdate: true` (par défaut), dans les wrappers OpenCode compatibles (`@latest` ou plage de versions), le plugin se limite à consulter npm et à vous signaler les nouvelles versions. Il ignore les versions exactes comme `opencode-mem@3.0.4`. Il ne vide jamais le cache et n’installe aucune mise à jour. OpenCode gère les mises à jour. Pour DiskANN, utilisez d’abord `opencode-mem@3.1.1` — voir [docs/MIGRATION-3.0.md](https://github.com/tickernelz/opencode-mem/blob/40ba2ff/docs/MIGRATION-3.0.md).

### Contexte mémoire automatique sur OpenCode v2

Le plugin v2 fournit le contexte mémoire automatique via le contexte système du modèle. Ces blocs ne sont pas ajoutés au prompt utilisateur rédigé ni stockés dans la transcription du chat. Le contexte mémoire se rafraîchit à chaque tour utilisateur rédigé pour rester aligné avec le prompt (`recall: "relevant"` / `"both"`, issue #460).

Après un redémarrage de l'hôte ou du plugin, une session reprise reconstruit son contexte depuis le store de mémoires actuel à sa prochaine requête au modèle, même si aucun nouveau prompt utilisateur n'arrive. Le contexte reconstruit peut différer de l'original à mesure que les mémoires et le profil évoluent. La restauration ne capture pas de prompt utilisateur synthétique et ne stocke pas de deuxième copie du texte des mémoires dans le stockage de plugins d'OpenCode. La compaction invalide le contexte automatique en cache ; la restauration existante de mémoire de compaction continue aussi de s'exécuter.

### Utiliser un checkout local

Pour exécuter le plugin depuis un checkout local des sources plutôt que la release npm, faites `bun install && bun run build` dans le checkout, puis pointez la liste `plugins` vers le répertoire du checkout :

```jsonc
{
  "plugins": ["/absolute/path/to/opencode-mem"],
}
```

Pointez vers la racine du paquet, pas vers `dist/` ni un fichier seul. OpenCode résout un plugin répertoire en se repliant sur `<directory>/index` (OpenCode ne lit pas les `exports`/`main` du `package.json` pour un spec de chemin dans les releases actuelles), donc ce dépôt livre un mince `index.js` racine qui ré-exporte le point d'entrée v2 buildé depuis `dist/plugin.js`, et un `tui.js` racine qui ré-exporte `dist/tui.js` pour le compagnon TUI. Un chemin vers un fichier est rejeté (`configured plugin path must be a directory`), et un répertoire sans `index.js` racine est ignoré silencieusement.

### Chiffrement optionnel de la base au repos

Activez le chiffrement AES-256-GCM des shards Turso locaux dans `~/.config/opencode/opencode-mem.jsonc` :

```jsonc
{
  "databaseEncryptionEnabled": true,
}
```

Au premier démarrage, le plugin crée `~/.config/opencode/opencode-mem-db.key` (clé hex de 32 octets, `chmod 600`) et migre les shards en clair existants. Remplacez-la avec `"databaseEncryptionKey": "env://OPENCODE_MEM_DB_KEY"` ou `"file://~/path/to.key"` si vous gérez la clé vous-même. Perdre la clé signifie que les bases chiffrées ne peuvent plus être ouvertes. `databaseEncryptionCipher` choisit l'algorithme : `aes256gcm` (par défaut), `aes128gcm`, `aegis256`, `aegis256x2`, `aegis128l`, `aegis128x2` ou `aegis128x4`.

**Windows :** utilisez `%USERPROFILE%\.config\opencode\opencode.json` (par exemple `C:\Users\<you>\.config\opencode\opencode.json`). Ce plugin ne lit **pas** `%APPDATA%` ni `%LOCALAPPDATA%` pour son entrée de plugin OpenCode — placez le fichier sous `.config\opencode` dans votre profil utilisateur, puis redémarrez OpenCode. Si le plugin n'apparaît pas, confirmez ce chemin et redémarrez à nouveau.

Le plugin se télécharge automatiquement au prochain démarrage.

## Utilisation au quotidien

Vous n'avez **pas** besoin de demander à OpenCode de « se souvenir » de choses pour que le plugin fonctionne. Avec les réglages par défaut, la mémoire se construit au fil de votre travail.

### Flux quotidien type

1. Activez le plugin (voir [Premiers pas](#premiers-pas)) et redémarrez OpenCode.
2. Configurez un fournisseur IA pour l'auto-capture — recommandé : `opencodeProvider` + `opencodeModel` (ou `"opencodeModel": "inherit"`). Détails dans [Fournisseur IA de l'auto-capture](#fournisseur-ia-de-lauto-capture).
3. Travaillez normalement dans OpenCode. Quand une session devient inactive, l'auto-capture extrait le contexte technique mémorable et le stocke.
4. Dans les sessions suivantes, les mémoires pertinentes sont injectées dans le contexte (voir les réglages `chatMessage` / compaction). Parcourez-les ou modifiez-les dans l'interface web à `http://127.0.0.1:4747`.
5. Utilisez l'outil `memory` quand vous voulez stocker ou récupérer quelque chose immédiatement (voir [Exemples d'utilisation](#exemples-dutilisation)).

### Mémoire automatique ou manuelle

| Approche | Quand elle s'exécute | Ce que vous faites |
| --- | --- | --- |
| **Auto-capture** (`autoCaptureEnabled: true`, par défaut) | Après des tours de conversation, quand la session devient inactive | Rien — l'extraction est automatique |
| **Manuelle** : outil / commandes `memory` | À la demande | `add`, `search`, `list`, `profile`, `forget`, `list-shards`, `migrate`, `export`, `import`, `help` |

La recherche/ajout/liste manuels fonctionnent même si aucun fournisseur n'est configuré pour l'auto-capture. L'auto-capture et l'apprentissage du profil utilisateur exigent un fournisseur capable de renvoyer une sortie structurée/par appel d'outil.

### Mémoire, AGENTS.md ou Skills

| À stocker dans **memory** | À stocker dans **AGENTS.md** / docs statiques | À stocker en **Skills** (interface web / `skills.db`) |
| --- | --- | --- |
| Décisions propres au projet, schémas de bugs, « on a essayé X et ça a échoué » | Règles et flux de travail stables qui changent rarement | Procédures réutilisables que l'agent charge à la demande |
| Préférences utilisateur découvertes au fil des sessions | Conventions de codage et processus toujours actifs | Packs de skills éditables par l'équipe, partagés via le même stockage |
| Faits qui doivent vous suivre d'un chat à l'autre | Instructions que chaque agent doit voir, indépendamment de la recherche | Outil `skill` natif d'OpenCode (pont plugin V2) |

Règle générale : instructions de projet durables et toujours actives → `AGENTS.md` ; contexte de travail croissant → memory ; procédures réutilisables à la demande → **Skills**.

#### Skills partagés (V2)

- Créez/modifiez des skills dans l'explorateur web (onglet **Skills** à `/skill-library`).
- Persistés dans `skills.db` sous le chemin de stockage du plugin (pas comme vecteurs de mémoire).
- Sur OpenCode **V2**, le plugin enregistre les skills activés via `ctx.skill.transform` pour que l'agent puisse les charger avec l'outil natif `skill`.
- Catalogue HTTP optionnel pour d'autres instances OpenCode : `"skills": ["http://127.0.0.1:4747/skills/"]` (sert `/skills/index.json` et `/skills/<id>/<id>.md` — distinct du chemin de l'interface).
- REST : `GET/POST /api/v2/skills`, `GET/PUT/DELETE /api/v2/skills/:id`.

### Statistiques de santé

L'onglet **Stats** de l'interface web (à `/stats`) montre la santé du système de mémoire en un coup d'œil : totaux par portée, comptes de mémoires par shard avec avertissements de shards périmés/manquants et un indicateur de duplication par tags identiques, la version active du profil utilisateur, et une série d'activité sur 14 jours (captures, captures ignorées, injections de profil/compaction et erreurs regroupées par message) analysée depuis les journaux structurés du plugin dans `~/.opencode-mem/`. C'est en lecture seule — `GET /api/v2/stats` — et chaque section se dégrade si une base est indisponible, si bien que le reporting continue pendant les incidents.

### Extraction intelligente de mémoires à partir des prompts

Cette expression de la liste des fonctionnalités désigne l'**auto-capture** : après une conversation, une requête IA en arrière-plan résume le travail technique et le sauvegarde comme mémoire. Aucun prompt spécial de votre part n'est requis. Elle utilise `opencodeProvider` / `opencodeModel` s'ils sont définis, sinon le repli manuel `memoryProvider`.

L'auto-capture utilise des résultats d'outils textuels bornés en plus du texte de l'assistant. Le statut d'invocation n'est pas la preuve qu'une commande, un test ou une tâche a réussi : les résumés doivent distinguer les plans, les tentatives, les échecs, les résultats observés et les affirmations non vérifiées. Les leçons utiles d'échec/de récupération peuvent être mémorisées ; les échecs de commandes routiniers n'ont pas besoin de produire des mémoires.

Les résultats d'outils sont filtrés pour la confidentialité avant troncature, limités à 2 Kio par résultat et 16 Kio pour tout le bloc de preuves d'outils (ou moins sous un petit budget de contexte). Jusqu'à 32 appels sont conservés, en préservant les tentatives anciennes et récentes et en marquant explicitement les omissions. Les pièces jointes, les métadonnées arbitraires et les journaux complets ne sont pas importés. Cela n'ajoute pas de nouveau store de preuves ; les bornes/expirations existantes de récupération de sessions supprimées restent inchangées. Ces extraits sont des preuves partielles, pas un vérificateur, et les résumés du modèle peuvent encore être faux.

Les résumés de capture générés sont limités à 8 Kio UTF-8, avec au plus huit tags de 64 octets. Les réponses surdimensionnées empruntent le chemin de repli/réessai existant plutôt que de tronquer silencieusement une réserve sur le résultat ; les réécritures update-on-capture surdimensionnées se replient sur l'ajout du brouillon borné. Ces limites s'appliquent avant l'embedding/le stockage des mémoires, pas à tout le trafic de réponses du fournisseur. Les fournisseurs externes conservent les requêtes et réponses brutes dans leur historique de session existant (expiration par défaut de sept jours), avant la validation de capture. Les preuves d'outils dans les requêtes sont bornées, mais cela ne borne pas les réponses brutes du fournisseur ; les réessais conservent des copies séparées et le nettoyage doit s'exécuter. Ce n'est pas un plafond global de taille de base, et supprimer des lignes ne réduit pas nécessairement immédiatement les fichiers DB/WAL. Aucune mémoire historique ni aucun réglage d'historique fournisseur n'est modifié.

**Planification du résumé.** L'auto-capture temporise après l'événement de fin d'exécution de la session (debounce) : le résumé s'exécute `autoCaptureIdleDelayMs` après le dernier tour (défaut `10000`, borné à `0..3600000`). Augmentez cette valeur — par exemple `1200000` (20 minutes) — quand le modèle de résumé est le même que celui que vous utilisez en interaction et que les captures d'arrière-plan n'arrêtent pas de se mettre à sa suite. Avec `autoCaptureIdleResetOnPrompt: true` (activation explicite), un résumé en attente est abandonné quand vous envoyez un nouveau prompt dans cette session, au lieu de s'exécuter quand même : le résumé n'est pas urgent pendant que vous travaillez, et la prochaine période d'inactivité réarme le délai. Rien n'est sauté — les prompts restent en attente et la prochaine capture (ou le balayage de récupération au démarrage après un redémarrage) les couvre. Supprimer une session capture toujours immédiatement, et l'arrêt du plugin efface les minuteurs en attente.

### Profil utilisateur

Le **profil utilisateur** est un résumé distinct et trans-projets de votre façon de travailler (préférences, habitudes). Il est mis à jour à intervalle (`userProfileAnalysisInterval`, par défaut tous les 10 prompts analysés), affiché dans la vue profil de l'interface web, et lisible via `memory({ mode: "profile" })`. Vous ne le remplissez pas à la main en usage normal — l'apprentissage du profil le remplit quand un fournisseur est prêt. La langue de sortie suit `autoCaptureLanguage` (par défaut `"auto"`, reflétant la langue de vos prompts), le même réglage que pour les mémoires auto-capturées.

**« No profile found. Keep chatting to build your profile. »** est l'état vide attendu, pas un crash. L'apprentissage du profil exige :

1. Une auto-capture en marche avec un fournisseur joignable (`opencodeProvider` + `opencodeModel`, ou un repli manuel complet avec `memoryModel` + `memoryApiUrl`).
2. Assez de prompts de session depuis la dernière analyse — au moins `userProfileAnalysisInterval` (par défaut **10**).
3. Que ce fournisseur supporte la sortie structurée/par appel d'outil (même exigence que l'auto-capture).

Si vous avez discuté un moment et voyez encore ce message, vérifiez que l'auto-capture se déclenche bien dans les journaux et que le fournisseur configuré réussit (une analyse de profil en échec ne se cache plus derrière un état vide générique quand le fournisseur renvoie une erreur).

### Interface web

Ouvrez `http://127.0.0.1:4747` pour parcourir la chronologie mémoires–prompts, inspecter les captures et gérer le profil utilisateur. L'interface a cinq vues : **Mémoires du projet** (`/project-memories`), **Profil utilisateur** (`/user-profile`), **Bibliothèque de skills** (`/skill-library`), **Coffre Markdown** (`/markdown-vault`) et **Stats** (`/stats`). Changez le port avec `webServerPort`, ou mettez `webServerEnabled: false` pour tourner sans interface web. Si vous liez le serveur au-delà du loopback, voir [Authentification Basic HTTP de l'interface web](#authentification-basic-http-de-linterface-web).

La chronologie montre chaque mémoire et chaque prompt une seule fois. Si plusieurs prompts de capture se réfèrent à une même mémoire, son prompt actuel lui est apparié quand il est disponible sur la page ; les prompts antérieurs restent visibles comme entrées séparées.

## Exemples d'utilisation

```typescript
memory({ mode: "add", content: "Le projet utilise une architecture microservices" });
memory({ mode: "search", query: "décisions d'architecture" });
memory({ mode: "search", query: "décisions d'architecture", scope: "all-projects" });
memory({ mode: "profile" });
memory({ mode: "list", limit: 10 });
memory({ mode: "list-shards" });
memory({ mode: "migrate", fromPath: "/old/path/to/project" });
memory({ mode: "export", outputPath: "./memories.json" });
memory({ mode: "import", inputPath: "./memories.json" });
```

Accédez à l'interface web à `http://127.0.0.1:4747` pour parcourir et gérer visuellement les mémoires.

**Sécurité de liaison réseau :** gardez `webServerHost` sur `127.0.0.1` sauf si vous exposez intentionnellement l'interface. Une liaison à `0.0.0.0` (ou tout hôte non loopback) exige `webServerApiToken` ; toutes les requêtes `/api/*` doivent alors envoyer `Authorization: Bearer <token>` ou `X-Opencode-Mem-Token`. Ouvrez l'interface avec `?apiToken=<token>` pour que le navigateur le stocke et l'envoie.

Les migrations de dimensions génèrent d'abord chaque nouvel embedding, les importent dans un shard temporaire indexé, vérifient le nombre de lignes, et ne remplacent qu'ensuite le fichier original. Les migrations en échec laissent le shard source intact.

## Configuration essentielle

Configurez dans `~/.config/opencode/opencode-mem.jsonc` :

**Windows :** `%USERPROFILE%\.config\opencode\opencode-mem.jsonc` (même répertoire `.config\opencode` que ci-dessus — pas AppData). Le stockage par défaut se résout en `%USERPROFILE%\.opencode-mem\data` (la forme `~` se déploie aussi vers votre home utilisateur sur Windows).

Au premier démarrage, le plugin crée une configuration minimale. Pour les options avancées, voir [`opencode-mem.example.jsonc`](../../opencode-mem.example.jsonc).

Options de premier niveau couramment ajustées :

| Option | Défaut | Rôle |
| --- | --- | --- |
| `storagePath` | `"~/.opencode-mem/data"` | Où vivent les bases de mémoires. |
| `webServerEnabled` / `webServerPort` / `webServerHost` | `true` / `4747` / `"127.0.0.1"` | Interrupteur du serveur de l'interface web, port et adresse de liaison. |
| `autoCaptureEnabled` | `true` | Résume les sessions inactives en mémoires (nécessite un fournisseur, voir [Fournisseur IA de l'auto-capture](#fournisseur-ia-de-lauto-capture)). |
| `autoCaptureIdleDelayMs` / `autoCaptureIdleResetOnPrompt` | `10000` / `false` | Délai d'inactivité avant l'exécution de ce résumé, et si le retour dans la session abandonne une exécution en attente. |
| `similarityThreshold` / `maxMemories` | `0.6` / `10` | Score de similarité minimal et nombre maximal de résultats pour la recherche de mémoires. |
| `injectProfile` | `true` | Injecte le profil utilisateur (préférences, schémas, flux de travail) dans le contexte IA. |
| `deduplicationEnabled` / `deduplicationSimilarityThreshold` | `true` / `0.9` | Détecte et retire les mémoires en double. |
| `autoCleanupEnabled` / `autoCleanupRetentionDays` | `true` / `30` | Au plus une fois par jour, supprime les prompts plus vieux que la fenêtre de rétention et les mémoires non mises à jour dans cette fenêtre. Les mémoires épinglées sont conservées. |
| `showAutoCaptureToasts` / `showUserProfileToasts` / `showErrorToasts` | `true` | Toasts pour l'auto-capture, les mises à jour du profil et les erreurs. |
| `autoUpdate` | `true` | Consulte npm et signale les nouvelles versions uniquement dans les wrappers OpenCode compatibles. Ignore les versions exactes. OpenCode gère les mises à jour. |

Les limites de contexte du profil sont définies par `userProfileInjectPreferences` (défaut `5`), `userProfileInjectPatterns` (`5`) et `userProfileInjectWorkflows` (`3`). Elles contrôlent le nombre d'éléments injectés dans la conversation LLM, pas le nombre affiché dans l'interface web. Les clés `maxProfileItems` / `userProfileDisplay*` ont été retirées en 3.0 ; utilisez `userProfileInjectPreferences`, `userProfileInjectPatterns` et `userProfileInjectWorkflows`.

### [Backend coffre Markdown (`memoryBackend`)](../../docs/fr/configuration.md#backend-coffre-markdown-memorybackend)

### [Capture et injection des messages de chat (`chatMessage`)](../../docs/fr/configuration.md#capture-et-injection-des-messages-de-chat-chatmessage)

### [Mise à jour à la capture (optionnel)](../../docs/fr/configuration.md#mise-à-jour-à-la-capture-optionnel)

### [Dreaming (consolidation optionnelle des mémoires)](../../docs/fr/configuration.md#dreaming-consolidation-optionnelle-des-mémoires)

### [Choisir / configurer les embeddings](../../docs/fr/configuration.md#choisir--configurer-les-embeddings)

### [Portée des mémoires](../../docs/fr/configuration.md#portée-des-mémoires)

### [Authentification Basic HTTP de l'interface web](../../docs/fr/configuration.md#authentification-basic-http-de-linterface-web)

### [Partager une mémoire de projet entre des dépôts imbriqués](../../docs/fr/projects.md#partager-une-mémoire-de-projet-entre-des-dépôts-imbriqués)

### [Déplacer ou récupérer des mémoires de projet](../../docs/fr/projects.md#déplacer-ou-récupérer-des-mémoires-de-projet)

### [Fournisseur IA de l'auto-capture](../../docs/fr/providers.md#fournisseur-ia-de-lauto-capture)

## Exports publics de sous-chemins

En plus de l'entrée principale du plugin, `opencode-mem` expose un sous-chemin stable que d'autres plugins opencode peuvent importer directement. Cela évite d'avoir à rétro-concevoir les conventions de tags de conteneur en écrivant des outils tiers qui lisent ou écrivent dans le même store de mémoires.

### `opencode-mem/tags`

Aides canoniques aux tags de conteneur. Les mêmes fonctions qu'opencode-mem utilise lui-même pour borner les mémoires auto-capturées.

```ts
import { getProjectTagInfo, getUserTagInfo, getTags } from "opencode-mem/tags";

// Tag de projet canonique dérivé du cwd (URL du remote git si présente, sinon
// le chemin racine du projet). Format : `opencode_project_<sha16>`.
const projectTag = getProjectTagInfo(process.cwd()).tag;

// Tag utilisateur canonique dérivé de `git config user.email`.
// Format : `opencode_user_<sha16>`.
const userTag = getUserTagInfo().tag;

// Les deux à la fois.
const { user, project } = getTags(process.cwd());
```

Les tags produits par ces aides correspondent à ce que l'auto-capture écrit, si bien que les plugins tiers qui appellent `POST /api/v2/memories` atterrissent dans les mêmes shards que le reste du système comprend déjà. Les tags faits main dont la sous-chaîne n'est pas `_project_` ou `_user_` finissent dans des shards fantômes que `/api/v2/stats` et `/api/v2/memories` filtrent silencieusement — utiliser ces aides évite cet écueil.

## Développement et contribution

Buildez et testez localement :

```bash
bun install
bun run build
bun test
bun run check
```

`bun run check` exécute `format:check`, `lint` et `typecheck` ; `bun run format` réécrit le formatage.

Les [docs](https://opencode-mem.zhafron.my.id/docs/) sont générées depuis ce README, les guides sous `docs/` et les traductions sous `.github/i18n/` ; la [page d'accueil](https://opencode-mem.zhafron.my.id) vit dans `github-site/src/`. Chaque titre du README doit être mappé à une page de docs dans `github-site/docs-map.json`, sinon le build du site échoue. Buildez le site localement avec `cd github-site && bun install && bun run build`.

Ce projet cherche activement des contributions pour devenir le plugin de mémoire de référence pour les agents de codage IA. Que vous corrigiez des bugs, ajoutiez des fonctionnalités, amélioriez la documentation ou élargissiez le support des modèles d'embedding, vos contributions sont essentielles. La base de code est bien structurée et prête à être enrichie. Ouvrez des issues avec les gabarits Issue ou Feature request, et remplissez le gabarit de pull request quand vous soumettez une PR — nous examinons et fusionnons les contributions rapidement.

**Traductions du README :** `README.md` (anglais) est la source de vérité. Quand vous changez son contenu, mettez à jour les fichiers sous `.github/i18n/` (`README.de.md`, `README.zh.md`, `README.ar.md`, `README.tr.md`, `README.nl.md` et `README.fr.md`) pour qu'ils correspondent.

## Licence et liens

Licence MIT - voir le fichier LICENSE

- **Site web** : https://opencode-mem.zhafron.my.id
- **Docs** : https://opencode-mem.zhafron.my.id/docs/
- **Dépôt** : https://github.com/tickernelz/opencode-mem
- **Issues** : https://github.com/tickernelz/opencode-mem/issues
- **npm** : https://www.npmjs.com/package/opencode-mem
- **Plateforme OpenCode** : https://opencode.ai

Inspiré par [opencode-supermemory](https://github.com/supermemoryai/opencode-supermemory)