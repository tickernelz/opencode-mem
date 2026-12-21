## Fournisseur IA de l'auto-capture

L'auto-capture exécute une requête IA en arrière-plan pour résumer le travail technique et le sauvegarder comme mémoire. Elle a besoin de l'une des configurations de fournisseur ci-dessous.

**Recommandé :** utilisez un fournisseur déjà authentifié dans opencode et qui supporte la sortie structurée :

```jsonc
"opencodeProvider": "anthropic",
"opencodeModel": "claude-haiku-4-5-20251001",
```

Le plugin émet des requêtes à sortie structurée vers l'API de session d'opencode au lieu d'appeler directement les endpoints du fournisseur, si bien qu'opencode possède l'authentification, le rafraîchissement des jetons et le routage des fournisseurs. Le nom du fournisseur doit correspondre à une entrée d'`opencode providers list`, et le modèle choisi doit supporter la sortie JSON structurée via opencode.

Optionnellement, épinglez une variante de raisonnement du modèle avec `"opencodeVariant": "xhigh"` (p. ex. pour grok-4.7). Elle s'applique aux appels LLM internes du plugin (résumés d'auto-capture, apprentissage du profil, nettoyage du profil), y compris quand `opencodeModel` vaut `"inherit"`, pour que le travail d'arrière-plan puisse utiliser un niveau de raisonnement différent de la session interactive.

Les modèles de raisonnement lents (ou les très gros prompts de profil) peuvent dépasser le budget de sortie structurée par défaut de 90 s. Définissez `"opencodeTimeoutMs"` (millisecondes) pour l'étendre pour les appels internes à sortie structurée (résumés d'auto-capture, apprentissage du profil) — p. ex. `"opencodeTimeoutMs": 180000` pour 3 minutes. Les valeurs sont bornées à 10000..600000 ; le défaut reste 90000. Les chaînes numériques sont converties.

Les timeouts de nettoyage du profil sont séparés : le nettoyage API externe/manuel vaut 60 s par défaut via `"userProfileCleanupTimeoutMs"` (même borne 10000..600000 ; p. ex. `"userProfileCleanupTimeoutMs": 180000`). Le nettoyage via session OpenCode garde un budget fixe de 300 s. Le timeout d'inactivité HTTP Node est dérivé comme `max(userProfileCleanupTimeoutMs, 300000) + 30000`, et le fetch Web UI de `/ai-cleanup` autorise jusqu'à 630 s pour qu'aucune couche ne sous-coupe une échéance externe relevée.

Fournisseurs pris en charge : tout fournisseur listé par `opencode providers list` (p. ex. `anthropic`, `openai`, `github-copilot`, `openrouter`, ...).

Les **modèles gratuits / Zen intégrés** sous l'identifiant de fournisseur `opencode` (p. ex. `big-pickle`) ne peuvent souvent pas exécuter les sessions internes à sortie structurée du plugin — OpenCode peut les rejeter hors du chat interactif. Préférez un fournisseur authentifié d'`opencode providers list`, ou utilisez `"opencodeModel": "inherit"` pour que la capture suive le modèle que vous utilisez déjà dans la session.

Si `autoCaptureEnabled` vaut `true` (défaut) mais que ni `opencodeProvider`/`opencodeModel` ni un repli manuel complet n'est configuré, le plugin journalise un avertissement et affiche un toast au démarrage (quand `showErrorToasts` est activé) pour que la config manquante soit visible sans fouiller les journaux.

Si `opencodeProvider` et `opencodeModel` sont définis, ils ont priorité par défaut sur les réglages manuels `memoryProvider` ci-dessous (`"autoCaptureProviderOrder": "opencode-first"`). Mettez `"autoCaptureProviderOrder": "external-first"` pour préférer l'API manuelle quand les deux sont configurés (utile quand l'API de session de l'hôte est occupée/lente) ; l'autre canal sert de repli. Abaissez `"opencodeTimeoutMs"` pour basculer plus tôt hors du canal opencode.

**Suivre le modèle de la session :** mettez `"opencodeModel": "inherit"` pour utiliser un modèle OpenCode concret au moment de l'appel plutôt qu'un identifiant épinglé. Pour l'**auto-capture**, chaque prompt est enregistré via le hook `chat.params` et la requête de capture réutilise le fournisseur/modèle de ce prompt. Pour l'**apprentissage du profil** et les autres chemins à sortie structurée (qui ne sont pas liés à un seul message utilisateur), `inherit` réutilise d'abord le dernier modèle rapporté par l'hôte sur `chat.params` / le hook de contexte V2, puis se replie sur la liste récente `model.json` d'OpenCode quand elle est présente (en préférant l'`opencodeProvider` configuré). OpenCode v2 n'écrit plus `model.json`, si bien que le modèle de session en processus y est le repli principal. Envoyer l'identifiant de modèle littéral `inherit` n'est jamais valide et causait auparavant `ProviderModelNotFoundError: Model not found: <provider>/inherit` sur ces chemins. `opencodeProvider` reste requis comme porte de config normale.

