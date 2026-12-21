## Auto-Capture-KI-Provider

Auto-Capture führt eine Hintergrund-KI-Anfrage aus, um technische Arbeit zusammenzufassen und als Memory zu speichern. Es braucht eine der Provider-Konfigurationen unten.

**Empfohlen:** Einen Provider nutzen, der in opencode bereits authentifiziert ist und strukturierte Ausgabe unterstützt:

```jsonc
"opencodeProvider": "anthropic",
"opencodeModel": "claude-haiku-4-5-20251001",
```

Das Plugin stellt strukturierte Output-Requests an die Session-API von opencode, statt Provider-Endpoints direkt aufzurufen, sodass opencode Auth, Token-Refresh und Provider-Routing besitzt. Der Provider-Name muss einem Eintrag aus `opencode providers list` entsprechen, und das gewählte Modell muss strukturierte JSON-Ausgabe über opencode unterstützen.

Optional eine Reasoning-Variante des Modells mit `"opencodeVariant": "xhigh"` pinnen (z. B. für grok-4.7). Sie gilt für die internen LLM-Aufrufe des Plugins (Auto-Capture-Zusammenfassungen, Profil-Lernen, Profil-Cleanup), auch wenn `opencodeModel` `"inherit"` ist, sodass Hintergrundarbeit ein anderes Reasoning-Level als die interaktive Sitzung nutzen kann.

Langsame Reasoning-Modelle (oder sehr große Profil-Prompts) können das Standard-Budget von 90 s für strukturierte Ausgabe überschreiten. `"opencodeTimeoutMs"` (Millisekunden) setzen, um es für interne Structured-Output-Aufrufe (Auto-Capture-Zusammenfassungen, Profil-Lernen) zu verlängern — z. B. `"opencodeTimeoutMs": 180000` für 3 Minuten. Werte werden auf 10000..600000 geklemmt; der Standard bleibt 90000. Numerische Strings werden coerced.

Profil-Cleanup-Timeouts sind separat: externes/manuelles API-Cleanup defaultet auf 60 s über `"userProfileCleanupTimeoutMs"` (gleiche Klemme 10000..600000; z. B. `"userProfileCleanupTimeoutMs": 180000`). OpenCode-Session-Cleanup behält ein festes 300-s-Budget. Das Node-HTTP-Idle-Timeout wird als `max(userProfileCleanupTimeoutMs, 300000) + 30000` abgeleitet, und der Web-UI-Fetch für `/ai-cleanup` erlaubt bis 630 s, damit keine Schicht ein erhöhtes externes Deadline unterbietet.

Unterstützte Provider: jeder von `opencode providers list` gelistete Provider (z. B. `anthropic`, `openai`, `github-copilot`, `openrouter`, ...).

**Eingebaute Free-/Zen-Modelle** unter der Provider-ID `opencode` (z. B. `big-pickle`) können die internen Structured-Output-Sitzungen des Plugins oft nicht ausführen — OpenCode lehnt sie außerhalb des interaktiven Chats möglicherweise ab. Besser einen authentifizierten Provider aus `opencode providers list` verwenden oder `"opencodeModel": "inherit"` nutzen, damit Capture dem Modell folgt, das du in der Sitzung bereits verwendest.

Ist `autoCaptureEnabled` `true` (Standard), aber weder `opencodeProvider`/`opencodeModel` noch ein vollständiger manueller Fallback konfiguriert, loggt das Plugin eine Warnung und zeigt beim Start einen Toast (wenn `showErrorToasts` aktiviert ist), sodass fehlende Konfiguration sichtbar ist, ohne Logs durchsuchen zu müssen.

Wenn `opencodeProvider` und `opencodeModel` gesetzt sind, haben sie standardmäßig Vorrang vor den manuellen `memoryProvider`-Einstellungen unten (`"autoCaptureProviderOrder": "opencode-first"`). `"autoCaptureProviderOrder": "external-first"` setzen, um die manuelle API zu bevorzugen, wenn beide konfiguriert sind (nützlich, wenn die Session-API des Hosts ausgelastet/langsam ist); der andere Kanal dient als Fallback. `"opencodeTimeoutMs"` senken, um früher vom opencode-Kanal auf den Fallback umzuschalten.

