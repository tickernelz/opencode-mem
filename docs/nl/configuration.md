## Markdown-vault-backend (`memoryBackend`)

Standaard leven herinneringen alleen in Turso onder `storagePath`. Optioneel kun je een **generieke Markdown-map** als bron van waarheid zetten (Obsidian-/Raneto-compatibele platte `.md`-bestanden — geen Obsidian-specifieke integratie):

```jsonc
{
  "memoryBackend": "markdown",
  "markdownPath": "~/Documents/LLM-Wiki",
}
```

| Sleutel         | Standaard    | Wat het doet                                                                                                                                 |
| --------------- | ------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `memoryBackend` | `"database"` | `"database"` houdt content in Turso. `"markdown"` gebruikt alle `.md`-bestanden onder `markdownPath` als bron van waarheid.                  |
| `markdownPath`  | —            | Vereist wanneer `memoryBackend` `"markdown"` is. Absoluut of `~/…`-pad naar de vault-map. Geen aparte memory-submap — het pad _is_ de store. |

Wanneer Markdown-modus aan staat:

- Door de plugin gemaakte herinneringen worden als `{id}.md` met YAML-frontmatter + body geschreven.
- Bestaande notities in de map (elke Markdown-paginastijl) worden geïmporteerd/geïndexeerd; Turso is alleen een herbouwbare semantic-search-index.
- Bestandsadds/bewerkingen/verwijderingen worden bewaakt en opnieuw geïndexeerd; de web-UI toont alleen in deze modus een **Markdown**-sidebarpagina (status, bestandenlijst, reindex).
- Overschakelen naar Markdown herbouwt de index vanuit de map. Rijen die alleen in de database staan en geen bijpassend bestand hebben, worden alleen verwijderd na een leesbare, volledige scan van een niet-lege vault. Exporteer eerst met `memory export` als je oude databaseherinneringen wilt bewaren.
- Bij het synchroniseren wordt verwijdering overgeslagen en verschijnt een waarschuwing als de vault ontbreekt, onleesbaar is, slechts gedeeltelijk is gescand of verwerkt, of geen Markdown-bestanden bevat; bestaande geïndexeerde herinneringen blijven behouden. Herstel de vault of los het probleem op en indexeer daarna opnieuw. Wil je de geïndexeerde herinnering van het laatste bestand bewust verwijderen, verwijder die herinnering dan expliciet via de tool of web-UI.
- Bij een gezonde, niet-lege vault worden geïndexeerde herinneringen waarvan de bestanden ontbreken nog steeds permanent verwijderd. Exporteer of maak eerst een back-up: deze beveiligingen vervangen geen back-up en herkennen geen onvolledige synchronisatie die eruitziet als een gezonde, niet-lege vault.

## Chatberichtvastlegging en -injectie (`chatMessage`)

Deze instellingen staan onder de `chatMessage`-sleutel in `~/.config/opencode/opencode-mem.jsonc`:

