## Markdown-Vault-Backend (`memoryBackend`)

Standardmäßig liegen Memories nur in Turso unter `storagePath`. Optional kannst du einen **generischen Markdown-Ordner** als Source of Truth setzen (Obsidian-/Raneto-kompatible reine `.md`-Dateien — keine Obsidian-spezifische Integration):

```jsonc
{
  "memoryBackend": "markdown",
  "markdownPath": "~/Documents/LLM-Wiki",
}
```

| Schlüssel       | Standard     | Was er tut                                                                                                                                                   |
| --------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `memoryBackend` | `"database"` | `"database"` hält den Inhalt in Turso. `"markdown"` nutzt alle `.md`-Dateien unter `markdownPath` als Source of Truth.                                       |
| `markdownPath`  | —            | Erforderlich bei `memoryBackend: "markdown"`. Absoluter oder `~/…`-Pfad zum Vault-Ordner. Kein separates Memory-Unterverzeichnis — der Pfad _ist_ der Store. |

Wenn Markdown-Modus aktiv ist:

- Vom Plugin erzeugte Memories werden als `{id}.md` mit YAML-Frontmatter + Body geschrieben.
- Vorhandene Notizen im Ordner (beliebiger Markdown-Seitenstil) werden importiert/indexiert; Turso ist nur ein neu aufbaubarer Semantic-Search-Index.
- Datei-Adds/Edits/Deletes werden beobachtet und neu indexiert; die Web-UI zeigt nur in diesem Modus eine **Markdown**-Sidebar-Seite (Status, Dateiliste, Reindex).
- Der Wechsel zu Markdown baut den Index aus dem Ordner neu auf. Reine Datenbankeinträge ohne passende Datei werden nur nach einem lesbaren, vollständigen Scan eines nicht leeren Vaults entfernt. Exportiere zuerst mit `memory export`, wenn du alte Datenbank-Memories behalten möchtest.
- Der Abgleich überspringt das Löschen und gibt eine Warnung aus, wenn der Vault fehlt, nicht lesbar ist, nur teilweise gescannt oder verarbeitet wurde oder keine Markdown-Dateien enthält; bereits indexierte Memories bleiben erhalten. Stelle den Vault wieder her oder behebe das Problem und indexiere ihn erneut. Um die indexierte Memory der letzten Datei absichtlich zu entfernen, lösche diese Memory ausdrücklich über das Tool oder die Web-UI.
- Bei einem funktionierenden, nicht leeren Vault werden indexierte Memories ohne zugehörige Datei weiterhin endgültig gelöscht. Exportiere die Daten oder erstelle vorher ein Backup: Diese Schutzmaßnahmen ersetzen kein Backup und erkennen keine unvollständige Synchronisierung, die wie ein funktionierender, nicht leerer Vault aussieht.

## Erfassung und Injection von Chat-Nachrichten (`chatMessage`)

Diese Einstellungen liegen unter dem Schlüssel `chatMessage` in `~/.config/opencode/opencode-mem.jsonc`:

| Option                                                 | Standard         | Was sie tut                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------ | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `enabled`                                              | `true`           | Verfasste User-Prompts erfassen und Speicher-Kontext injizieren.                                                                                                                                                                                                                                                                |
| `recall`                                               | `"relevant"`     | Auswahl injizierter Memories: `"relevant"` bettet die User-Nachricht ein und sucht per Vektor (jeder Turn); `"both"` bevorzugt relevant und füllt mit Newest-N auf. Früheres `"recent"` mappt auf `"relevant"`. Kontext wird bei jedem verfassten Turn neu geladen (Issue #460).                                                |
| `recallScope`                                          | `"default"`      | Scope für Auto-Recall: `"default"` folgt `memory.defaultScope`, oder `"project"` / `"all-projects"`. Bei All-Projects erhalten Treffer aus dem aktuellen Projekt einen kleinen Similarity-Boost.                                                                                                                                |
| `similarityThreshold`                                  | (Top-Level)      | Optionale Untergrenze pro Injection; sonst wird das Top-Level-`similarityThreshold` verwendet.                                                                                                                                                                                                                                  |
| `maxMemories` / `excludeCurrentSession` / `maxAgeDays` | `3` / `true` / — | Wie viele Memories der injizierte Kontext hält, ob Memories aus der aktuellen Sitzung ausgeschlossen werden, und optionaler Alters-Cutoff in Tagen.                                                                                                                                                                             |
| `filterInjectedPrompts`                                | `true`           | Prompt-Text überspringen, der vom Host oder anderen OpenCode-Plugins injiziert wurde (System-Reminders, Orchestrierungsanweisungen, Background-Task-Benachrichtigungen), damit er nie so gespeichert wird, als hätte ihn der User getippt.                                                                                      |
| `injectionMarkers`                                     | Built-ins        | Zusätzliche Marker zur Erkennung injizierter Blöcke; werden zur Built-in-Liste hinzugefügt, ersetzen sie nie.                                                                                                                                                                                                                   |
| `captureChildSessions`                                 | `false`          | Prompts aus Orchestrator-Child-Sitzungen erfassen (Sitzungen mit `parentID`, z. B. OpenCode-Task-/Subagent-Children). Deren „User“-Nachrichten schreibt der Parent-Agent, nicht du — daher werden sie standardmäßig nicht gespeichert, auto-captured, für Profil-Lernen genutzt oder mit injiziertem Speicher-Kontext versehen. |

Ausschlüsse nach Sitzung und Alter werden vor dem Limit für injizierte Memories
angewendet. Ausgeschlossene Memories belegen daher keine Plätze, die für geeignete
Memories verfügbar wären. Mit `chatMessage.maxMemories` auf `0` wird die Injektion
von Projekt-Memories deaktiviert; das Nutzerprofil kann weiterhin injiziert werden,
wenn es aktiviert ist.

Injizierte Memory-Tags kennzeichnen `selection="recent"` oder `selection="semantic"`.
Recent-Auswahlen (einschließlich Fallback und Recent-Auffüllung bei `both`) haben keinen
numerischen Score. Semantic-Auswahlen tragen, sofern verfügbar, einen endlichen `retrieval_score`;
dies ist ein Ranking-Signal, das den Boost für das aktuelle Projekt enthalten kann, keine
Wahrscheinlichkeit für Relevanz oder sachliche Richtigkeit. Fehlende oder ungültige Scores
werden weggelassen. Dies ersetzt das frühere Prompt-Attribut `relevance="...%"`, ohne
Auswahl, Reihenfolge, Inhalt oder Herkunft der Memories zu ändern. Compaction behält ihr
bisheriges Format.

Wenn semantischer Recall fehlschlägt (z. B. weil Embedding nicht verfügbar ist), fallen
`relevant` und `both` auf die bestehende Recent-Liste zurück, mit denselben Einschränkungen
für Scope, Anzahl, Sitzung und Alter. Eine erfolgreiche Suche ohne geeignete Treffer bleibt
bei `relevant` leer; `both` füllt wie gewohnt mit recent auf. Warnungen zu Partial-Shards
lösen keinen Fehler-Fallback aus. Schlägt auch der Recent-Fallback fehl, bleibt der Recall
leer und nicht fatal. Das Fallback-Verhalten bei fehlender Query und das Neuladen pro Turn
bleiben unverändert.

## Update-on-capture (optional)

Opt-in-Pfad, der Memories aktuell hält, wenn sich Fakten ändern. Bei
`updateOnCaptureEnabled: true` bettet Auto-Capture die neue Summary ein, sucht ähnliche
Memories oberhalb von `updateOnCaptureSimilarityThreshold` (Standard `0.75`) und lässt das
Capture-Modell zwischen `add`, `update` (in-place überschreiben) und `supersede` (neu
speichern + alt soft-deleten in den Papierkorb) wählen. Gepinnte Memories werden übersprungen.
Standard ist aus, damit bestehende Installationen add-only bleiben.

```jsonc
"updateOnCaptureEnabled": true,
"updateOnCaptureSimilarityThreshold": 0.75,
"updateOnCaptureMaxCandidates": 5,
```

Tipp: Bei `Xenova/nomic-embed-text-v1` verbessert `embeddingUseTaskPrefixes: true` (und ggf.
ein niedrigeres Recall-`similarityThreshold`) oft die Trefferqualität bei längeren Memories.
In 3.0 ist der Default `true`; nach dem Upgrade ggf. re-embedden oder `embeddingUseTaskPrefixes: false` setzen.

## Dreaming (optionale Memory-Konsolidierung)

Opt-in-Hintergrundlauf, der **verwandte** Memories findet (über `dreaming.relatedThreshold`,
Standard `0.75`, unabhängig von `deduplicationSimilarityThreshold`), sie über
`opencodeProvider`/`opencodeModel` mit `merge` / `update` / `supersede` / `keep` / `flag`
(Widersprüche) konsolidiert und ersetzte Einträge soft-deleten (wiederherstellbarer
Papierkorb). Gepinnte Memories bleiben unberührt. Mit `dreaming.crossProject: true` (oder
`memory.defaultScope: "all-projects"`) gruppiert Dreaming über Projekt-Tags; User-Scope
bleibt getrennt. Konfiguration unter `dreaming` in `opencode-mem.jsonc` (`enabled` Standard
`false`). Die Web-UI bietet **Papierkorb** und **Dreaming**. Soft-gelöschte Zeilen werden
nach `dreaming.trashRetentionDays` beim Cleanup hart bereinigt.

## Embeddings wählen / konfigurieren

Embeddings treiben die Ähnlichkeitssuche für Memories und das Benutzerprofil. Konfiguration in derselben Datei (`~/.config/opencode/opencode-mem.jsonc`). Es gibt **kein MLX-Backend** — lokale Embeddings nutzen `@huggingface/transformers` mit ONNX, nicht Apple MLX.

**Lokal (Standard):** nur `embeddingModel` setzen. Beim ersten Einsatz wird das Modell von Hugging Face heruntergeladen und unter `{storagePath}/.cache` zwischengespeichert (Standard `~/.opencode-mem/data/.cache`). Die Gewichte bleiben bis `embeddingIdleTimeoutMs` Leerlauf im Speicher (Standard 10 Minuten); danach lädt die nächste Memory-Operation sie wieder aus dem lokalen Cache (etwa eine Sekunde, kein erneuter Download). `embeddingIdleTimeoutMs: 0` hält sie für die Prozesslebensdauer geladen.

**Remote (OpenAI-kompatibel):** sowohl `embeddingApiUrl` als auch `embeddingApiKey` setzen. Das Plugin ruft dann `{embeddingApiUrl}/embeddings` mit Bearer-Token auf. `embeddingApiKey` akzeptiert dieselben Secret-Formate wie `memoryApiKey` (`literal`, `env://…`, `file://…`).

**Docker / nur Remote (#525):** `@huggingface/transformers` und `onnxruntime-node` sind `optionalDependencies` (Standard-Install behält sie). Nur die Config verkleinert `node_modules` nicht — nach dem Install `node_modules/@huggingface/transformers`, `onnxruntime-node` und `onnxruntime-web` löschen (~740 MB). Nicht `install --omit=optional` allein nutzen (entfernt auch Turso-Plattform-Bindings).

| Schlüssel                  | Rolle                                                                                                                                          |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `embeddingModel`           | Hugging-Face-ID (lokal) oder API-Modellname (remote). Standard: `Xenova/nomic-embed-text-v1`                                                   |
| `embeddingDimensions`      | Optionaler Override; meist weglassen — Dimensionen werden aus einer Built-in-Map nachgeschlagen                                                |
| `embeddingPooling`         | Lokales Pooling: `"mean"` (Standard), `"cls"` oder `"last_token"`. Ungesetzt → kleines Known-Model-Preset oder `"mean"`                        |
| `embeddingQueryPrefix`     | Präfix für Query-Task-Embeddings. Ungesetzt → Modell-Preset oder Nomic, wenn `embeddingUseTaskPrefixes` true ist. Explizites `""` deaktiviert  |
| `embeddingDocumentPrefix`  | Präfix für Document-Task-Embeddings (gleiche Auflösungsregeln wie `embeddingQueryPrefix`)                                                      |
| `embeddingUseTaskPrefixes` | Opt-in für Nomic-Präfixe `search_query:` / `search_document:`, wenn Custom-/Preset-Präfixe nicht gesetzt sind. Standard `true`                 |
| `embeddingDtype`           | Optionaler lokaler ONNX-Dtype-Override (z. B. `"q8"`, `"fp32"`). Wenn gesetzt, an transformers.js `pipeline({ dtype })` übergeben              |
| `embeddingIdleTimeoutMs`   | Lokales Modell nach so vielen Millisekunden Leerlauf freigeben. Standard `600000` (10 Minuten). `0` hält es für die Prozesslebensdauer geladen |
| `embeddingApiUrl`          | Basis-URL für eine OpenAI-kompatible Embeddings-API (kein trailing Path über `/v1` hinaus)                                                     |
| `embeddingApiKey`          | API-Key für diesen Endpoint (zusammen mit `embeddingApiUrl` erforderlich)                                                                      |

Empfohlene lokale Modelle:

| Modell                               | Dims | Hinweise                                           |
| ------------------------------------ | ---- | -------------------------------------------------- |
| `Xenova/nomic-embed-text-v1`         | 768  | Standard; mehrsprachig, 8192 Kontext; Mean-Pooling |
| `Xenova/jina-embeddings-v2-base-en`  | 768  | Nur Englisch, 8192 Kontext                         |
| `Xenova/jina-embeddings-v2-small-en` | 512  | Schneller, 8192 Kontext                            |
| `Xenova/all-MiniLM-L6-v2`            | 384  | Sehr schnell, 512 Kontext                          |
| `Xenova/all-mpnet-base-v2`           | 768  | Gute Qualität, 512 Kontext                         |
| `Xenova/bge-m3`                      | 1024 | Mehrsprachig; Auto-CLS-Pooling                     |
| `intfloat/multilingual-e5-large`     | 1024 | Auto-Präfixe `query:` / `passage:`                 |

Beispiel — Remote-OpenAI-Embeddings:

```jsonc
{
  "embeddingApiUrl": "https://api.openai.com/v1",
  "embeddingApiKey": "env://OPENAI_API_KEY",
  "embeddingModel": "text-embedding-3-small",
}
```

Beispiel — lokal bge-m3 (Pooling defaultet über Preset auf CLS; bei Bedarf überschreiben):

```jsonc
{
  "embeddingModel": "Xenova/bge-m3",
  // "embeddingPooling": "cls",
  // "embeddingDtype": "q8",
}
```

Änderungen an `embeddingModel`, Dimensionen, Pooling oder Task-Präfixen können erfordern, gespeicherte Memories neu zu embedden, damit Store- und Query-Vektoren ausgerichtet bleiben. Besser einmal ein Modell (und Pooling-/Präfix-Einstellungen) wählen und für ein gegebenes Datenverzeichnis dabei bleiben. Bekannte Hugging-Face-Spiegel derselben Gewichte (z. B. Legacy-Metadaten `baai/bge-m3` vs. Config `Xenova/bge-m3`) gelten als derselbe Vektorraum und erzwingen kein Re-Embed.

**Nicht unterstützt — Intel Mac (`darwin/x64`):** Lokale Persistenz erfordert `@tursodatabase/database`, das kein natives Intel-Mac-Binding veröffentlicht. Feste `onnxruntime-node`-Releases (`1.24.1+`, einschließlich des gepinnten `1.31.1`) fehlen ebenfalls unter darwin/x64. Apple-Silicon-Mac, Linux oder Windows nutzen, oder einen Remote-Endpoint über `embeddingApiUrl` + `embeddingApiKey` (Beispiel oben). Auf unterstützten Plattformen pinnt `opencode-mem` `onnxruntime-node@1.31.1` (Ort::Env-Teardown-Fix aus `1.24.1` / #225) und lädt Transformers über einen CJS-Resolve-Shim, damit verschachtelte OpenCode-Installs dieses Binding behalten. Transformers wird vor Installation dieses Shims auf einen absoluten Pfad aufgelöst, damit OpenCodes Bun-`--compile`-Host nicht mit `Cannot find module '@huggingface/transformers' from ''` scheitert. Nach dem Upgrade den verschachtelten Plugin-Cache von OpenCode löschen (`~/.cache/opencode/packages/opencode-mem@*`) und neu installieren.

## Speicher-Scope

- `scope: "project"`: nur das aktuelle Projekt abfragen. Das ist der Standard.
- `scope: "all-projects"`: `search` / `list` über alle Projekt-Shards abfragen.
- `memory.defaultScope` setzt den Standard-Query-Scope, wenn kein expliziter Scope angegeben ist.

## Web-UI HTTP Basic Auth

Wenn `webServerHost` auf etwas anderes als Loopback gesetzt ist (z. B. `0.0.0.0`), ist die Web-UI für jeden im Netzwerk erreichbar. Damit deine Memories nicht im LAN liegen, den Webserver über HTTP Basic Auth in derselben Config-Datei wie alles andere absichern:

```jsonc
{
  "webServerHost": "0.0.0.0", // optional: UI aus dem LAN erreichen
  "webServerAuthPassword": "pick-a-strong-one",
  "webServerAuthUsername": "admin", // optional, Standard ist der aktuelle OS-User
}
```

| Feld                    | Standard          | Wirkung                                                                                                                              |
| ----------------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `webServerAuthPassword` | _(leer)_          | Wenn gesetzt, verlangt der Server bei jedem Request HTTP-Basic-Auth-Credentials. Leer lassen für das standardmäßig offene Verhalten. |
| `webServerAuthUsername` | OS-User (`$USER`) | Vom Basic-Auth-Challenge geforderter Username.                                                                                       |

`webServerAuthPassword` akzeptiert dieselben Secret-Formate wie `memoryApiKey`:

- ein Literal-String (einfach, für persönliche Maschinen in Ordnung),
- `env://SOME_ENV_VAR`, um den Wert beim Start aus der Umgebung zu lesen,
- `file:///path/to/secret`, um ihn aus einer Datei zu lesen (`chmod 600` empfohlen — das Plugin warnt, wenn die Datei world-readable ist).

Der Browser zeigt seinen nativen Basic-Auth-Dialog und merkt sich die Credentials für die aktuelle Sitzung; alle Browserfenster zu schließen verwirft sie, sodass beim erneuten Öffnen des Browsers wieder angemeldet werden muss. Credentials werden mit einem Constant-Time-Check verglichen, und die nicht authentifizierte 401-Antwort trägt `Cache-Control: no-store`, damit kein Zwischen-Cache sie wiedergibt. CORS wird auch gelockert, sobald Auth an ist, sodass andere Tools im selben LAN nach Authentifizierung mit der API sprechen können.