**Sitzungsmodell folgen:** `"opencodeModel": "inherit"` setzen, um zur Aufrufzeit ein konkretes OpenCode-Modell statt einer gepinnten ID zu nutzen. Für **Auto-Capture** wird jeder Prompt über den `chat.params`-Hook aufgezeichnet und der Capture-Request wiederverwendet Provider/Modell dieses Prompts. Für **Profil-Lernen** und andere Structured-Output-Pfade (die nicht an eine einzelne User-Nachricht gebunden sind) nutzt `inherit` zuerst das zuletzt vom Host über `chat.params` / den V2-Context-Hook gemeldete Modell und fällt danach auf die Recent-Liste in OpenCodes `model.json` zurück, falls vorhanden (bevorzugt den konfigurierten `opencodeProvider`). OpenCode v2 schreibt `model.json` nicht mehr; dort ist das In-Process-Sitzungsmodell der primäre Fallback. Das wörtliche Modell-ID `inherit` zu senden ist nie gültig und verursachte zuvor `ProviderModelNotFoundError: Model not found: <provider>/inherit` auf diesen Pfaden. `opencodeProvider` bleibt als normale Config-Gate erforderlich.

**Fallback:** Manuelle API-Konfiguration (wenn opencodeProvider nicht genutzt wird):

```jsonc
"memoryProvider": "openai-chat",
"memoryModel": "vendor/fast-model",
"memoryApiUrl": "https://llm.example.com/v1",
"memoryApiKey": "env://MY_GATEWAY_API_KEY",
```

**API-Key-Formate:**

```jsonc
"memoryApiKey": "sk-..."
"memoryApiKey": "file://~/.config/opencode/api-key.txt"
"memoryApiKey": "env://OPENAI_API_KEY"
```

Zusätzliche Vendor ohne Core-Änderung über `memoryProviders` registrieren, dann die Id mit `memoryProvider` wählen (API-Key weiterhin nötig; `apiUrl` / `model` kommen aus dem Eintrag):

```jsonc
"memoryProviders": {
  "my-gateway": {
    "protocol": "openai-chat",
    "apiUrl": "https://llm.example.com/v1",
    "model": "vendor/fast-model",
    "envKeys": ["MY_GATEWAY_API_KEY"]
  }
},
"memoryProvider": "my-gateway",
"memoryApiKey": "env://MY_GATEWAY_API_KEY"
```

Integrierte Anbieter-IDs sind reserviert und dürfen in `memoryProviders` nicht neu definiert werden.

Manuelle `memoryProvider`-Modi:

