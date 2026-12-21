## Auto-capture AI-provider

Auto-capture draait een achtergrond-AI-verzoek om technisch werk samen te vatten en als geheugen op te slaan. Het heeft een van de onderstaande providerconfiguraties nodig.

**Aanbevolen:** Gebruik een provider die al in opencode is geauthenticeerd en structured output ondersteunt:

```jsonc
"opencodeProvider": "anthropic",
"opencodeModel": "claude-haiku-4-5-20251001",
```

De plugin stuurt structured-output-verzoeken naar de session-API van opencode in plaats van providerendpoints rechtstreeks aan te roepen, zodat opencode auth, tokenvernieuwing en providerrouting beheert. De providernaam moet overeenkomen met een entry uit `opencode providers list`, en het geselecteerde model moet structured JSON-output via opencode ondersteunen.

Optioneel kun je een model-reasoningvariant vastzetten met `"opencodeVariant": "xhigh"` (bijv. voor grok-4.7). Die wordt toegepast op de interne LLM-calls van de plugin (auto-capture-samenvattingen, profiel-leren, profielopschoning), ook wanneer `opencodeModel` `"inherit"` is, zodat achtergrondwerk een ander reasoningniveau kan gebruiken dan de interactieve sessie.

Trage reasoningmodellen (of zeer grote profielprompts) kunnen het standaard 90 s structured-output-budget overschrijden. Stel `"opencodeTimeoutMs"` (milliseconden) in om het te verlengen voor interne structured-output-calls (auto-capture-samenvattingen, profiel-leren) — bijv. `"opencodeTimeoutMs": 180000` voor 3 minuten. Waarden worden geclampt tot 10000..600000; de standaard blijft 90000. Numerieke strings worden gecoeerd.

Profielopschonings-timeouts zijn apart: externe/handmatige API-opschoning default naar 60 s via `"userProfileCleanupTimeoutMs"` (zelfde clamp 10000..600000; bijv. `"userProfileCleanupTimeoutMs": 180000`). OpenCode-sessie-opschoning houdt een vast 300 s-budget. De Node HTTP-idle-timeout wordt afgeleid als `max(userProfileCleanupTimeoutMs, 300000) + 30000`, en de Web UI-fetch voor `/ai-cleanup` staat tot 630 s toe zodat geen laag een verhoogde externe deadline ondermijnt.

Ondersteunde providers: elke provider uit `opencode providers list` (bijv. `anthropic`, `openai`, `github-copilot`, `openrouter`, ...).

**Ingebouwde Free / Zen-modellen** onder provider-id `opencode` (bijv. `big-pickle`) kunnen de interne structured-output-sessies van de plugin vaak niet draaien — OpenCode kan ze buiten interactieve chat weigeren. Geef de voorkeur aan een geauthenticeerde provider uit `opencode providers list`, of gebruik `"opencodeModel": "inherit"` zodat capture het model volgt dat je al in de sessie gebruikt.

Als `autoCaptureEnabled` `true` is (standaard) maar noch `opencodeProvider`/`opencodeModel` noch een complete handmatige fallback is geconfigureerd, logt de plugin een waarschuwing en toont een opstarttoast (wanneer `showErrorToasts` is ingeschakeld), zodat ontbrekende config zichtbaar is zonder door logs te hoeven zoeken.

Als `opencodeProvider` en `opencodeModel` zijn ingesteld, hebben ze standaard voorrang op de handmatige `memoryProvider`-instellingen hieronder (`"autoCaptureProviderOrder": "opencode-first"`). Stel `"autoCaptureProviderOrder": "external-first"` in om de handmatige API te verkiezen wanneer beide zijn geconfigureerd (handig wanneer de session-API van de host druk/traag is); het andere kanaal wordt als fallback gebruikt. Verlaag `"opencodeTimeoutMs"` om sneller van het opencode-kanaal over te schakelen.

**Volg het sessiermodel:** stel `"opencodeModel": "inherit"` in om op call-tijd een concreet OpenCode-model te gebruiken in plaats van een vastgezette id. Voor **auto-capture** wordt elke prompt via de `chat.params`-hook vastgelegd en hergebruikt het capture-verzoek provider/model van die prompt. Voor **profiel-leren** en andere structured-output-paden (die niet aan één gebruikersbericht zijn gebonden) hergebruikt `inherit` eerst het laatste model dat de host via `chat.params` / de V2-context-hook meldde, en valt daarna terug op OpenCode’s `model.json`-recentelijst indien aanwezig (met voorkeur voor de geconfigureerde `opencodeProvider`). OpenCode v2 schrijft `model.json` niet meer; daar is het in-process-sessiemodel de primaire fallback. Het letterlijke model-id `inherit` versturen is nooit geldig en veroorzaakte eerder `ProviderModelNotFoundError: Model not found: <provider>/inherit` op die paden. `opencodeProvider` blijft vereist als normale configgate.