**Repli :** configuration API manuelle (si vous n'utilisez pas opencodeProvider) :

```jsonc
"memoryProvider": "openai-chat",
"memoryModel": "vendor/fast-model",
"memoryApiUrl": "https://llm.example.com/v1",
"memoryApiKey": "env://MY_GATEWAY_API_KEY",
```

**Formats de clé API :**

```jsonc
"memoryApiKey": "sk-..."
"memoryApiKey": "file://~/.config/opencode/api-key.txt"
"memoryApiKey": "env://OPENAI_API_KEY"
```

Modes manuels de `memoryProvider` :

- `openai-chat` : API compatible OpenAI Chat Completions avec appel d'outils/de fonctions. Cela peut fonctionner avec des proxys compatibles comme LiteLLM uniquement quand le modèle amont choisi et le proxy préservent les appels d'outils.
- `openai-responses` : API OpenAI Responses avec sortie par appel de fonction.
- `anthropic` : API Anthropic Messages avec utilisation d'outils.
- `minimax` : endpoint MiniMax compatible Anthropic Messages. Mettez `memoryApiUrl` sur l'endpoint global (`https://api.minimax.io`) ou l'[endpoint Chine](https://platform.minimaxi.com/docs/api-reference/text-anthropic-api.md) (`https://api.minimax.cn`) ; le chemin `/anthropic/v1/messages` et l'en-tête `x-api-key` sont appliqués automatiquement. Utilisez `MiniMax-M3.1-Flash` (recommandé) ou `MiniMax-M3`, tous deux avec un contexte de 1 000 000 de jetons. Flash réfléchit toujours ; mettez optionnellement `memoryExtraParams` à `{ "output_config": { "effort": "max" } }` avec `low`, `medium`, `high`, `xhigh` ou `max` (défaut). Flash rejette la réflexion désactivée et l'effort `none`, et ne supporte pas `service_tier`. La réflexion de M3 est désactivée par défaut sur cet endpoint ; activez-la avec `{ "thinking": { "type": "adaptive" } }`. Les identifiants de modèle restent explicitement configurés ; les identifiants personnalisés ou legacy existants sont transmis inchangés. Voir la [référence de compatibilité MiniMax](https://platform.minimax.io/docs/api-reference/text-anthropic-api.md).

Les anciens identifiants de fournisseurs intégrés compatibles OpenAI restent utilisables comme alias de `openai-chat`. Ils conservent leurs points de terminaison et modèles par défaut ainsi que leurs variables d’environnement pour la clé API, lorsqu’elles sont définies. Aucune modification de configuration n’est nécessaire.

Les requêtes API manuelles transmettent les prompts de capture automatique et de profil, ainsi que le contexte de conversation pertinent, au point de terminaison configuré.

Dépannage :

- Les échecs d'auto-capture ne bloquent pas l'usage manuel de l'outil `memory`.
- L'auto-capture préserve le texte final borné de l'assistant et les résultats d'outils terminaux des événements V1/V2 livrés avant que le résumé différé ne s'exécute. La capture normale au repos préfère toujours la transcription live de l'hôte ; les preuves en attente prêtes sont le repli quand la session a déjà disparu (suppression ou rejeu au démarrage). La récupération est limitée au même projet et utilise le fournisseur de capture normal et la file de claims. Elle ne déduit pas un travail terminé de la seule requête. Supprimer une session OpenCode ne supprime **pas** ces preuves de mémoire en attente ni les mémoires déjà capturées.
- Les preuves en attente sont masquées des balises privées avant persistance (y compris les balises s'étendant sur plusieurs parties de texte final au sein d'un même message assistant) ; le raisonnement, les pièces jointes, les métadonnées brutes du fournisseur, les deltas de streaming et les arguments d'outils sont exclus. Les limites sont 16 Kio par partie, 16 parties par prompt, 256 parties globalement (au plus 4 Mio de texte) et 64 Kio par capture. La troncature est marquée ; les parties les plus anciennes sont évincées quand le budget est dépassé. Les preuves expirent après 24 heures et sont élaguées lors des accès suivants au store. Elles sont effacées quand la capture se termine/est ignorée ou que son prompt est retiré par les chemins existants de suppression/rétention. Ce sont des limites de rétention logiques, pas un effacement sécurisé des sauvegardes SQLite/WAL.
- Les événements V2 sont un flux volatil : les événements déconnectés/manqués, les associations de prompts non résolvables et les preuves perdues par expiration/éviction ne peuvent pas être récupérés. La garantie est la capture à partir de preuves reçues, sauvegardées et checkpointées prêtes par un événement idle/deleted, pas la reconstruction de transcriptions non vues ou précédemment supprimées. Après ce checkpoint, la session est scellée contre les réassociations tardives jusqu'à la prochaine entrée utilisateur rédigée (`session.inbox.delivered`), si bien que les parties en tampon ne peuvent pas rebasculer des preuves prêtes en non-prêtes. Une déconnexion avant le checkpoint terminal laisse les preuves partielles différées jusqu'à un checkpoint ultérieur ; le redémarrage ne suppose pas qu'un travail inachevé est terminé. La capture fige l'entrée livrée au début de l'étape (`session.step.started`) plutôt que de deviner le dernier prompt en file.
- Si l'hôte live rapporte `Session.NotFoundError` (ou que la suppression/le rejeu au démarrage n'a pas de preuves prêtes), la capture journalise `skipped` / `session_not_found`, libère son claim sans backoff ni consommation de réessais, et ignore les recherches dépendant de l'hôte dans ce lot. Les prompts ultérieurs avec des preuves sauvegardées prêtes avancent toujours. Un idle indépendant ultérieur peut réessayer. Les prompts déjà épuisés ne sont pas ressuscités. Les autres échecs conservent leur comportement de réessai existant.
- Les ajouts d'auto-capture utilisent un identifiant stable par projet/prompt pour que le rejeu séquentiel crash/redémarrage réutilise la mémoire antérieure, y compris les enregistrements supprimés doucement, au lieu de l'insérer ou de la ressusciter. Cela ne revendique pas une sémantique distribuée exactement-une-fois pour les opérations optionnelles de mise à jour/remplacement sémantiques ni pour chaque entrelacement de crash multi-processus.
- Si l'auto-capture rapporte qu'un fournisseur n'est pas connecté, confirmez le nom du fournisseur avec `opencode providers list` et configurez d'abord ce fournisseur dans opencode.
- Si un proxy ou un fournisseur personnalisé renvoie du texte brut au lieu d'une sortie structurée/par outil, choisissez un autre modèle/fournisseur ou utilisez l'un des modes de fournisseur manuels ci-dessus.
- `openai-chat`: Pour les modèles qui rejettent `temperature`, ajoutez `"memoryTemperature": false` avec la configuration API manuelle.
- Pour les modèles qui rejettent les appels d'outils forcés (`tool_choice: "required"`, p. ex. certains modes de réflexion), ajoutez `"forceToolChoice": false` avec `openai-chat`.
- Pour `opencodeProvider` / `opencodeModel` (p. ex. DeepSeek V4 thinking), OpenCode envoie toujours un `tool_choice` forcé pour la sortie structurée. opencode-mem désactive la réflexion sur l'agent interne `opencode-mem-structured` (et la ré-applique dans `chat.params` après fusion de variante) pour que l'auto-capture et l'apprentissage du profil puissent aboutir. Votre agent de chat interactif est inchangé. Si la capture échoue encore avec une erreur de réflexion/`tool_choice`, choisissez un modèle sans réflexion pour `opencodeModel` ou configurez un repli manuel complet (`memoryModel` + `memoryApiUrl`).
- **`opencode-claude-auth` / Claude Code :** l'auto-capture utilise OpenCode avec votre fournisseur `anthropic` authentifié. Le `format: json_schema` forcé boucle souvent avec Claude-auth, si bien qu'opencode-mem utilise un chemin **texte-JSON** préservant l'authentification pour `opencodeProvider: "anthropic"` (pas d'outils `StructuredOutput` forcés ; la réponse est analysée avec Zod). Un watchdog d'étape interrompt toujours les sessions internes emballées après 2 étapes. Si la capture échoue encore, configurez un repli manuel complet à clé API Anthropic (`memoryProvider: "anthropic"` + `memoryModel` + `memoryApiUrl` + `memoryApiKey`) — l'OAuth Claude Pro/Max ne peut pas être réutilisé hors d'OpenCode.
- **Plateformes non prises en charge :** les Mac Intel (`darwin/x64`) ne sont pas pris en charge — `@tursodatabase/database` et les releases figées d'`onnxruntime-node` (`1.31.1` épinglée) ne livrent pas de binding natif x64. Utilisez Apple Silicon, Linux ou Windows, ou un endpoint d'embedding distant via `embeddingApiUrl` + `embeddingApiKey`. MLX n'est pas pris en charge.