| Optie                                                  | Standaard        | Wat het doet                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------------------ | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `enabled`                                              | `true`           | Leg geschreven gebruikersprompts vast en injecteer geheugencontext.                                                                                                                                                                                                                                                             |
| `recall`                                               | `"relevant"`     | Hoe geïnjecteerde herinneringen worden gekozen: `"relevant"` embedt het gebruikersbericht en zoekt per beurt; `"both"` vult daarna met Newest-N. Oud `"recent"` mapt naar `"relevant"`. Context wordt bij elke geschreven beurt ververst (issue #460).                                                                          |
| `recallScope`                                          | `"default"`      | Bereik voor auto-recall: `"default"` volgt `memory.defaultScope`, of forceer `"project"` / `"all-projects"`. Bij zoeken in alle projecten krijgen treffers uit het huidige project een kleine similarity-boost.                                                                                                                 |
| `similarityThreshold`                                  | (top-level)      | Optionele ondergrens per injectie; anders wordt de top-level `similarityThreshold` gebruikt.                                                                                                                                                                                                                                    |
| `maxMemories` / `excludeCurrentSession` / `maxAgeDays` | `3` / `true` / — | Hoeveel herinneringen de geïnjecteerde context bevat, of herinneringen uit de huidige sessie worden uitgesloten, en een optionele leeftijdslimiet in dagen.                                                                                                                                                                     |
| `filterInjectedPrompts`                                | `true`           | Sla prompttekst over die door de host of andere OpenCode-plugins is geïnjecteerd (systeemherinneringen, orchestratierichtlijnen, achtergrondtaakmeldingen) zodat die nooit wordt opgeslagen alsof de gebruiker die heeft getypt.                                                                                                |
| `injectionMarkers`                                     | built-ins        | Extra markers die geïnjecteerde blokken identificeren; worden toegevoegd aan de ingebouwde lijst, vervangen die nooit.                                                                                                                                                                                                          |
| `captureChildSessions`                                 | `false`          | Leg prompts vast van orchestrator-childsessies (sessies met een `parentID`, bijv. OpenCode task/subagent-children). Hun “user”-berichten worden door de parent-agent geschreven, niet door jou, en worden standaard niet opgeslagen, auto-captured, gebruikt voor profiel-leren, of van geïnjecteerde geheugencontext voorzien. |

Uitsluitingen op basis van sessie en leeftijd worden toegepast vóór de limiet voor
geïnjecteerde herinneringen. Uitgesloten herinneringen nemen daardoor geen plaatsen
in die voor geschikte herinneringen beschikbaar zijn. Met `chatMessage.maxMemories`
op `0` wordt het injecteren van projectherinneringen uitgeschakeld; het
gebruikersprofiel kan nog steeds worden geïnjecteerd als dit is ingeschakeld.

Geïnjecteerde geheugentags geven `selection="recent"` of `selection="semantic"` aan.
Recente selecties (inclusief fallback en recente aanvulling in `both`) hebben geen
numerieke score. Semantische selecties bevatten een eindige `retrieval_score` wanneer
beschikbaar; dit is een rangschikkingssignaal dat de boost voor het huidige project kan
bevatten, geen waarschijnlijkheid van relevantie of feitelijke juistheid. Ontbrekende of
ongeldige scores worden weggelaten. Dit vervangt het vroegere promptattribuut
`relevance="...%"` zonder de selectie, volgorde, inhoud of herkomst van herinneringen te
wijzigen. Compaction behoudt het bestaande formaat.

Wanneer semantische recall mislukt (bijvoorbeeld omdat embedding niet beschikbaar is),
vallen `relevant` en `both` terug op de bestaande recente lijst met dezelfde
beperkingen voor bereik, aantal, sessie en leeftijd. Een geslaagde zoekopdracht zonder
geschikte treffers blijft leeg in `relevant`; `both` vult zoals gebruikelijk aan met
recente herinneringen. Waarschuwingen over gedeeltelijke shards activeren geen
fallback. Als ook de recente fallback mislukt, blijft recall leeg en niet-fataal. Het
fallbackgedrag bij een ontbrekende query en het verversen per beurt blijven ongewijzigd.

## Update-on-capture (optioneel)

Optioneel pad om herinneringen actueel te houden wanneer feiten veranderen. Met
`updateOnCaptureEnabled: true` embedt auto-capture de nieuwe samenvatting, zoekt
vergelijkbare herinneringen boven `updateOnCaptureSimilarityThreshold` (standaard
`0.75`) en laat het capture-model kiezen tussen `add`, `update` (in-place
herschrijven) of `supersede` (nieuw opslaan + oud soft-deleten naar de prullenbak).
Vastgezette (pinned) herinneringen worden overgeslagen. Standaard uit, zodat
bestaande installaties add-only blijven.

```jsonc
"updateOnCaptureEnabled": true,
"updateOnCaptureSimilarityThreshold": 0.75,
"updateOnCaptureMaxCandidates": 5,
```

Tip: bij `Xenova/nomic-embed-text-v1` verbetert `embeddingUseTaskPrefixes: true`
(en eventueel een lagere recall-`similarityThreshold`) vaak de matchkwaliteit voor
langere herinneringen. In 3.0 is de default `true`; na upgrade opnieuw embedden of `embeddingUseTaskPrefixes: false` zetten.

## Dreaming (optionele geheugenconsolidatie)

Optionele achtergrondpass die **gerelateerde** herinneringen vindt via
`dreaming.relatedThreshold` (standaard `0.75`, onafhankelijk van
`deduplicationSimilarityThreshold`), ze via `opencodeProvider` / `opencodeModel`
met `merge` / `update` / `supersede` / `keep` / `flag` (tegenstrijdigheden)
consolideert, en vervangen rijen soft-deletet naar herstelbare prullenbak.
Vastgezette herinneringen blijven onaangeroerd. Met `dreaming.crossProject: true`
(of `memory.defaultScope: "all-projects"`) groepeert dreaming over projecttags;
user-scope blijft gescheiden. Configureer onder `dreaming` in
`opencode-mem.jsonc` (`enabled` standaard `false`). De web-UI toont **Trash** en
**Dream**. Soft-verwijderde rijen worden na `dreaming.trashRetentionDays` hard
opgeschoond.

## Embeddings kiezen / configureren

Embeddings voeden similarity search voor herinneringen en het gebruikersprofiel. Configureer ze in hetzelfde bestand (`~/.config/opencode/opencode-mem.jsonc`). Er is **geen MLX-backend** — lokale embeddings gebruiken `@huggingface/transformers` met ONNX, niet Apple MLX.

**Lokaal (standaard):** stel alleen `embeddingModel` in. Bij eerste gebruik wordt het model gedownload van Hugging Face en gecached onder `{storagePath}/.cache` (standaard `~/.opencode-mem/data/.cache`). De gewichten blijven geladen tot `embeddingIdleTimeoutMs` inactiviteit (standaard 10 minuten); daarna warmt de volgende geheugenoperatie ze opnieuw op vanuit de lokale cache (ongeveer een seconde, geen nieuwe download). Met `embeddingIdleTimeoutMs: 0` blijven ze geladen zolang het proces draait.

**Remote (OpenAI-compatibel):** stel zowel `embeddingApiUrl` als `embeddingApiKey` in. De plugin roept dan `{embeddingApiUrl}/embeddings` aan met een Bearer-token. `embeddingApiKey` accepteert dezelfde geheime formaten als `memoryApiKey` (`literal`, `env://…`, `file://…`).

**Docker / alleen remote (#525):** `@huggingface/transformers` en `onnxruntime-node` zijn `optionalDependencies` (standaard wel geïnstalleerd). Alleen config verkleint `node_modules` niet — verwijder na install `node_modules/@huggingface/transformers`, `onnxruntime-node` en `onnxruntime-web` (~740 MB). Gebruik niet alleen `install --omit=optional` (verwijdert ook Turso-platformbindings).

| Sleutel                    | Rol                                                                                                                                               |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `embeddingModel`           | Hugging Face-id (lokaal) of API-modelnaam (remote). Standaard: `Xenova/nomic-embed-text-v1`                                                       |
| `embeddingDimensions`      | Optionele override; meestal weglaten — dimensies worden opgezocht uit een ingebouwde map                                                          |
| `embeddingPooling`         | Lokale pooling: `"mean"` (standaard), `"cls"`, of `"last_token"`. Unset → klein known-model-preset of `"mean"`                                    |
| `embeddingQueryPrefix`     | Prefix voor query-task-embeddings. Unset → modelpreset of Nomic wanneer `embeddingUseTaskPrefixes` true is. Expliciete `""` schakelt uit          |
| `embeddingDocumentPrefix`  | Prefix voor document-task-embeddings (zelfde resolutieregels als `embeddingQueryPrefix`)                                                          |
| `embeddingUseTaskPrefixes` | Opt-in Nomic `search_query:` / `search_document:`-prefixes wanneer custom/preset-prefixes unset zijn. Standaard `true`                            |
| `embeddingDtype`           | Optionele lokale ONNX-dtype-override (bijv. `"q8"`, `"fp32"`). Indien gezet, doorgegeven aan transformers.js `pipeline({ dtype })`                |
| `embeddingIdleTimeoutMs`   | Geef het lokale model vrij na dit aantal inactieve milliseconden. Standaard `600000` (10 minuten). `0` houdt het geladen zolang het proces draait |
| `embeddingApiUrl`          | Basis-URL voor een OpenAI-compatibele embeddings-API (geen trailing path voorbij `/v1`)                                                           |
| `embeddingApiKey`          | API-sleutel voor dat endpoint (vereist samen met `embeddingApiUrl`)                                                                               |

Aanbevolen lokale modellen:

| Model                                | Dims | Opmerkingen                                      |
| ------------------------------------ | ---- | ------------------------------------------------ |
| `Xenova/nomic-embed-text-v1`         | 768  | Standaard; meertalig, 8192 context; mean pooling |
| `Xenova/jina-embeddings-v2-base-en`  | 768  | Alleen Engels, 8192 context                      |
| `Xenova/jina-embeddings-v2-small-en` | 512  | Sneller, 8192 context                            |
| `Xenova/all-MiniLM-L6-v2`            | 384  | Zeer snel, 512 context                           |
| `Xenova/all-mpnet-base-v2`           | 768  | Goede kwaliteit, 512 context                     |
| `Xenova/bge-m3`                      | 1024 | Meertalig; auto CLS-pooling                      |
| `intfloat/multilingual-e5-large`     | 1024 | Auto `query:` / `passage:`-prefixes              |

Voorbeeld — remote OpenAI-embeddings:

```jsonc
{
  "embeddingApiUrl": "https://api.openai.com/v1",
  "embeddingApiKey": "env://OPENAI_API_KEY",
  "embeddingModel": "text-embedding-3-small",
}
```

Voorbeeld — lokaal bge-m3 (pooling standaard CLS via preset; override indien nodig):

```jsonc
{
  "embeddingModel": "Xenova/bge-m3",
  // "embeddingPooling": "cls",
  // "embeddingDtype": "q8",
}
```

Wijzigen van `embeddingModel`, dimensies, pooling of task-prefixes kan opnieuw embedden van opgeslagen herinneringen vereisen zodat store- en queryvectoren uitgelijnd blijven. Kies liever één keer een model (en pooling-/prefixinstellingen) en blijf daarbij voor een gegeven datadirectory. Bekende Hugging Face-spiegels van dezelfde gewichten (bijvoorbeeld legacy-metadata `baai/bge-m3` vs. config `Xenova/bge-m3`) worden als dezelfde vectorruimte behandeld en forceren geen re-embed.

**Niet ondersteund — Intel Mac (`darwin/x64`):** Lokale persistentie vereist `@tursodatabase/database`, dat geen Intel Mac native binding publiceert. Vaste `onnxruntime-node`-releases (`1.24.1+`, inclusief de vastgezette `1.31.1`) missen ook darwin/x64. Gebruik een Apple Silicon Mac, Linux of Windows, of een remote endpoint via `embeddingApiUrl` + `embeddingApiKey` (voorbeeld hierboven). Op ondersteunde platforms pinnet `opencode-mem` `onnxruntime-node@1.31.1` (Ort::Env teardown-fix uit `1.24.1` / #225) en laadt transformers via een CJS resolve-shim zodat geneste OpenCode-installaties die binding behouden. Transformers wordt naar een absoluut pad opgelost voordat die shim wordt geïnstalleerd, zodat OpenCode’s Bun `--compile`-host niet faalt met `Cannot find module '@huggingface/transformers' from ''`. Wis na een upgrade de geneste plugincache van OpenCode (`~/.cache/opencode/packages/opencode-mem@*`) en herinstalleer.

## Geheugenbereik

- `scope: "project"`: query alleen het huidige project. Dit is de standaard.
- `scope: "all-projects"`: query `search` / `list` over alle projectshards.
- `memory.defaultScope` stelt het standaard querybereik in wanneer geen expliciet bereik is opgegeven.

## Web-UI HTTP Basic Auth

Wanneer `webServerHost` op iets anders dan loopback staat (bijvoorbeeld `0.0.0.0`), is de web-UI bereikbaar voor iedereen op het netwerk. Om je herinneringen van het LAN te houden, beveilig de webserver met HTTP Basic Auth via hetzelfde configbestand als voor al het andere:

```jsonc
{
  "webServerHost": "0.0.0.0", // optioneel: UI bereikbaar vanaf het LAN
  "webServerAuthPassword": "pick-a-strong-one",
  "webServerAuthUsername": "admin", // optioneel, standaard de huidige OS-gebruiker
}
```

| Veld                    | Standaard              | Effect                                                                                                                          |
| ----------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `webServerAuthPassword` | _(leeg)_               | Wanneer gezet, eist de server HTTP Basic Auth-credentials bij elk verzoek. Laat leeg om het open-by-default-gedrag te behouden. |
| `webServerAuthUsername` | OS-gebruiker (`$USER`) | Gebruikersnaam vereist door de Basic Auth-challenge.                                                                            |

`webServerAuthPassword` accepteert dezelfde geheime formaten als `memoryApiKey`:

- een letterlijke string (eenvoudig, prima voor persoonlijke machines),
- `env://SOME_ENV_VAR` om de waarde bij start uit de omgeving te halen,
- `file:///path/to/secret` om die uit een bestand te lezen (`chmod 600` aanbevolen — de plugin waarschuwt als het bestand world-readable is).

De browser toont zijn native Basic Auth-dialoog en onthoudt de credentials voor de huidige sessie; alle browservensters sluiten wist ze, dus opnieuw openen van de browser vereist opnieuw inloggen. Credentials worden vergeleken met een constant-time check, en de niet-geauthenticeerde 401-response draagt `Cache-Control: no-store` zodat geen intermediaire cache die opnieuw speelt. CORS wordt ook versoepeld zodra auth aan staat, zodat andere tools op hetzelfde LAN na authenticatie met de API kunnen praten.