**Fallback:** Handmatige API-configuratie (als je geen opencodeProvider gebruikt):

```jsonc
"memoryProvider": "openai-chat",
"memoryModel": "vendor/fast-model",
"memoryApiUrl": "https://llm.example.com/v1",
"memoryApiKey": "env://MY_GATEWAY_API_KEY",
```

**API-sleutelformaten:**

```jsonc
"memoryApiKey": "sk-..."
"memoryApiKey": "file://~/.config/opencode/api-key.txt"
"memoryApiKey": "env://OPENAI_API_KEY"
```

Handmatige `memoryProvider`-modi:

- `openai-chat`: OpenAI Chat Completions-compatibele API met tool/function calling. Dit kan werken met compatibele proxies zoals LiteLLM alleen wanneer het geselecteerde upstream-model en de proxy tool calls behouden.
- `openai-responses`: OpenAI Responses API met function-call-output.
- `anthropic`: Anthropic Messages API met tool use.
- `minimax`: MiniMax Anthropic Messages-compatibel endpoint. Stel `memoryApiUrl` in op het globale endpoint (`https://api.minimax.io`) of het [China-endpoint](https://platform.minimaxi.com/docs/api-reference/text-anthropic-api.md) (`https://api.minimax.cn`); het pad `/anthropic/v1/messages` en de header `x-api-key` worden automatisch toegepast. Gebruik `MiniMax-M3.1-Flash` (aanbevolen) of `MiniMax-M3`, beide met een 1.000.000-token context. Flash denkt altijd; stel optioneel `memoryExtraParams` in op `{ "output_config": { "effort": "max" } }` met `low`, `medium`, `high`, `xhigh` of `max` (standaard). Flash weigert uitgeschakeld thinking en effort `none`, en ondersteunt geen `service_tier`. M3-thinking staat op dit endpoint standaard uit; zet het aan met `{ "thinking": { "type": "adaptive" } }`. Model-ID’s blijven expliciet geconfigureerd; bestaande custom of legacy-ID’s worden ongewijzigd doorgestuurd. Zie de [MiniMax-compatibiliteitsreferentie](https://platform.minimax.io/docs/api-reference/text-anthropic-api.md).

Voorheen ingebouwde OpenAI-compatibele provider-ID’s blijven werken als aliassen voor `openai-chat`. Ze behouden hun standaardendpoint en -model en hun omgevingsvariabelen voor API-sleutels, voor zover ingesteld. Bestaande configuraties hoeven niet te worden aangepast.

Handmatige API-aanvragen sturen prompts voor automatische vastlegging en profielen, inclusief relevante gesprekscontext, naar het geconfigureerde endpoint.

Probleemoplossing:

- Auto-capture-fouten blokkeren handmatig `memory`-toolgebruik niet.
- Auto-capture bewaart begrensde finale assistenttekst en terminale tool-uitkomsten uit
  afgeleverde V1/V2-events voordat de vertraagde samenvatting draait. Normale idle-capture
  geeft nog steeds de voorkeur aan het live host-transcript; gereed pending bewijs is de fallback
  wanneer de sessie al weg is (verwijdering of startup-replay). Herstel is beperkt tot hetzelfde
  project en gebruikt de normale capture-provider en claim-queue. Het leidt geen voltooid werk
  af uit alleen het verzoek. Het verwijderen van een OpenCode-sessie verwijdert dit pending
  geheugenbewijs of reeds vastgelegde geheugens **niet**.
- Pending bewijs wordt vóór persistentie op private tags geredigeerd (inclusief tags die
  finale tekstdelen binnen één assistentbericht overspannen); reasoning, bijlagen, ruwe
  providermetadata, streaming-delta's en tool-argumenten worden uitgesloten. Limieten zijn 16 KiB per
  part, 16 parts per prompt, 256 parts globaal (maximaal 4 MiB tekst) en 64 KiB per
  capture. Truncatie wordt gemarkeerd; de oudste parts worden verwijderd wanneer het budget wordt overschreden.
  Bewijs verloopt na 24 uur en wordt bij volgende store-toegang opgeschoond. Het wordt gewist
  wanneer capture voltooit/overslaat of de prompt wordt verwijderd via bestaande verwijder-/retentie-
  paden. Dit zijn logische retentielimieten, geen veilige verwijdering van SQLite/WAL-back-ups.
- V2-events zijn een vluchtige stream: verbroken/gemiste events, onoplosbare prompt-
  koppeling en bewijs dat door verloop/verwijdering verloren is gegaan, kunnen niet worden hersteld. De garantie
  is capture uit bewijs dat is ontvangen, opgeslagen en door een idle/deleted-event als gereed is gecheckpoint,
  geen reconstructie van ongeziene of eerder verwijderde transcripts. Na dat
  checkpoint wordt de sessie verzegeld tegen late rebinds tot de volgende door de gebruiker geschreven
  input (V2 `session.inbox.delivered`), zodat gebufferde parts
  gereed bewijs niet terug naar niet-gereed kunnen zetten. Een disconnect vóór het terminale
  checkpoint laat het gedeeltelijke bewijs uitgesteld tot een later checkpoint; een herstart
  gaat er niet van uit dat onvoltooid werk klaar is. Capture bevriest de afgeleverde input bij
  `session.step.started` in plaats van de laatst in de wachtrij geplaatste prompt te raden.
- Als de live host `Session.NotFoundError` meldt (of verwijdering/startup-replay geen
  gereed bewijs heeft), logt capture `skipped` / `session_not_found`, geeft zijn claim vrij
  zonder backoff of verbruik van retries, en slaat verdere host-afhankelijke lookups in die
  batch over. Latere prompts met gereed opgeslagen bewijs gaan nog steeds door. Een latere onafhankelijke idle
  kan opnieuw proberen. Reeds uitgeputte prompts worden niet herleefd. Andere fouten behouden hun
  bestaande retry-gedrag.
- Auto-capture-toevoegingen gebruiken een stabiele ID per project/prompt, zodat sequentiële crash/restart-
  replay het eerdere geheugen hergebruikt, inclusief soft-deleted records, in plaats van het in te voegen of
  te doen herleven. Dit claimt geen gedistribueerde exactly-once-semantiek voor optionele
  semantische update/supersede-operaties of elke multi-process crash-interleaving.
- Als auto-capture meldt dat een provider niet verbonden is, bevestig de providernaam met `opencode providers list` en configureer die provider eerst in opencode.
- Als een proxy of custom provider platte tekst teruggeeft in plaats van structured/tool-output, kies een ander model/provider of gebruik een van de handmatige providermodi hierboven.
- `openai-chat`: Voor modellen die `temperature` weigeren, voeg `"memoryTemperature": false` toe bij handmatige API-configuratie.
- Voor modellen die geforceerde tool calls weigeren (`tool_choice: "required"`, bijv. sommige thinking-modi), voeg `"forceToolChoice": false` toe bij `openai-chat`.
- Voor `opencodeProvider` / `opencodeModel` (bijv. DeepSeek V4 thinking) stuurt OpenCode nog steeds geforceerde `tool_choice` voor structured output. opencode-mem schakelt thinking uit op de interne `opencode-mem-structured`-agent (en past dat opnieuw toe in `chat.params` na variant-merge) zodat auto-capture en profiel-leren kunnen voltooien. Je interactieve chatagent blijft ongewijzigd. Als capture nog steeds faalt met een thinking/`tool_choice`-fout, kies een non-thinking model voor `opencodeModel` of configureer een complete handmatige fallback (`memoryModel` + `memoryApiUrl`).
- **`opencode-claude-auth` / Claude Code:** auto-capture gebruikt OpenCode met je geauthenticeerde `anthropic`-provider. Geforceerde `format: json_schema` loopt vaak vast met Claude-auth, dus opencode-mem gebruikt een auth-behoudend **text-JSON**-pad voor `opencodeProvider: "anthropic"` (geen geforceerde `StructuredOutput`-tools; antwoord wordt met Zod geparsed). Een step-watchdog breekt runaway interne sessies nog steeds af na 2 stappen. Als capture nog steeds faalt, configureer een complete handmatige Anthropic API-key-fallback (`memoryProvider: "anthropic"` + `memoryModel` + `memoryApiUrl` + `memoryApiKey`) — Claude Pro/Max OAuth kan niet buiten OpenCode worden hergebruikt.
- **Niet-ondersteunde platforms:** Intel Mac (`darwin/x64`) wordt niet ondersteund — `@tursodatabase/database` en vaste `onnxruntime-node`-releases (vastgezet `1.31.1`) leveren geen x64 native binding. Gebruik Apple Silicon, Linux of Windows, of een remote embedding-endpoint via `embeddingApiUrl` + `embeddingApiKey`. MLX wordt niet ondersteund.
