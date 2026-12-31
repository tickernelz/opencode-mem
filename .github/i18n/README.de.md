# OpenCode Memory

[![npm version](https://img.shields.io/npm/v/opencode-mem.svg)](https://www.npmjs.com/package/opencode-mem)
[![npm downloads](https://img.shields.io/npm/dm/opencode-mem.svg)](https://www.npmjs.com/package/opencode-mem)
[![license](https://img.shields.io/npm/l/opencode-mem.svg)](https://www.npmjs.com/package/opencode-mem)
[![GitHub stars](https://img.shields.io/github/stars/tickernelz/opencode-mem.svg)](https://github.com/tickernelz/opencode-mem)
[![Website](https://img.shields.io/badge/website-opencode--mem.zhafron.my.id-blue)](https://opencode-mem.zhafron.my.id)
[![Docs](https://img.shields.io/badge/docs-opencode--mem.zhafron.my.id%2Fdocs-blue)](https://opencode-mem.zhafron.my.id/docs/)

![OpenCode Memory Banner](../pics/banner.png)

Sprachen: [🇬🇧](../../README.md) | **🇩🇪** | [🇨🇳](./README.zh.md) | [🇸🇦](./README.ar.md) | [🇹🇷](./README.tr.md) | [🇳🇱](./README.nl.md) | [🇫🇷](./README.fr.md)

Ein persistentes Speichersystem für KI-Coding-Agenten, das langfristige Kontextbeibehaltung über Sitzungen hinweg mittels lokaler Vektordatenbank-Technologie ermöglicht.

## Kernfunktionen

- **Lokale Datenbank:** eingebettete Turso-Datenbank mit nativer Vektorsuche, gespeichert unter `storagePath`. Keine separate Vektordatenbank.
- **Intelligente promptbasierte Speicherextraktion (auto-capture):** Wenn eine Sitzung inaktiv wird, wandelt eine KI-Anfrage im Hintergrund die technische Arbeit in persistente Projektspeicher um.
- **Automatischer Abruf:** Relevante Speicher und das Benutzerprofil werden in den Kontext des Modells eingefügt (`chatMessage`).
- **Automatisches Lernen des Benutzerprofils:** eine projektübergreifende Zusammenfassung Ihrer Vorlieben, Muster und Workflows.
- **Speicherpflege:** smarte Deduplizierung, optionales update-on-capture und optionale dreaming-Konsolidierung mit wiederherstellbarem Papierkorb.
- **Multi-Provider-KI-Unterstützung:** jeder in OpenCode konfigurierte Provider (`opencodeProvider` / `opencodeModel`) oder eine manuelle API: OpenAI Chat Completions, OpenAI Responses, Anthropic, MiniMax.
- **Embeddings:** 12+ lokale Embedding-Modelle auf der CPU (keine GPU erforderlich) oder jede OpenAI-kompatible Embeddings-API.
- **Vollständige Web-UI:** einheitliche memory–prompt timeline, Benutzerprofil, Skill-Bibliothek, Markdown vault und Statistiken zum Systemzustand, mit optionaler HTTP Basic Auth.
- **Integrierter Datenschutz:** `<private>`-Tags, Schwärzung von Zugangsdaten vor der Erfassung und optionale Verschlüsselung im Ruhezustand.
- **Portabilität:** optionales Markdown vault-Backend sowie `export` / `import` / `migrate` des `memory`-Tools für verschobene oder kopierte Projekte.

## Voraussetzungen

Dieses Plugin nutzt eingebettetes Turso (`@tursodatabase/database`) mit `F32_BLOB`-Vektoren und exakter Cosinus-Suche über `vector_distance_cos`. Es ist keine separate Vektordatenbank und kein eigener SQLite-Build erforderlich.

**Empfohlene Laufzeitumgebung:**

- Bun
- Standard-OpenCode-Plugin-Umgebung
- Internetzugang beim ersten Einsatz, wenn du das Standard-Embedding-Modell lokal nutzt, weil das Modell von `@huggingface/transformers` heruntergeladen wird.
- Bei Quell-/Entwicklungsinstallationen vor dem Bauen oder Testen `bun install` ausführen. Das veröffentlichte Plugin-Paket installiert seine Laufzeitabhängigkeiten automatisch über OpenCode.

**In CI getestete Plattformen:** Linux, Windows sowie macOS 15 / macOS 26 auf Apple Silicon (`darwin/arm64`). **Intel Mac (`darwin/x64`) wird nicht unterstützt** — `@tursodatabase/database` und feste `onnxruntime-node`-Releases liefern kein natives x64-Binding. Ältere macOS-Versionen sind durch diese Matrix nicht ausgeschlossen; sie liegen lediglich außerhalb der aktuell von GitHub gehosteten Runner.

**Hinweise:**

- Vektor-Embeddings werden direkt in Turso gespeichert und durchsucht; Inserts speichern `F32_BLOB`-Vektoren für exaktes Cosinus-Ranking.
- Die Vektorsuche verwendet exakte Cosinus-Distanz über `vector_distance_cos` (kein DiskANN / approximativer Index), mit optionalem Keyword-Hybrid-Ranking, wenn ein Query-String angegeben ist (`@tursodatabase/database` liefert kein FTS5).
- Session-Lookups nutzen eine indexierte Spalte `session_id` (nachgezogen aus `metadata.sessionID` bei Schema v2).
- Auto-Capture und Lernen des Benutzerprofils erfordern einen KI-Provider, der strukturierte/Tool-Call-Ausgabe liefern kann. Speicher-Suche/Hinzufügen/Listen funktionieren auch ohne Auto-Capture-Provider-Konfiguration.

### Hardware- / Ressourcenanforderungen

opencode-mem benötigt **keine** GPU. Lokale Embeddings laufen auf der CPU über `@huggingface/transformers` und ONNX (es gibt kein MLX-Backend). Zusätzlicher VRAM ist nicht nötig.

| Workload                                                      | Typische zusätzliche Ressourcen                                                                                                                                                                                                                                                                            |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Lokale Embeddings** (Standard `Xenova/nomic-embed-text-v1`) | Etwa **0,5–2 GB RAM**, solange das Modell geladen ist, abhängig von der gewählten Hugging-Face-ID. Beim ersten Einsatz wird das Modell heruntergeladen; der Disk-Cache liegt unter `{storagePath}/.cache` (Standard `~/.opencode-mem/data/.cache`) und beträgt oft **hunderte MB bis ~1–2 GB** pro Modell. |
| **Remote-Embeddings** (`embeddingApiUrl` + `embeddingApiKey`) | Vernachlässigbarer lokaler ML-RAM — nur Plugin- + Turso-Overhead.                                                                                                                                                                                                                                          |
| **Datenbank / Plugin**                                        | Turso auf dem Datenträger unter `storagePath`. Die Größe wächst mit der Anzahl gespeicherter Memories, nicht mit GPU-Speicher.                                                                                                                                                                      |

Die oben genannten Plattformgrenzen gelten weiterhin (kein Intel Mac `darwin/x64`; Apple Silicon, Linux, Windows oder ein Remote-Embedding-Endpoint nutzen). Siehe [Embeddings wählen / konfigurieren](#embeddings-wählen--konfigurieren).

### Upgrade von Legacy-SQLite-Shards

Alte libSQL/DiskANN-Indizes werden nicht mehr automatisch konvertiert. Alle OpenCode-Sitzungen schließen, `storagePath` sichern und einmal `opencode-mem@3.1.1` mit demselben Pfad starten. Vor dem Upgrade prüfen, ob die Memories lesbar sind. Für neue oder bereits migrierte Turso-Datenbanken ist dieser Schritt nicht nötig.

Vollständige 2.x→3.0-Checkliste: [docs/MIGRATION-3.0.md](https://github.com/tickernelz/opencode-mem/blob/40ba2ff/docs/MIGRATION-3.0.md).

Unter macOS und Linux können mehrere OpenCode-Sitzungen denselben `storagePath` über Turso’s experimentelles `multiprocess_wal` teilen (jeder Prozess muss denselben Modus nutzen — nach dem Upgrade alle Sitzungen neu starten). Unter Windows lehnt die Engine dieses Flag ab, sodass nur eine OpenCode-Sitzung die Speicherdatenbanken gleichzeitig besitzen kann.

`tursoMultiprocessWal: false` öffnet stattdessen im Single-Owner-Modus: andere Prozesse scheitern dann mit `database is locked`, statt den Store zu teilen. Das ist die sicherere Wahl, wenn Nicht-Plugin-Tools dieselben Dateien anfassen, weil ein _schreibender_ fremder SQLite-Prozess den WAL-Index von Turso veraltet macht und der eigene nächste Write still verloren geht. `tursoAutoHeal` (Standard `true`) verschiebt die Index-Sidecars `-shm`/`-tshm` eines Stores nach `storagePath/recovery/<db>-<timestamp>/` und versucht einmal erneut, wenn ein Open wegen veraltetem WAL-Index scheitert — nachdem eine Kopie der Hauptdatenbank verifiziert wurde. Eine nicht leere `-wal` wird nie verschoben, sodass committed aber noch nicht checkpointete Transaktionen erhalten bleiben; nur fehlende oder 0-Byte-`-wal` werden entfernt. Gleichzeitige Sitzungen serialisieren das Heilen über `storagePath/recovery/<db>.lock`.

Wird ein Shard inkompatibel (z. B. nach Änderung von `embeddingDimensions`), werden Writes blockiert und die Originaldatenbank bleibt unberührt. Nutze die Re-Embed-Migration der Web-UI, um einen Ersatz zu bauen und zu verifizieren, bevor er an Ort und Stelle getauscht wird. Der vorherige Shard bleibt als `<shard>.db.pre-reembed-<pid>-<timestamp>.bak` verfügbar. Manuelle Dimensionsmigrationen nutzen `.turso-operation.lock`; andere Plugin-Prozesse lehnen neue Memory-Writes ab, bis die Migration fertig ist.

## Schema-Migrationen

Lokale Turso-Shards und Hilfsdatenbanken (`metadata.db`, `user-prompts.db`, `user-profiles.db`, `ai-sessions.db`) werden mit geordneten `PRAGMA user_version`-Migrationen in `src/storage/turso/schema-migrations.ts` aktualisiert. Migrationen sind idempotent: Beim Start des Plugins werden nur ausstehende Versionen angewendet.

## Erste Schritte

Für OpenCode v2 das Paket zur nativen `plugins`-Liste hinzufügen:

```jsonc
{
  "plugins": ["opencode-mem@3"],
}
```

OpenCode lädt den `./tui`-Companion des Pakets automatisch, damit
Auto-Capture- / Profil- / Fehler-Toasts in der TUI erscheinen (Server-Plugins
können `ui.toast` nicht direkt aufrufen). Du brauchst keinen zweiten Eintrag in
`plugins`. Wenn du eine reine CLI-TUI gegen einen Remote-OpenCode-Server
betreibst, registriere `opencode-mem/tui` in der Plugin-Liste dieser CLI (z. B.
`cli.json`), damit der Companion Toast-RPC-Events abonnieren kann.

Nutze `opencode-mem@3`, damit OpenCode auf der 3.x-Linie bleibt. Bevorzuge das
gegenüber `@latest`: OpenCode selbst installiert und hot-reloadet Plugins mit
`name@latest` (und Semver-Ranges) beim Start und etwa alle 24 Stunden — auch über
Majors hinweg (`2.x` → `3.0`). Dieser Host-Pfad liest **`autoUpdate` in
`opencode-mem.jsonc` nicht**. Auf 2.x bleiben mit `opencode-mem@2` oder
`opencode-mem@latest-2`. Eine exakte Version (z. B. `opencode-mem@3.0.4`) lässt
OpenCode die Installation in Ruhe.

Bei `autoUpdate: true` (Standard) prüft das Plugin in unterstützten OpenCode-Wrappern
(`@latest` oder Versionsbereich) lediglich npm auf neuere Versionen und benachrichtigt
dich, wenn eine verfügbar ist. Exakt festgelegte Versionen wie `opencode-mem@3.0.4`
überspringt es. Das Plugin leert nie den Cache und installiert keine Updates.
OpenCode verwaltet die Updates. Für DiskANN zuerst `opencode-mem@3.1.1` verwenden —
siehe [docs/MIGRATION-3.0.md](https://github.com/tickernelz/opencode-mem/blob/40ba2ff/docs/MIGRATION-3.0.md).

### Automatischer Speicher-Kontext unter OpenCode v2

Das v2-Plugin liefert automatischen Speicher-Kontext über den Systemkontext des Modells.
Diese Blöcke werden nicht zum verfassten User-Prompt hinzugefügt und nicht im Chat-Transkript gespeichert.
Automatischer Speicher-Kontext wird bei jedem verfassten User-Turn aktualisiert, damit
der Recall zum aktuellen Prompt passt (`recall: "relevant"` / `"both"`, Issue #460).

Nach einem Host- oder Plugin-Neustart baut eine fortgesetzte Sitzung ihren Kontext beim
nächsten Modell-Request aus dem aktuellen Speicher neu auf, auch wenn kein neuer User-Prompt eintrifft.
Der neu aufgebaute Kontext kann vom Original abweichen, da sich Memories und Profil weiterentwickeln.
Die Wiederherstellung erzeugt keinen synthetischen User-Prompt und speichert keine zweite Kopie des
Speichertexts im OpenCode-Plugin-Storage. Compaction invalidiert den zwischengespeicherten automatischen
Kontext; die bestehende Compaction-Memory-Wiederherstellung läuft weiterhin.

### Lokalen Checkout verwenden

Um das Plugin aus einem lokalen Quell-Checkout statt aus dem npm-Release zu betreiben, im Checkout `bun install && bun run build` ausführen und die `plugins`-Liste auf das Checkout-Verzeichnis zeigen:

```jsonc
{
  "plugins": ["/absolute/path/to/opencode-mem"],
}
```

Auf die Paketwurzel zeigen, nicht auf `dist/` oder eine einzelne Datei. OpenCode löst ein Verzeichnis-Plugin über Fallback auf `<directory>/index` auf (OpenCode liest bei aktuellem Stand für eine Pfadangabe nicht `package.json` `exports`/`main`), daher liefert dieses Repository ein schlankes Root-`index.js`, das den gebauten v2-Entrypoint aus `dist/plugin.js` re-exportiert, sowie ein Root-`tui.js`, das `dist/tui.js` für den TUI-Companion re-exportiert. Ein Pfad zu einer Datei wird abgelehnt (`configured plugin path must be a directory`), und ein Verzeichnis ohne Root-`index.js` wird stillschweigend übersprungen.

### Optionale Datenbankverschlüsselung im Ruhezustand

AES-256-GCM-Verschlüsselung für lokale Turso-Shards in `~/.config/opencode/opencode-mem.jsonc` aktivieren:

```jsonc
{
  "databaseEncryptionEnabled": true,
}
```

Beim ersten Start erstellt das Plugin `~/.config/opencode/opencode-mem-db.key` (32-Byte-Hex-Key, `chmod 600`) und migriert vorhandene Klartext-Shards. Überschreiben mit `"databaseEncryptionKey": "env://OPENCODE_MEM_DB_KEY"` oder `"file://~/path/to.key"`, wenn du den Key selbst verwaltest. Ohne den Key lassen sich die verschlüsselten Datenbanken nicht öffnen. `databaseEncryptionCipher` wählt die Cipher aus: `aes256gcm` (Standard), `aes128gcm`, `aegis256`, `aegis256x2`, `aegis128l`, `aegis128x2` oder `aegis128x4`.

**Windows:** `%USERPROFILE%\.config\opencode\opencode.json` verwenden (z. B. `C:\Users\<you>\.config\opencode\opencode.json`). Dieses Plugin liest **nicht** `%APPDATA%` oder `%LOCALAPPDATA%` für seinen OpenCode-Plugin-Eintrag — die Datei unter `.config\opencode` im User-Profil ablegen und OpenCode neu starten. Erscheint das Plugin nicht, den Pfad prüfen und erneut neu starten.

Das Plugin wird beim nächsten Start automatisch heruntergeladen.

## Tägliche Nutzung

Du musst OpenCode **nicht** bitten, Dinge zu „merken“, damit das Plugin funktioniert. Mit den Standardeinstellungen baut sich der Speicher auf, während du arbeitest.

### Typischer Tagesablauf

1. Plugin aktivieren (siehe [Erste Schritte](#erste-schritte)) und OpenCode neu starten.
2. KI-Provider für Auto-Capture konfigurieren — empfohlen: `opencodeProvider` + `opencodeModel` (oder `"opencodeModel": "inherit"`). Details unter [Auto-Capture-KI-Provider](#auto-capture-ki-provider).
3. Normal in OpenCode arbeiten. Wenn eine Sitzung idle wird, extrahiert Auto-Capture merkenswerten technischen Kontext und speichert ihn.
4. In späteren Sitzungen werden relevante Memories in den Kontext injiziert (siehe `chatMessage` / Compaction-Einstellungen). Im Web-UI unter `http://127.0.0.1:4747` browsen oder bearbeiten.
5. Das `memory`-Tool nutzen, wenn etwas sofort gespeichert oder abgerufen werden soll (siehe [Verwendungsbeispiele](#verwendungsbeispiele)).

### Automatischer vs. manueller Speicher

| Ansatz                                                  | Wann er läuft                                    | Was du tust                                                                                        |
| ------------------------------------------------------- | ------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| **Auto-Capture** (`autoCaptureEnabled: true`, Standard) | Nach Gesprächsrunden, wenn die Sitzung idle wird | Nichts — die Extraktion ist automatisch                                                            |
| **Manuell** `memory`-Tool / Befehle                     | Auf Abruf                                        | `add`, `search`, `list`, `profile`, `forget`, `list-shards`, `migrate`, `export`, `import`, `help` |

Manuelle Suche/Hinzufügen/Listen funktionieren auch, wenn für Auto-Capture kein Provider konfiguriert ist. Auto-Capture und Lernen des Benutzerprofils brauchen einen Provider, der strukturierte/Tool-Call-Ausgabe liefern kann.

### Speicher vs. AGENTS.md vs. Skills

| In **memory** speichern                                                                      | In **AGENTS.md** / statischen Docs speichern                     | Als **Skills** speichern (Web-UI / `skills.db`)                 |
| -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | --------------------------------------------------------------- |
| Projektspezifische Entscheidungen, Bug-Muster, „wir haben X versucht und es ist gescheitert“ | Stabile Regeln und Workflows, die sich selten ändern             | Wiederverwendbare Prozeduren, die der Agent bei Bedarf lädt     |
| Über Sitzungen hinweg entdeckte Benutzerpräferenzen                                          | Immer gültige Coding-Konventionen und Prozesse                   | Team-editierbare Skill-Packs über denselben Storage             |
| Fakten, die dir über Chats hinweg folgen sollen                                              | Anweisungen, die jeder Agent unabhängig von Retrieval sehen soll | OpenCode-natives `skill`-Tool (V2-Plugin-Bridge)                |

Faustregel: dauerhafte Always-on-Projektanweisungen → `AGENTS.md`; wachsender Arbeitskontext → Speicher; wiederverwendbare On-Demand-Prozeduren → **Skills**.

#### Shared Skills (V2)

- Skills im Web-Explorer anlegen/bearbeiten (**Skills**-Tab unter `/skill-library`).
- Persistiert in `skills.db` unter dem Plugin-Storage-Pfad (nicht als Memory-Vektoren).
- Unter OpenCode **V2** registriert das Plugin aktivierte Skills über `ctx.skill.transform`, sodass der Agent sie mit dem nativen `skill`-Tool laden kann.
- Optionaler HTTP-Katalog für andere OpenCode-Instanzen: `"skills": ["http://127.0.0.1:4747/skills/"]` (liefert `/skills/index.json` und `/skills/<id>/<id>.md` — getrennt vom UI-Pfad).
- REST: `GET/POST /api/v2/skills`, `GET/PUT/DELETE /api/v2/skills/:id`.

### Health-Stats

Der **Stats**-Tab der Web-UI (unter `/stats`) zeigt auf einen Blick die Gesundheit des Memory-Systems: Totals pro Scope, Memory-Zählungen pro Shard mit Warnungen zu veralteten/fehlenden Shards und einem Proxy für Same-Tag-Duplikate, die aktive User-Profil-Version sowie eine 14-Tage-Aktivitätsserie (Captures, übersprungene Captures, Profil-/Compaction-Injections und nach Message gebucketete Fehler) aus den strukturierten Plugin-Logs in `~/.opencode-mem/`. Nur lesend — `GET /api/v2/stats` — und degradiert pro Abschnitt, wenn eine Datenbank fehlt, sodass bei Incidents weiter berichtet wird.

### Intelligente promptbasierte Speicherextraktion

Dieser Begriff in der Feature-Liste ist **Auto-Capture**: Nach einem Gespräch fasst eine Hintergrund-KI-Anfrage technische Arbeit zusammen und speichert sie als Memory. Es ist kein spezieller Prompt von dir nötig. Es nutzt `opencodeProvider` / `opencodeModel`, wenn gesetzt, sonst den manuellen `memoryProvider`-Fallback.

**Zeitpunkt der Zusammenfassung.** Auto-Capture wartet nach dem Abschlussereignis einer Sitzung zu (Debounce): die Zusammenfassung läuft `autoCaptureIdleDelayMs` nach der letzten Runde (Standard `10000`, begrenzt auf `0..3600000`). Erhöhe diesen Wert — zum Beispiel `1200000` (20 Minuten) — wenn das Zusammenfassungsmodell dasselbe Modell ist, das du interaktiv nutzt, und sich Capture-Läufe dahinter einreihen. Mit `autoCaptureIdleResetOnPrompt: true` (opt-in) wird eine ausstehende Zusammenfassung verworfen, sobald du einen neuen Prompt in diese Sitzung sendest, statt dass sie trotzdem läuft: Während du arbeitest, ist sie nicht dringend, und die nächste Idle-Phase setzt die Verzögerung neu. Nichts geht verloren — die Prompts bleiben offen, und das nächste Capture (oder der Wiederherstellungslauf beim Start nach einem Neustart) holt sie nach. Beim Löschen einer Sitzung wird weiterhin sofort erfasst; beim Herunterfahren des Plugins werden ausstehende Timer entfernt.

### Benutzerprofil

Das **Benutzerprofil** ist eine separate, projektübergreifende Zusammenfassung, wie du gerne arbeitest (Präferenzen, Gewohnheiten). Es wird in einem Intervall aktualisiert (`userProfileAnalysisInterval`, Standard alle 10 analysierten Prompts), in der Profilansicht der Web-UI angezeigt und über `memory({ mode: "profile" })` lesbar. Für den Normalbetrieb füllst du es nicht von Hand — das Profil-Lernen füllt es, sobald ein Provider bereit ist. Die Ausgabesprache folgt `autoCaptureLanguage` (Standard `"auto"`, spiegelt die Sprache deiner Prompts), dieselbe Einstellung wie für auto-erfasste Memories.

**„No profile found. Keep chatting to build your profile.“** ist der erwartete Leerzustand, kein Absturz. Profil-Lernen braucht:

1. Laufendes Auto-Capture mit erreichbarem Provider (`opencodeProvider` + `opencodeModel`, oder vollständiger manueller Fallback mit `memoryModel` + `memoryApiUrl`).
2. Genug Sitzungs-Prompts seit der letzten Analyse — mindestens `userProfileAnalysisInterval` (Standard **10**).
3. Dass dieser Provider strukturierte/Tool-Call-Ausgabe unterstützt (gleiche Anforderung wie Auto-Capture).

Wenn du eine Weile gechattet hast und die Meldung weiterhin siehst, prüfe in den Logs, ob Auto-Capture tatsächlich feuert und der konfigurierte Provider erfolgreich ist (fehlgeschlagene Profilanalyse versteckt sich nicht mehr hinter einem generischen Leerzustand, wenn der Provider fehlerhaft ist).

### Web-UI

Öffne `http://127.0.0.1:4747`, um die memory–prompt timeline zu browsen, Captures zu prüfen und das Benutzerprofil zu verwalten. Die UI hat fünf Ansichten: **Project memories** (`/project-memories`), **User profile** (`/user-profile`), **Skill library** (`/skill-library`), **Markdown vault** (`/markdown-vault`) und **Stats** (`/stats`). Ändere den Port mit `webServerPort`, oder setze `webServerEnabled: false`, um ohne die Web-UI zu arbeiten. Bindest du den Server über Loopback hinaus, siehe [Web-UI HTTP Basic Auth](#web-ui-http-basic-auth).

## Verwendungsbeispiele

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

Web-Oberfläche unter `http://127.0.0.1:4747` für visuelle Speicherverwaltung und -browsing.

**Netzwerk-Binding-Sicherheit:** `webServerHost` auf `127.0.0.1` lassen, sofern du die UI nicht absichtlich exponierst. Binding auf `0.0.0.0` (oder jeden Non-Loopback-Host) erfordert `webServerApiToken`; alle `/api/*`-Requests müssen dann `Authorization: Bearer <token>` oder `X-Opencode-Mem-Token` senden. Die UI mit `?apiToken=<token>` öffnen, damit der Browser den Token speichert und mitsendet.

Dimensionsmigrationen erzeugen zuerst jedes neue Embedding, importieren sie in einen temporären indexierten Shard, verifizieren die Zeilenanzahl und ersetzen erst dann die Originaldatei. Fehlgeschlagene Migrationen lassen den Quell-Shard unberührt.

## Wichtige Konfiguration

Konfiguration unter `~/.config/opencode/opencode-mem.jsonc`:

**Windows:** `%USERPROFILE%\.config\opencode\opencode-mem.jsonc` (dasselbe Verzeichnis `.config\opencode` wie oben — nicht AppData). Der Standard-Storage löst sich zu `%USERPROFILE%\.opencode-mem\data` auf (die `~`-Form expandiert unter Windows ebenfalls zu deinem User-Home).

Beim ersten Start erstellt das Plugin eine kurze Konfiguration. Weitere Optionen findest du in [`opencode-mem.example.jsonc`](../../opencode-mem.example.jsonc).

Häufig angepasste Top-Level-Optionen:

| Option                                                                | Standard                        | Funktion                                                                                                                                   |
| --------------------------------------------------------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `storagePath`                                                         | `"~/.opencode-mem/data"`        | Speicherort der Memory-Datenbanken.                                                                                                        |
| `webServerEnabled` / `webServerPort` / `webServerHost`                | `true` / `4747` / `"127.0.0.1"` | Schalter, Port und Bind-Adresse des Web-UI-Servers.                                                                                        |
| `autoCaptureEnabled`                                                  | `true`                          | Fasst inaktive Sessions zu Memories zusammen (benötigt einen Provider, siehe [Auto-Capture AI Provider](#auto-capture-ki-provider)).       |
| `autoCaptureIdleDelayMs` / `autoCaptureIdleResetOnPrompt`             | `10000` / `false`               | Wie lange eine Sitzung inaktiv bleiben muss, bevor diese Zusammenfassung läuft, und ob die Rückkehr in die Sitzung einen ausstehenden Lauf verwirft. |
| `similarityThreshold` / `maxMemories`                                 | `0.6` / `10`                    | Minimaler Ähnlichkeitswert und maximale Anzahl an Ergebnissen für die Memory-Suche.                                                        |
| `injectProfile`                                                       | `true`                          | Fügt das User profile (Präferenzen, Muster, Workflows) in den KI-Kontext ein.                                                             |
| `deduplicationEnabled` / `deduplicationSimilarityThreshold`           | `true` / `0.9`                  | Erkennt und entfernt doppelte Memories.                                                                                                    |
| `autoCleanupEnabled` / `autoCleanupRetentionDays`                     | `true` / `30`                   | Löscht höchstens einmal täglich Prompts, die älter als der Aufbewahrungszeitraum sind, und Memories, die innerhalb dieses Zeitraums nicht aktualisiert wurden. Angepinnte Memories bleiben erhalten. |
| `showAutoCaptureToasts` / `showUserProfileToasts` / `showErrorToasts` | `true`                          | Toasts für auto-capture, Profil-Updates und Fehler.                                                                                        |
| `autoUpdate`                                                          | `true`                          | Prüft npm nur in unterstützten OpenCode-Wrappern und meldet neuere Versionen. Überspringt exakte Pins. OpenCode verwaltet Updates.           |

### [Markdown-Vault-Backend (`memoryBackend`)](../../docs/de/configuration.md#markdown-vault-backend-memorybackend)

### [Erfassung und Injection von Chat-Nachrichten (`chatMessage`)](../../docs/de/configuration.md#erfassung-und-injection-von-chat-nachrichten-chatmessage)

### [Update-on-capture (optional)](../../docs/de/configuration.md#update-on-capture-optional)

### [Dreaming (optionale Memory-Konsolidierung)](../../docs/de/configuration.md#dreaming-optionale-memory-konsolidierung)

### [Embeddings wählen / konfigurieren](../../docs/de/configuration.md#embeddings-wählen--konfigurieren)

### [Speicher-Scope](../../docs/de/configuration.md#speicher-scope)

### [Web-UI HTTP Basic Auth](../../docs/de/configuration.md#web-ui-http-basic-auth)

### [Gemeinsamen Projektspeicher über verschachtelte Repos teilen](../../docs/de/projects.md#gemeinsamen-projektspeicher-über-verschachtelte-repos-teilen)

### [Projektspeicher verschieben oder wiederherstellen](../../docs/de/projects.md#projektspeicher-verschieben-oder-wiederherstellen)

### [Auto-Capture-KI-Provider](../../docs/de/providers.md#auto-capture-ki-provider)

## Öffentliche Subpath-Exports

Zusätzlich zum Haupt-Plugin-Entrypoint exponiert `opencode-mem` einen stabilen Subpath,
den andere opencode-Plugins direkt importieren können. Das vermeidet, Container-Tag-
Konventionen reverse-engineeren zu müssen, wenn Drittanbieter-Tools geschrieben werden, die
in denselben Speicher lesen oder schreiben.

### `opencode-mem/tags`

Kanonische Container-Tag-Helfer. Dieselben Funktionen, die opencode-mem selbst nutzt,
um auto-erfasste Memories zu scopen.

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

Von diesen Helfern erzeugte Tags entsprechen dem, was Auto-Capture schreibt, sodass Drittanbieter-
Plugins, die `POST /api/v2/memories` aufrufen, in denselben Shards landen, die der Rest
des Systems bereits versteht. Handgemachte Tags, deren Substring nicht
`_project_` oder `_user_` ist, landen in Shadow-Shards, die `/api/v2/stats` und
`/api/v2/memories` stillschweigend herausfiltern — diese Helfer vermeiden diese Falle.

## Entwicklung & Beitrag

Lokal bauen und testen:

```bash
bun install
bun run build
bun test
bun run check
```

`bun run check` führt `format:check`, `lint` und `typecheck` aus; `bun run format` schreibt die Formatierung neu.

Die [Dokumentation](https://opencode-mem.zhafron.my.id/docs/) wird aus dieser README, den Anleitungen unter `docs/` und den Übersetzungen unter `.github/i18n/` generiert; die [Landingpage](https://opencode-mem.zhafron.my.id) liegt in `github-site/src/`. Jede README-Überschrift muss in `github-site/docs-map.json` einer Docs-Seite zugeordnet sein, sonst schlägt der Site-Build fehl. Baue die Site lokal mit `cd github-site && bun install && bun run build`.

Dieses Projekt sucht aktiv Beiträge, um das maßgebliche Memory-Plugin für KI-Coding-Agenten zu werden. Ob du Bugs behebst, Features hinzufügst, Dokumentation verbesserst oder die Embedding-Modell-Unterstützung erweiterst — deine Beiträge sind entscheidend. Die Codebasis ist gut strukturiert und bereit für Erweiterungen. Bitte Issues mit den Vorlagen Issue oder Feature request öffnen und beim Einreichen eines PRs die Pull-Request-Vorlage ausfüllen — wir reviewen und mergen Beiträge zügig.

**README-Übersetzungen:** `README.md` (Englisch) ist die Quelle der Wahrheit. Wenn du dessen Inhalt änderst, aktualisiere die Dateien unter `.github/i18n/` (`README.de.md`, `README.zh.md`, `README.ar.md`, `README.tr.md`, `README.nl.md` und `README.fr.md`) entsprechend.

## Lizenz & Links

MIT License - siehe LICENSE-Datei

- **Website**: https://opencode-mem.zhafron.my.id
- **Dokumentation**: https://opencode-mem.zhafron.my.id/docs/
- **Repository**: https://github.com/tickernelz/opencode-mem
- **Issues**: https://github.com/tickernelz/opencode-mem/issues
- **npm**: https://www.npmjs.com/package/opencode-mem
- **OpenCode Platform**: https://opencode.ai

Inspiriert von [opencode-supermemory](https://github.com/supermemoryai/opencode-supermemory)
