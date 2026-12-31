# OpenCode Memory

[![npm version](https://img.shields.io/npm/v/opencode-mem.svg)](https://www.npmjs.com/package/opencode-mem)
[![npm downloads](https://img.shields.io/npm/dm/opencode-mem.svg)](https://www.npmjs.com/package/opencode-mem)
[![license](https://img.shields.io/npm/l/opencode-mem.svg)](https://www.npmjs.com/package/opencode-mem)
[![GitHub stars](https://img.shields.io/github/stars/tickernelz/opencode-mem.svg)](https://github.com/tickernelz/opencode-mem)
[![Website](https://img.shields.io/badge/website-opencode--mem.zhafron.my.id-blue)](https://opencode-mem.zhafron.my.id)
[![Docs](https://img.shields.io/badge/docs-opencode--mem.zhafron.my.id%2Fdocs-blue)](https://opencode-mem.zhafron.my.id/docs/)

![OpenCode Memory Banner](../pics/banner.png)

Talen: [🇬🇧](../../README.md) | [🇩🇪](./README.de.md) | [🇨🇳](./README.zh.md) | [🇸🇦](./README.ar.md) | [🇹🇷](./README.tr.md) | **🇳🇱** | [🇫🇷](./README.fr.md)

Een persistent geheugensysteem voor AI-codingagents dat langetermijncontextbehoud over sessies mogelijk maakt met lokale vectordatabasetechnologie.

## Kernfuncties

- **Lokale database:** ingebedde Turso met native vectorzoekopdrachten, opgeslagen onder `storagePath`. Geen aparte vectordatabase.
- **Intelligente promptgebaseerde geheugenextractie (auto-capture):** wanneer een sessie inactief wordt, zet een AI-verzoek op de achtergrond het technische werk om in persistente projectherinneringen.
- **Automatisch ophalen:** relevante herinneringen en het gebruikersprofiel worden in de context van het model geïnjecteerd (`chatMessage`).
- **Automatisch leren van gebruikersprofielen:** een projectoverstijgende samenvatting van je voorkeuren, patronen en workflows.
- **Geheugenhygiëne:** slimme deduplicatie, optionele update-on-capture en optionele dreaming-consolidatie met herstelbare prullenbak.
- **Multi-provider AI-ondersteuning:** elke provider die in OpenCode is geconfigureerd (`opencodeProvider` / `opencodeModel`), of een handmatige API: OpenAI Chat Completions, OpenAI Responses, Anthropic, MiniMax.
- **Embeddings:** 12+ lokale embeddingmodellen op de CPU (geen GPU nodig) of elke OpenAI-compatibele embeddings-API.
- **Volledige web-UI:** uniforme memory–prompt timeline, gebruikersprofiel, skillbibliotheek, Markdown vault en gezondheidsstatistieken, met optionele HTTP Basic Auth.
- **Ingebouwde privacybescherming:** `<private>`-tags, het verwijderen van inloggegevens vóór het vastleggen en optionele versleuteling in rust.
- **Overdraagbaarheid:** optionele Markdown vault-backend, en `export` / `import` / `migrate` van de `memory`-tool voor verplaatste of gekopieerde projecten.

## Vereisten

Deze plugin gebruikt embedded Turso (`@tursodatabase/database`) met `F32_BLOB`-vectoren en exacte cosinuszoekopdrachten via `vector_distance_cos`. Er is geen aparte vectordatabase of aangepaste SQLite-build vereist.

**Aanbevolen runtime:**

- Bun
- Standaard OpenCode-pluginomgeving
- Internettoegang bij eerste gebruik als je het standaard lokale embeddingmodel gebruikt, omdat het model wordt gedownload door `@huggingface/transformers`.
- Voor bron-/ontwikkelingsinstallaties: voer `bun install` uit vóór het bouwen of testen. Het gepubliceerde pluginpakket installeert zijn runtime-afhankelijkheden automatisch via OpenCode.

**CI-geteste platforms:** Linux, Windows en macOS 15 / macOS 26 op Apple Silicon (`darwin/arm64`). **Intel Mac (`darwin/x64`) wordt niet ondersteund** — `@tursodatabase/database` en vaste `onnxruntime-node`-releases leveren geen x64 native binding. Oudere macOS-releases zijn niet uitgesloten door die matrix; ze vallen simpelweg buiten de huidige set GitHub-hosted runners.

**Opmerkingen:**

- Vector-embeddings worden direct in Turso opgeslagen en doorzocht; inserts slaan `F32_BLOB`-vectoren op voor exacte cosinusranking.
- Vectorzoekopdrachten gebruiken exacte cosinusafstand via `vector_distance_cos` (geen DiskANN / approximatieve index), met optionele keyword-hybrid ranking wanneer een querystring wordt meegegeven (`@tursodatabase/database` levert geen FTS5).
- Sessieopzoekingen gebruiken een geïndexeerde `session_id`-kolom (teruggevuld vanuit `metadata.sessionID` op schema v2).
- Auto-capture en gebruikersprofiel-leren vereisen een AI-provider die structured/tool-call-output kan teruggeven. Memory search/add/list werken nog steeds zonder auto-capture-providerconfiguratie.

### Hardware- / resourceverwachtingen

opencode-mem vereist **geen** GPU. Lokale embeddings draaien op de CPU via `@huggingface/transformers` en ONNX (er is geen MLX-backend). Extra VRAM is niet nodig.

| Workload                                                       | Typische extra resources                                                                                                                                                                                                                                                                               |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Lokale embeddings** (standaard `Xenova/nomic-embed-text-v1`) | Ongeveer **0,5–2 GB RAM** terwijl het model geladen is, afhankelijk van de Hugging Face-id die je kiest. Bij eerste gebruik wordt het model gedownload; de schijfcache staat onder `{storagePath}/.cache` (standaard `~/.opencode-mem/data/.cache`) en is vaak **honderden MB tot ~1–2 GB** per model. |
| **Remote embeddings** (`embeddingApiUrl` + `embeddingApiKey`)  | Verwaarloosbare lokale ML-RAM — alleen plugin- + Turso-overhead.                                                                                                                                                                                                                                       |
| **Database / plugin**                                          | Turso op schijf onder `storagePath`. De grootte groeit met het aantal opgeslagen herinneringen, niet met GPU-geheugen.                                                                                                                                                                          |

Bovenstaande platformbeperkingen blijven gelden (geen Intel Mac `darwin/x64`; gebruik Apple Silicon, Linux, Windows of een remote embedding-endpoint). Zie [Embeddings kiezen / configureren](#embeddings-kiezen--configureren).

### Upgraden vanaf legacy SQLite-shards

Oude libSQL/DiskANN-indexen worden niet meer automatisch geconverteerd. Sluit alle OpenCode-sessies, maak een back-up van `storagePath` en start `opencode-mem@3.1.1` één keer met hetzelfde pad. Controleer je herinneringen vóór de upgrade. Nieuwe of al gemigreerde Turso-databases hebben deze stap niet nodig.

Volledige 2.x→3.0-checklist: [docs/MIGRATION-3.0.md](https://github.com/tickernelz/opencode-mem/blob/40ba2ff/docs/MIGRATION-3.0.md).

Op macOS en Linux kunnen meerdere OpenCode-sessies hetzelfde `storagePath` delen via Turso’s experimentele `multiprocess_wal` (elk proces moet dezelfde modus gebruiken — herstart alle sessies na een upgrade). Op Windows weigert de engine die flag, dus slechts één OpenCode-sessie kan tegelijk de geheugendatabases bezitten.

`tursoMultiprocessWal: false` opent in single-owner-modus: andere processen falen dan met `database is locked` in plaats van de store te delen. Dat is veiliger als niet-plugin-tools dezelfde bestanden aanraken, omdat een _schrijvend_ vreemd SQLite-proces de WAL-index van Turso stale maakt en de eigen volgende write stil verloren gaat. `tursoAutoHeal` (standaard `true`) verplaatst de index-sidecars `-shm`/`-tshm` van een store naar `storagePath/recovery/<db>-<timestamp>/` en probeert één keer opnieuw wanneer een open faalt door een stale WAL-index, na verificatie van een kopie van de hoofddatabase. Een niet-lege `-wal` wordt nooit verplaatst, zodat gecommitte maar nog niet gecheckpointte transacties overleven; alleen een ontbrekende of 0-byte `-wal` wordt verwijderd. Gelijktijdige sessies serialiseren healing via `storagePath/recovery/<db>.lock`.

Als een shard incompatibel wordt (bijvoorbeeld na wijziging van `embeddingDimensions`), worden writes geblokkeerd en blijft de originele database onaangeroerd. Gebruik de re-embed-migratie in de web-UI om een vervanging te bouwen en te verifiëren voordat deze wordt omgewisseld. De vorige shard blijft beschikbaar als `<shard>.db.pre-reembed-<pid>-<timestamp>.bak`. Handmatige dimensiemigraties gebruiken `.turso-operation.lock`; andere pluginprocessen weigeren nieuwe memory-writes tot de migratie klaar is.

## Schemamigraties

Lokale Turso-shards en huldatabases (`metadata.db`, `user-prompts.db`, `user-profiles.db`, `ai-sessions.db`) worden geüpgraded met geordende `PRAGMA user_version`-migraties in `src/storage/turso/schema-migrations.ts`. Migraties zijn idempotent: bij starten van de plugin worden alleen openstaande versies toegepast.

## Aan de slag

Voor OpenCode v2 voeg je het pakket toe aan de native `plugins`-lijst:

```jsonc
{
  "plugins": ["opencode-mem@3"],
}
```

OpenCode laadt ook automatisch de `./tui`-companion van het pakket zodat
auto-capture- / profiel- / fouttoasts in de TUI verschijnen (serverplugins
kunnen `ui.toast` niet rechtstreeks aanroepen). Je hebt geen tweede entry in
`plugins` nodig. Als je een CLI-only TUI tegen een remote OpenCode-server
draait, registreer `opencode-mem/tui` in de pluginlijst van die CLI (bijvoorbeeld
`cli.json`) zodat de companion kan inschrijven op toast-RPC-events.

Gebruik `opencode-mem@3` zodat OpenCode op de 3.x-lijn blijft. Verkies dat boven
`@latest`: OpenCode zelf installeert en hot-reloadt plugins als `name@latest`
(en semver-ranges) bij start en ongeveer elke 24 uur, ook over majors heen
(`2.x` → `3.0`). Dat hostpad leest **`autoUpdate` in `opencode-mem.jsonc` niet**.
Blijf op 2.x met `opencode-mem@2` of `opencode-mem@latest-2`. Een exacte versie
(bijv. `opencode-mem@3.0.4`) laat OpenCode met rust.

Met `autoUpdate: true` (standaard) controleert de plugin alleen in ondersteunde
OpenCode-wrappers (`@latest` of een versiebereik) of er op npm een nieuwere versie
is en geeft je dan een melding. De plugin slaat vaste versies zoals `opencode-mem@3.0.4`
over, wist nooit de cache en installeert geen updates. OpenCode beheert de updates. Gebruik voor DiskANN eerst `opencode-mem@3.1.1` — zie
[docs/MIGRATION-3.0.md](https://github.com/tickernelz/opencode-mem/blob/40ba2ff/docs/MIGRATION-3.0.md).

### Automatische geheugencontext op OpenCode v2

De v2-plugin levert automatische geheugencontext via de systeemcontext van het model.
Deze blokken worden niet toegevoegd aan de geschreven gebruikersprompt en niet opgeslagen in het chattranscript.
Automatische geheugencontext wordt bij elke geschreven gebruikersbeurt ververst zodat
recall bij de huidige prompt blijft (`recall: "relevant"` / `"both"`, issue #460).

Na een host- of pluginherstart bouwt een hervatte sessie bij het volgende modelverzoek
zijn context opnieuw op vanuit de huidige memory store, ook als er geen nieuwe gebruikersprompt binnenkomt.
De herbouwde context kan afwijken van de oorspronkelijke naarmate herinneringen en het profiel evolueren.
Herstel legt geen synthetische gebruikersprompt vast en slaat geen tweede kopie van de
geheugentekst op in OpenCode-pluginopslag. Compaction invalideert de gecachte automatische
context; de bestaande compaction-memory-herstel blijft ook draaien.

### Een lokale checkout gebruiken

Om de plugin vanuit een lokale broncheckout te draaien in plaats van de npm-release: `bun install && bun run build` in de checkout, en wijs daarna de `plugins`-lijst naar de checkoutdirectory:

```jsonc
{
  "plugins": ["/absolute/path/to/opencode-mem"],
}
```

Wijs naar de pakketroot, niet naar `dist/` of een enkel bestand. OpenCode lost een directoryplugin op door terug te vallen op `<directory>/index` (OpenCode leest geen `package.json` `exports`/`main` voor een padspecificatie in huidige releases), daarom levert deze repository een dunne root-`index.js` die de gebouwde v2-entrypoint uit `dist/plugin.js` opnieuw exporteert, en een root-`tui.js` die `dist/tui.js` opnieuw exporteert voor de TUI-companion. Een pad naar een bestand wordt geweigerd (`configured plugin path must be a directory`), en een directory zonder root-`index.js` wordt stilzwijgend overgeslagen.

### Optionele databaseversleuteling in rust

Schakel AES-256-GCM-versleuteling in voor lokale Turso-shards in `~/.config/opencode/opencode-mem.jsonc`:

```jsonc
{
  "databaseEncryptionEnabled": true,
}
```

Bij de eerste start maakt de plugin `~/.config/opencode/opencode-mem-db.key` aan (32-byte hex-sleutel, `chmod 600`) en migreert bestaande plaintext-shards. Overschrijf met `"databaseEncryptionKey": "env://OPENCODE_MEM_DB_KEY"` of `"file://~/path/to.key"` als je de sleutel zelf beheert. Verlies van de sleutel betekent dat de versleutelde databases niet kunnen worden geopend. `databaseEncryptionCipher` selecteert de cipher: `aes256gcm` (standaard), `aes128gcm`, `aegis256`, `aegis256x2`, `aegis128l`, `aegis128x2` of `aegis128x4`.

**Windows:** gebruik `%USERPROFILE%\.config\opencode\opencode.json` (bijvoorbeeld `C:\Users\<you>\.config\opencode\opencode.json`). Deze plugin leest **niet** `%APPDATA%` of `%LOCALAPPDATA%` voor zijn OpenCode-pluginentry — plaats het bestand onder `.config\opencode` in je gebruikersprofiel en herstart OpenCode. Als de plugin niet verschijnt, controleer dat pad en herstart opnieuw.

De plugin wordt automatisch gedownload bij de volgende start.

## Dagelijks gebruik

Je hoeft OpenCode **niet** te vragen dingen te “onthouden” om de plugin te laten werken. Met de standaardinstellingen bouwt het geheugen zich op terwijl je werkt.

### Typische dagelijkse workflow

1. Schakel de plugin in (zie [Aan de slag](#aan-de-slag)) en herstart OpenCode.
2. Configureer een AI-provider voor auto-capture — aanbevolen: `opencodeProvider` + `opencodeModel` (of `"opencodeModel": "inherit"`). Details onder [Auto-capture AI-provider](#auto-capture-ai-provider).
3. Werk normaal in OpenCode. Wanneer een sessie idle wordt, extraheert auto-capture memorabele technische context en slaat die op.
4. In latere sessies worden relevante herinneringen in de context geïnjecteerd (zie `chatMessage` / compaction-instellingen). Blader of bewerk ze in de web-UI op `http://127.0.0.1:4747`.
5. Gebruik de `memory`-tool wanneer je iets meteen wilt opslaan of ophalen (zie [Gebruiksvoorbeelden](#gebruiksvoorbeelden)).

### Automatisch versus handmatig geheugen

| Aanpak                                                   | Wanneer het draait                                 | Wat jij doet                                                                                       |
| -------------------------------------------------------- | -------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| **Auto-capture** (`autoCaptureEnabled: true`, standaard) | Na conversatiebeurten wanneer de sessie idle wordt | Niets — extractie is automatisch                                                                   |
| **Handmatig** `memory`-tool / commands                   | Op verzoek                                         | `add`, `search`, `list`, `profile`, `forget`, `list-shards`, `migrate`, `export`, `import`, `help` |

Handmatige search/add/list werken nog steeds, ook als auto-capture geen provider geconfigureerd heeft. Auto-capture en gebruikersprofiel-leren hebben een provider nodig die structured/tool-call-output kan teruggeven.

### Geheugen versus AGENTS.md versus Skills

| Opslaan in **geheugen**                                                             | Opslaan in **AGENTS.md** / statische docs                | Opslaan als **Skills** (web-UI / `skills.db`)                 |
| ----------------------------------------------------------------------------------- | -------------------------------------------------------- | ------------------------------------------------------------- |
| Projectspecifieke beslissingen, bugpatronen, “we hebben X geprobeerd en het faalde” | Stabiele regels en workflows die zelden wijzigen         | Herbruikbare procedures die de agent on demand laadt          |
| Gebruikersvoorkeuren ontdekt over sessies                                           | Altijd-aan codingconventies en proces                    | Door het team bewerkbare skill-packs via dezelfde opslag      |
| Feiten die je over chats heen moeten volgen                                         | Instructies die elke agent moet zien, ongeacht retrieval | OpenCode-native `skill`-tool (V2-pluginbrug)                  |

Vuistregel: blijvende always-on projectinstructies → `AGENTS.md`; groeiende werkcontext → geheugen; herbruikbare on-demand procedures → **Skills**.

#### Shared Skills (V2)

- Skills aanmaken/bewerken in de web explorer (**Skills**-tab op `/skill-library`).
- Opgeslagen in `skills.db` onder het plugin-opslagpad (niet als geheugenvectoren).
- Op OpenCode **V2** registreert de plugin ingeschakelde skills via `ctx.skill.transform`, zodat de agent ze met de native `skill`-tool kan laden.
- Optionele HTTP-catalogus voor andere OpenCode-instanties: `"skills": ["http://127.0.0.1:4747/skills/"]` (serveert `/skills/index.json` en `/skills/<id>/<id>.md` — los van het UI-pad).
- REST: `GET/POST /api/v2/skills`, `GET/PUT/DELETE /api/v2/skills/:id`.

### Health-stats

De **Stats**-tab van de web-UI (op `/stats`) toont in één oogopslag de gezondheid van het geheugensysteem: totalen per scope, geheugentellingen per shard met waarschuwingen voor stale/ontbrekende shards en een same-tag-duplicatieproxy, de actieve gebruikersprofielversie, en een 14-daagse activiteitsserie (captures, overgeslagen captures, profiel-/compaction-injecties en op message gebucketteerde fouten) uit de gestructureerde pluginlogs in `~/.opencode-mem/`. Alleen-lezen — `GET /api/v2/stats` — en degradeert per sectie als een database ontbreekt, zodat rapportage tijdens incidenten doorgaat.

### Intelligente promptgebaseerde geheugenextractie

Die zin in de functielijst is **auto-capture**: na een conversatie vat een achtergrond-AI-verzoek technisch werk samen en slaat het op als geheugen. Er is geen speciale prompt van jou nodig. Het gebruikt `opencodeProvider` / `opencodeModel` wanneer die zijn ingesteld, anders de handmatige `memoryProvider`-fallback.

**Wanneer de samenvatting draait.** Auto-capture stelt uit na het afsluitevenement van de sessie (debounce): de samenvatting draait `autoCaptureIdleDelayMs` na de laatste beurt (standaard `10000`, begrensd tot `0..3600000`). Verhoog hem — bijvoorbeeld `1200000` (20 minuten) — wanneer het samenvattingsmodel hetzelfde model is dat je interactief gebruikt en background-captures erachter blijven aanschuiven. Met `autoCaptureIdleResetOnPrompt: true` (opt-in) wordt een openstaande samenvatting verworpen zodra je een nieuwe prompt naar die sessie stuurt, in plaats van dat hij toch draait: de samenvatting is niet urgent terwijl je werkt, en de volgende idle-periode stelt de vertraging opnieuw in. Er wordt niets overgeslagen — de prompts blijven openstaan en de volgende capture (of de herstelscan bij opstarten na een herstart) haalt ze in. Een sessie verwijderen capturet nog steeds onmiddellijk, en bij het afsluiten van de plugin worden openstaande timers gewist.

### Gebruikersprofiel

Het **gebruikersprofiel** is een aparte, cross-projectsamenvatting van hoe jij wilt werken (voorkeuren, gewoonten). Het wordt bijgewerkt op een interval (`userProfileAnalysisInterval`, standaard elke 10 geanalyseerde prompts), getoond in de profielweergave van de web-UI, en leesbaar via `memory({ mode: "profile" })`. Je vult het voor normaal gebruik niet handmatig — profiel-leren vult het wanneer een provider klaar is. De uitvoertaal volgt `autoCaptureLanguage` (standaard `"auto"`, spiegelt de taal van je prompts), dezelfde instelling als voor auto-captured herinneringen.

**“No profile found. Keep chatting to build your profile.”** is de verwachte lege toestand, geen crash. Profiel-leren heeft nodig:

1. Auto-capture die draait met een bereikbare provider (`opencodeProvider` + `opencodeModel`, of een complete handmatige fallback met `memoryModel` + `memoryApiUrl`).
2. Genoeg sessieprompts sinds de laatste analyse — minstens `userProfileAnalysisInterval` (standaard **10**).
3. Dat die provider structured/tool-call-output ondersteunt (zelfde eis als auto-capture).

Als je een tijd hebt gechat en het bericht nog steeds ziet, controleer of auto-capture echt afgaat in de logs en of de geconfigureerde provider slaagt (mislukte profielanalyse verbergt zich niet meer achter een generieke lege toestand wanneer de provider een fout geeft).

### Web-UI

Open `http://127.0.0.1:4747` om de memory–prompt timeline te bekijken, captures te inspecteren en het gebruikersprofiel te beheren. De UI heeft vijf weergaven: **Project memories** (`/project-memories`), **User profile** (`/user-profile`), **Skill library** (`/skill-library`), **Markdown vault** (`/markdown-vault`) en **Stats** (`/stats`). Wijzig de poort met `webServerPort`, of stel `webServerEnabled: false` in om zonder de web-UI te draaien. Als je de server buiten loopback bindt, zie [Web-UI HTTP Basic Auth](#web-ui-http-basic-auth).

## Gebruiksvoorbeelden

```typescript
memory({ mode: "add", content: "Project uses microservices architecture" });
memory({ mode: "search", query: "architecture decisions" });
memory({ mode: "search", query: "architecture decisions", scope: "all-projects" });
memory({ mode: "profile" });
memory({ mode: "list", limit: 10 });
memory({ mode: "list-shards" });
memory({ mode: "migrate", fromPath: "/old/path/to/project" });
memory({ mode: "export", outputPath: "./memories.json" });
memory({ mode: "import", inputPath: "./memories.json" });
```

Open de webinterface op `http://127.0.0.1:4747` voor visueel bladeren en beheer van herinneringen.

**Netwerkbindingsbeveiliging:** Houd `webServerHost` op `127.0.0.1` tenzij je de UI bewust blootstelt. Binding aan `0.0.0.0` (of een niet-loopback-host) vereist `webServerApiToken`; alle `/api/*`-verzoeken moeten dan `Authorization: Bearer <token>` of `X-Opencode-Mem-Token` meesturen. Open de UI met `?apiToken=<token>` zodat de browser die opslaat en meestuurt.

Dimensiemigraties genereren eerst elke nieuwe embedding, importeren die in een tijdelijke geïndexeerde shard, verifiëren het rijaantal, en vervangen pas daarna het originele bestand. Mislukte migraties laten de bronsshard onaangeroerd.

## Essentiële configuratie

Configureer op `~/.config/opencode/opencode-mem.jsonc`:

**Windows:** `%USERPROFILE%\.config\opencode\opencode-mem.jsonc` (zelfde `.config\opencode`-directory als hierboven — niet AppData). Standaardopslag lost op naar `%USERPROFILE%\.opencode-mem\data` (de `~`-vorm expandt ook op Windows naar je gebruikershome).

Bij de eerste start maakt de plugin een korte configuratie aan. Zie voor meer opties [`opencode-mem.example.jsonc`](../../opencode-mem.example.jsonc).

Vaak aangepaste opties op het hoogste niveau:

| Optie                                                                 | Standaard                       | Wat het doet                                                                                                                          |
| --------------------------------------------------------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `storagePath`                                                         | `"~/.opencode-mem/data"`        | Waar de geheugendatabases worden opgeslagen.                                                                                          |
| `webServerEnabled` / `webServerPort` / `webServerHost`                | `true` / `4747` / `"127.0.0.1"` | Schakelaar, poort en bindadres van de Web UI-server.                                                                                  |
| `autoCaptureEnabled`                                                  | `true`                          | Vat inactieve sessies samen tot herinneringen (vereist een provider, zie [Auto-Capture AI Provider](#auto-capture-ai-provider)).      |
| `autoCaptureIdleDelayMs` / `autoCaptureIdleResetOnPrompt`             | `10000` / `false`               | Hoe lang een sessie idle moet zijn voordat die samenvatting draait, en of terugkeren naar de sessie een openstaande run verworpt.     |
| `similarityThreshold` / `maxMemories`                                 | `0.6` / `10`                    | Minimale gelijkenisscore en maximaal aantal resultaten bij het zoeken in herinneringen.                                               |
| `injectProfile`                                                       | `true`                          | Injecteert het gebruikersprofiel (voorkeuren, patronen, workflows) in de AI-context.                                                  |
| `deduplicationEnabled` / `deduplicationSimilarityThreshold`           | `true` / `0.9`                  | Detecteert en verwijdert dubbele herinneringen.                                                                                       |
| `autoCleanupEnabled` / `autoCleanupRetentionDays`                     | `true` / `30`                   | Verwijdert maximaal één keer per dag prompts die ouder zijn dan de bewaartermijn en herinneringen die niet binnen die termijn zijn bijgewerkt. Vastgezette herinneringen blijven behouden. |
| `showAutoCaptureToasts` / `showUserProfileToasts` / `showErrorToasts` | `true`                          | Toasts voor auto-capture, profielupdates en fouten.                                                                                   |
| `autoUpdate`                                                          | `true`                          | Controleert npm en meldt nieuwere versies alleen in ondersteunde OpenCode-wrappers. Slaat vaste versies over. OpenCode beheert updates.  |

### [Markdown-vault-backend (`memoryBackend`)](../../docs/nl/configuration.md#markdown-vault-backend-memorybackend)

### [Chatberichtvastlegging en -injectie (`chatMessage`)](../../docs/nl/configuration.md#chatberichtvastlegging-en--injectie-chatmessage)

### [Update-on-capture (optioneel)](../../docs/nl/configuration.md#update-on-capture-optioneel)

### [Dreaming (optionele geheugenconsolidatie)](../../docs/nl/configuration.md#dreaming-optionele-geheugenconsolidatie)

### [Embeddings kiezen / configureren](../../docs/nl/configuration.md#embeddings-kiezen--configureren)

### [Geheugenbereik](../../docs/nl/configuration.md#geheugenbereik)

### [Web-UI HTTP Basic Auth](../../docs/nl/configuration.md#web-ui-http-basic-auth)

### [Eén projectgeheugen delen over geneste repo’s](../../docs/nl/projects.md#eén-projectgeheugen-delen-over-geneste-repos)

### [Projectherinneringen verplaatsen of herstellen](../../docs/nl/projects.md#projectherinneringen-verplaatsen-of-herstellen)

### [Auto-capture AI-provider](../../docs/nl/providers.md#auto-capture-ai-provider)

## Publieke subpath-exports

Naast de hoofdplugin-entrypoint stelt `opencode-mem` één stabiele subpath bloot
die andere opencode-plugins rechtstreeks kunnen importeren. Zo hoef je geen
container-tagconventies te reverse-engineeren bij het schrijven van third-party tools die
in dezelfde geheugenstore lezen of schrijven.

### `opencode-mem/tags`

Canonieke container-taghelpers. Dezelfde functies die opencode-mem zelf gebruikt
om auto-captured herinneringen te scopen.

```ts
import { getProjectTagInfo, getUserTagInfo, getTags } from "opencode-mem/tags";

// Canonical project tag derived from cwd (git remote URL if present, else
// the project root path). Format: `opencode_project_<sha16>`.
const projectTag = getProjectTagInfo(process.cwd()).tag;

// Canonical user tag derived from `git config user.email`.
// Format: `opencode_user_<sha16>`.
const userTag = getUserTagInfo().tag;

// Both at once.
const { user, project } = getTags(process.cwd());
```

Tags die deze helpers produceren komen overeen met wat auto-capture schrijft, zodat third-party
plugins die `POST /api/v2/memories` aanroepen in dezelfde shards belanden die de rest
van het systeem al begrijpt. Handgerolde tags waarvan de substring niet
`_project_` of `_user_` is, belanden in shadow shards die `/api/v2/stats` en
`/api/v2/memories` stilzwijgend filteren — deze helpers gebruiken voorkomt die valkuil.

## Ontwikkeling & bijdragen

Lokaal bouwen en testen:

```bash
bun install
bun run build
bun test
bun run check
```

`bun run check` voert `format:check`, `lint` en `typecheck` uit; `bun run format` herschrijft de opmaak.

De [docs](https://opencode-mem.zhafron.my.id/docs/) worden gegenereerd uit deze README, de handleidingen in `docs/` en de vertalingen onder `.github/i18n/`; de [landingspagina](https://opencode-mem.zhafron.my.id) staat in `github-site/src/`. Elke README-kop moet in `github-site/docs-map.json` aan een docs-pagina zijn gekoppeld, anders mislukt de site-build. Bouw de site lokaal met `cd github-site && bun install && bun run build`.

Dit project zoekt actief bijdragen om de definitieve geheugenplugin voor AI-codingagents te worden. Of je bugs fixt, features toevoegt, documentatie verbetert of embeddingmodelondersteuning uitbreidt: je bijdragen zijn cruciaal. De codebase is goed gestructureerd en klaar voor verbetering. Open issues met de Issue- of Feature request-templates, en vul het pull request-template in wanneer je een PR indient — we reviewen en mergen bijdragen snel.

**README-vertalingen:** `README.md` (Engels) is de bron van waarheid. Wanneer je de inhoud wijzigt, werk dan de bestanden onder `.github/i18n/` (`README.de.md`, `README.zh.md`, `README.ar.md`, `README.tr.md`, `README.nl.md` en `README.fr.md`) bij zodat ze overeenkomen.

## Licentie & links

MIT-licentie — zie LICENSE-bestand

- **Website**: https://opencode-mem.zhafron.my.id
- **Documentatie**: https://opencode-mem.zhafron.my.id/docs/
- **Repository**: https://github.com/tickernelz/opencode-mem
- **Issues**: https://github.com/tickernelz/opencode-mem/issues
- **npm**: https://www.npmjs.com/package/opencode-mem
- **OpenCode-platform**: https://opencode.ai

Geïnspireerd door [opencode-supermemory](https://github.com/supermemoryai/opencode-supermemory)