- `openai-chat`: OpenAI-Chat-Completions-kompatible API mit Tool-/Function-Calling. Kann mit kompatiblen Proxies wie LiteLLM nur funktionieren, wenn das gewählte Upstream-Modell und der Proxy Tool-Calls erhalten.
- `openai-responses`: OpenAI Responses API mit Function-Call-Ausgabe.
- `anthropic`: Anthropic Messages API mit Tool Use.
- `minimax`: MiniMax Anthropic-Messages-kompatibler Endpoint. `memoryApiUrl` auf den globalen Endpoint (`https://api.minimax.io`) oder den [China-Endpoint](https://platform.minimaxi.com/docs/api-reference/text-anthropic-api.md) (`https://api.minimax.cn`) setzen; der Pfad `/anthropic/v1/messages` und der Header `x-api-key` werden automatisch angewendet. `MiniMax-M3.1-Flash` (empfohlen) oder `MiniMax-M3` verwenden, beide mit 1.000.000-Token-Kontext. Flash denkt immer; optional `memoryExtraParams` auf `{ "output_config": { "effort": "max" } }` setzen mit `low`, `medium`, `high`, `xhigh` oder `max` (Standard). Flash lehnt deaktiviertes Thinking und Effort `none` ab und unterstützt kein `service_tier`. M3-Thinking ist auf diesem Endpoint standardmäßig aus; aktivieren mit `{ "thinking": { "type": "adaptive" } }`. Modell-IDs bleiben explizit konfiguriert; vorhandene Custom- oder Legacy-IDs werden unverändert durchgereicht. Siehe die [MiniMax-Kompatibilitätsreferenz](https://platform.minimax.io/docs/api-reference/text-anthropic-api.md).

Bisher integrierte OpenAI-kompatible Anbieter-IDs funktionieren weiterhin als Aliasse für `openai-chat`. Die bisherigen Standardwerte für Endpunkt und Modell sowie die vorgesehenen Umgebungsvariablen für API-Schlüssel bleiben erhalten. Bestehende Konfigurationen müssen nicht geändert werden.

Manuelle API-Anfragen senden Prompts für Auto-Capture und Profil einschließlich relevantem Gesprächskontext an den konfigurierten Endpunkt.

Fehlerbehebung:

- Auto-Capture-Fehler blockieren die manuelle Nutzung des `memory`-Tools nicht.
- Auto-Capture bewahrt begrenzten finalen Assistant-Text und terminale Tool-Ergebnisse aus
  zugestellten V1/V2-Events, bevor die verzögerte Zusammenfassung läuft. Normales Idle-Capture
  bevorzugt weiterhin das Live-Transkript des Hosts; bereite ausstehende Evidenz ist der Fallback,
  wenn die Sitzung bereits weg ist (Löschung oder Startup-Replay). Die Wiederherstellung ist auf
  dasselbe Projekt beschränkt und nutzt den normalen Capture-Provider und die Claim-Queue. Sie
  leitet abgeschlossene Arbeit nicht allein aus der Anfrage ab. Das Löschen einer OpenCode-Sitzung
  löscht diese ausstehende Memory-Evidenz oder bereits erfasste Memories **nicht**.
- Ausstehende Evidenz wird vor der Persistierung um Private-Tags bereinigt (einschließlich Tags,
  die finale Textteile innerhalb einer Assistant-Nachricht überspannen); Reasoning, Anhänge, rohe
  Provider-Metadaten, Streaming-Deltas und Tool-Argumente sind ausgeschlossen. Limits sind 16 KiB
  pro Part, 16 Parts pro Prompt, 256 Parts global (höchstens 4 MiB Text) und 64 KiB pro Capture.
  Kürzungen werden markiert; die ältesten Parts werden verdrängt, wenn das Budget überschritten
  wird. Evidenz läuft nach 24 Stunden ab und wird beim nächsten Store-Zugriff bereinigt. Sie wird
  gelöscht, wenn Capture abschließt/überspringt oder ihr Prompt über bestehende Lösch-/Retention-Pfade
  entfernt wird. Dies sind logische Aufbewahrungslimits, keine sichere Löschung von SQLite-/WAL-Backups.
- V2-Events sind ein flüchtiger Stream: getrennte/verpasste Events, nicht auflösbare Prompt-Zuordnung
  und durch Ablauf/Verdrängung verlorene Evidenz können nicht wiederhergestellt werden. Garantiert
  ist Capture aus Evidenz, die empfangen, gespeichert und durch ein Idle-/Deleted-Event als bereit
  gecheckpointet wurde, nicht die Rekonstruktion ungesehener oder zuvor gelöschter Transkripte. Nach
  diesem Checkpoint ist die Sitzung gegen späte Rebinds versiegelt, bis zur nächsten verfassten
  User-Eingabe (V2 `session.inbox.delivered`), sodass gepufferte Parts
  bereite Evidenz nicht wieder auf nicht bereit zurücksetzen können. Ein Disconnect vor dem terminalen
  Checkpoint lässt die partielle Evidenz bis zu einem späteren Checkpoint zurückgestellt; ein Neustart
  nimmt nicht an, dass unfertige Arbeit abgeschlossen ist. Capture friert die zugestellte Eingabe bei
  `session.step.started` ein, statt den zuletzt eingereihten Prompt zu raten.
- Meldet der Live-Host `Session.NotFoundError` (oder hat Löschung/Startup-Replay keine bereite
  Evidenz), loggt Capture `skipped` / `session_not_found`, gibt seinen Claim ohne Backoff und ohne
  Verbrauch von Retries frei und überspringt weitere hostabhängige Lookups in diesem Batch. Spätere
  Prompts mit bereiter gespeicherter Evidenz laufen weiterhin. Ein späteres unabhängiges Idle kann
  es erneut versuchen. Bereits erschöpfte Prompts werden nicht wiederbelebt. Andere Fehler behalten
  ihr bestehendes Retry-Verhalten.
- Auto-Capture-Ergänzungen nutzen eine stabile ID pro Projekt/Prompt, sodass sequenzielles
  Crash-/Restart-Replay das vorherige Memory wiederverwendet, einschließlich soft-gelöschter
  Einträge, statt es einzufügen oder wiederzubeleben. Dies beansprucht keine verteilte
  Exactly-Once-Semantik für optionale semantische Update-/Supersede-Operationen oder jede
  Multi-Prozess-Crash-Verschränkung.
- Meldet Auto-Capture, dass ein Provider nicht verbunden ist, den Provider-Namen mit `opencode providers list` bestätigen und diesen Provider zuerst in opencode konfigurieren.
- Gibt ein Proxy oder Custom-Provider Klartext statt strukturierter/Tool-Ausgabe zurück, ein anderes Modell/einen anderen Provider wählen oder einen der manuellen Provider-Modi oben nutzen.
- `openai-chat`: Für Modelle, die `temperature` ablehnen, bei manueller API-Konfiguration `"memoryTemperature": false` hinzufügen.
- Für Modelle, die erzwungene Tool-Calls ablehnen (`tool_choice: "required"`, z. B. manche Thinking-Modi), bei `openai-chat` `"forceToolChoice": false` hinzufügen.
- Bei `opencodeProvider` / `opencodeModel` (z. B. DeepSeek V4 Thinking) sendet OpenCode weiterhin erzwungenes `tool_choice` für strukturierte Ausgabe. opencode-mem deaktiviert Thinking auf dem internen Agenten `opencode-mem-structured` (und wendet das in `chat.params` nach Variant-Merge erneut an), damit Auto-Capture und Profil-Lernen abschließen können. Dein interaktiver Chat-Agent bleibt unverändert. Scheitert Capture weiterhin mit einem Thinking-/`tool_choice`-Fehler, für `opencodeModel` ein Non-Thinking-Modell wählen oder einen vollständigen manuellen Fallback konfigurieren (`memoryModel` + `memoryApiUrl`).
- **`opencode-claude-auth` / Claude Code:** Auto-Capture nutzt OpenCode mit deinem authentifizierten `anthropic`-Provider. Erzwungenes `format: json_schema` loopt oft mit Claude-Auth, daher nutzt opencode-mem einen Auth-erhaltenden **Text-JSON**-Pfad für `opencodeProvider: "anthropic"` (keine erzwungenen `StructuredOutput`-Tools; Antwort wird mit Zod geparst). Ein Step-Watchdog bricht runaway interne Sitzungen nach 2 Schritten weiterhin ab. Scheitert Capture weiterhin, einen vollständigen manuellen Anthropic-API-Key-Fallback konfigurieren (`memoryProvider: "anthropic"` + `memoryModel` + `memoryApiUrl` + `memoryApiKey`) — Claude Pro/Max OAuth lässt sich außerhalb von OpenCode nicht wiederverwenden.
- **Nicht unterstützte Plattformen:** Intel Mac (`darwin/x64`) wird nicht unterstützt — `@tursodatabase/database` und feste `onnxruntime-node`-Releases (gepinnt `1.31.1`) liefern kein natives x64-Binding. Apple Silicon, Linux oder Windows nutzen, oder einen Remote-Embedding-Endpoint über `embeddingApiUrl` + `embeddingApiKey`. MLX wird nicht unterstützt.
