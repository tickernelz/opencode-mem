## Partager une mémoire de projet entre des dépôts imbriqués

Par défaut, un projet est identifié par son dépôt git englobant, si bien que chaque dépôt git physique obtient son propre store de mémoires isolé. C'est incorrect pour les espaces de travail multi-dépôts — arborescences gérées par [`repo`](https://gerrit.googlesource.com/git-repo/+/HEAD/Docs/manual-repo.md) de Google, monorepos, ou toute disposition où plusieurs dépôts git imbriqués appartiennent à un seul projet logique — car chaque sous-dépôt serait cloisonné.

Déposez un fichier marqueur **`.opencode-mem-project`** vide à la racine de l'espace de travail :

```
my-workspace/
├── .opencode-mem-project   ← racine de l'espace de travail
├── kernel/                 (dépôt git propre)
├── userspace/              (dépôt git propre)
└── tools/                  (dépôt git propre)
```

Toute session démarrée n'importe où sous le marqueur se résout alors sur cette racine et partage un seul store de mémoires, quel que soit le sous-dépôt où vit le répertoire de travail :

```sh
touch ~/my-workspace/.opencode-mem-project
```

Le marqueur est recherché en remontant depuis le répertoire de travail que chaque chemin de code passe déjà (le répertoire de travail du plugin, le `process.cwd()` de l'API web), si bien que l'identité est **pilotée par le répertoire et indépendante du processus**. Elle ne repose pas sur des variables d'environnement ni une valeur de config globale, qui seraient peu fiables ici : opencode-mem tourne sur plusieurs processus opencode qui partagent un seul serveur web, et seuls certains de ces processus portent une variable d'environnement donnée. Avec le marqueur, la racine du projet est toujours dérivée de l'endroit où la session tourne réellement.

Le marqueur a priorité sur la détection git. Quand il est présent, le remote git propre du sous-dépôt est intentionnellement ignoré (il ne décrirait qu'un seul dépôt imbriqué). Sans marqueur, le comportement est inchangé (identité basée sur git).

## Déplacer ou récupérer des mémoires de projet

opencode-mem indexe les shards de projet par un hachage de l'identité du projet. Déplacer un dépôt (migration d'OS, réorganisation de chemins, passage d'un montage Windows à un chemin natif) peut donc orpheliner l'ancien shard sous `~/.opencode-mem/data/projects/` tandis qu'un nouveau shard vide est créé pour le nouveau chemin.

Ce sont des appels de l'outil `memory` d'OpenCode avec des arguments JSON, pas des commandes à lancer dans un terminal. La notation style issue `memory migrate --from ...` correspond à `memory({ mode: "migrate", fromPath: "..." })`.

**1. Déplacement local quand vous connaissez encore l'ancien chemin**

Ouvrez OpenCode dans le **nouveau** répertoire du projet. Le projet cible ne doit pas déjà contenir de mémoires (la migration s'interrompt sans changement en cas de conflit). Prévisualisez la source, la destination et les actions sur les fichiers détectées avant de changer quoi que ce soit :

```typescript
memory({ mode: "migrate", fromPath: "/old/path/to/project", dryRun: true });
memory({ mode: "migrate", fromPath: "/old/path/to/project" });
```

Par sécurité, la migration refuse une source dont le répertoire de projet stocké existe encore. Si vous voulez intentionnellement déplacer une source active, inspectez d'abord la sortie du dry-run puis passez `allowLinkedSource: true`. Les fichiers du shard source original sont conservés comme sauvegardes horodatées `*.pre-path-migrate-*.bak`.

**2. L'ancien chemin a disparu — découvrez d'abord le shard orphelin**

```typescript
memory({ mode: "list-shards" });
memory({ mode: "migrate", fromHash: "fa645294d88bbae2" });
```

`list-shards` rapporte chaque hachage de projet, le `projectPath` stocké, le nombre de mémoires et le statut (`current`, `linked`, `orphaned`, `missing-file`, `empty` ou `ambiguous`). `fromHash` est le `scopeHash` hexadécimal minuscule de 16 caractères renvoyé par cet appel. Préférez-le quand l'ancien répertoire n'existe plus ou que plusieurs shards contiennent le même chemin stocké, car les identités basées sur git ne peuvent pas toujours être recalculées depuis un chemin absent.

**3. Sauvegarde / restauration entre machines**

```typescript
// sur la machine source / l'ancien checkout
memory({ mode: "export", outputPath: "./memories.json" });

// sur la machine de destination / le nouveau checkout
memory({ mode: "import", inputPath: "./memories.json", dryRun: true });
memory({ mode: "import", inputPath: "./memories.json" });
```

L'export écrit un document JSON versionné sans vecteurs. L'import remappe les mémoires sur le projet actuel et recalcule les embeddings avec le modèle actuellement configuré. L'import ajoute des mémoires à un projet existant, mais des identifiants de mémoire en double interrompent tout l'import avant écriture ; cela diffère de `migrate`, qui exige une cible vide.

Les fichiers d'export sont en clair et peuvent contenir du contenu de mémoires, des noms/adresses e-mail d'utilisateurs, des URL de dépôts et des chemins de projet absolus. Stockez-les comme d'autres sauvegardes sensibles et supprimez-les quand ils ne sont plus nécessaires. Les entrées entièrement privées sont omises, et les profils utilisateur et l'historique de prompts ne sont pas inclus. Le document contient `schemaVersion: 1` ; les imports rejettent les versions de schéma plus récentes non prises en charge plutôt que de deviner.
