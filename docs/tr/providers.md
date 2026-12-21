## Otomatik yakalama AI sağlayıcısı

Otomatik yakalama, teknik çalışmayı özetlemek ve bellek olarak kaydetmek için arka planda bir AI isteği çalıştırır. Aşağıdaki sağlayıcı yapılandırmalarından birine ihtiyaç duyar.

**Önerilen:** opencode’da zaten kimlik doğrulanmış ve yapılandırılmış çıktıyı destekleyen bir sağlayıcı kullanın:

```jsonc
"opencodeProvider": "anthropic",
"opencodeModel": "claude-haiku-4-5-20251001",
```

Eklenti, sağlayıcı uç noktalarını doğrudan çağırmak yerine yapılandırılmış çıktı isteklerini opencode’un oturum API’sine gönderir; böylece kimlik doğrulama, belirteç yenileme ve sağlayıcı yönlendirme opencode’a aittir. Sağlayıcı adı `opencode providers list` içindeki bir girdiyle eşleşmelidir ve seçilen model opencode üzerinden yapılandırılmış JSON çıktısını desteklemelidir.

İsteğe bağlı olarak `"opencodeVariant": "xhigh"` ile bir model muhakeme varyantını sabitleyin (örn. grok-4.7 için). Eklentinin dahili LLM çağrılarına uygulanır (otomatik yakalama özetleri, profil öğrenme, profil temizleme); `opencodeModel` `"inherit"` olsa bile, böylece arka plan çalışması etkileşimli oturumdan farklı bir muhakeme düzeyi kullanabilir.

Yavaş muhakeme modelleri (veya çok büyük profil prompt’ları) varsayılan 90 sn yapılandırılmış çıktı bütçesini aşabilir. Dahili yapılandırılmış çıktı çağrıları (otomatik yakalama özetleri, profil öğrenme) için uzatmak üzere `"opencodeTimeoutMs"` (milisaniye) ayarlayın — örn. 3 dakika için `"opencodeTimeoutMs": 180000`. Değerler 10000..600000’e sıkıştırılır; varsayılan 90000 kalır. Sayısal dizgeler zorlanır.

Profil temizleme zaman aşımları ayrıdır: harici/manuel API temizleme `"userProfileCleanupTimeoutMs"` ile varsayılan 60 sn’dir (aynı 10000..600000 sıkıştırma; örn. `"userProfileCleanupTimeoutMs": 180000`). OpenCode oturum temizliği sabit 300 sn bütçesini korur. Node HTTP boşta kalma zaman aşımı `max(userProfileCleanupTimeoutMs, 300000) + 30000` olarak türetilir ve Web UI `/ai-cleanup` fetch’i 630 sn’ye kadar izin verir; böylece hiçbir katman yükseltilmiş harici son tarihi altından kesmez.

Desteklenen sağlayıcılar: `opencode providers list` tarafından listelenen herhangi bir sağlayıcı (örn. `anthropic`, `openai`, `github-copilot`, `openrouter`, ...).

`opencode` sağlayıcı kimliği altındaki **yerleşik Free / Zen modeller** (örn. `big-pickle`) çoğu zaman eklentinin dahili yapılandırılmış çıktı oturumlarını çalıştıramaz — OpenCode bunları etkileşimli sohbet dışında reddedebilir. `opencode providers list` içinden kimliği doğrulanmış bir sağlayıcıyı tercih edin veya yakalamanın oturumda zaten kullandığınız modeli izlemesi için `"opencodeModel": "inherit"` kullanın.

`autoCaptureEnabled` `true` (varsayılan) ise ancak ne `opencodeProvider`/`opencodeModel` ne de eksiksiz bir manuel yedek yapılandırılmışsa, eklenti bir uyarı günlüğe yazar ve (`showErrorToasts` etkinse) bir başlangıç bildirimi gösterir; böylece eksik yapılandırma günlükleri incelemeden görünür olur.

`opencodeProvider` ve `opencodeModel` ayarlanmışsa, varsayılan olarak aşağıdaki manuel `memoryProvider` ayarlarına göre önceliklidirler (`"autoCaptureProviderOrder": "opencode-first"`). Her ikisi de yapılandırıldığında manuel API’yi tercih etmek için `"autoCaptureProviderOrder": "external-first"` ayarlayın (host oturum API’si meşgul/yavaş olduğunda yararlıdır); diğer kanal yedek olarak kullanılır. opencode kanalından daha erken geçiş yapmak için `"opencodeTimeoutMs"` değerini düşürün.

**Oturum modelini izle:** çağrı anında sabitlenmiş bir kimlik yerine somut bir OpenCode modeli kullanmak için `"opencodeModel": "inherit"` ayarlayın. **Otomatik yakalama** için her prompt `chat.params` kancası üzerinden kaydedilir ve yakalama isteği o prompt’un sağlayıcı/modelini yeniden kullanır. **Profil öğrenme** ve diğer yapılandırılmış çıktı yolları için (tek bir kullanıcı mesajına bağlı değildir), `inherit` önce host’un `chat.params` / V2 context kancasında bildirdiği son modeli yeniden kullanır; yoksa OpenCode’un `model.json` son listesine düşer (yapılandırılmış `opencodeProvider` tercih edilir). OpenCode v2 artık `model.json` yazmaz; orada birincil geri dönüş süreç içi oturum modelidir. Literâl model kimliği `inherit` göndermek asla geçerli değildir ve daha önce bu yollarda `ProviderModelNotFoundError: Model not found: <provider>/inherit`’e neden olmuştur. `opencodeProvider` yine de normal yapılandırma kapısı olarak gereklidir.

**Yedek:** Manuel API yapılandırması (opencodeProvider kullanılmıyorsa):

```jsonc
"memoryProvider": "openai-chat",
"memoryModel": "vendor/fast-model",
"memoryApiUrl": "https://llm.example.com/v1",
"memoryApiKey": "env://MY_GATEWAY_API_KEY",
```

**API Anahtarı Biçimleri:**

```jsonc
"memoryApiKey": "sk-..."
"memoryApiKey": "file://~/.config/opencode/api-key.txt"
"memoryApiKey": "env://OPENAI_API_KEY"
```

Manuel `memoryProvider` modları:

- `openai-chat`: Araç/fonksiyon çağrısıyla OpenAI Chat Completions uyumlu API. Seçilen üst akış modeli ve proxy araç çağrılarını koruduğunda LiteLLM gibi uyumlu proxy’lerle çalışabilir.
- `openai-responses`: Fonksiyon çağrısı çıktısıyla OpenAI Responses API.
- `anthropic`: Araç kullanımıyla Anthropic Messages API.
- `minimax`: MiniMax Anthropic Messages uyumlu uç noktası. `memoryApiUrl`’yi küresel uç noktaya (`https://api.minimax.io`) veya [Çin uç noktasına](https://platform.minimaxi.com/docs/api-reference/text-anthropic-api.md) (`https://api.minimax.cn`) ayarlayın; `/anthropic/v1/messages` yolu ve `x-api-key` başlığı otomatik uygulanır. `MiniMax-M3.1-Flash` (önerilen) veya `MiniMax-M3` kullanın; her ikisi de 1.000.000 jeton bağlamına sahiptir. Flash her zaman düşünür; isteğe bağlı olarak `memoryExtraParams`’ı `{ "output_config": { "effort": "max" } }` olarak `low`, `medium`, `high`, `xhigh` veya `max` (varsayılan) ile ayarlayın. Flash, devre dışı düşünmeyi ve effort `none` değerini reddeder ve `service_tier` desteklemez. Bu uç noktada M3 düşünmesi varsayılan olarak kapalıdır; `{ "thinking": { "type": "adaptive" } }` ile etkinleştirin. Model kimlikleri açıkça yapılandırılmaya devam eder; mevcut özel veya eski kimlikler değiştirilmeden iletilir. Bkz. [MiniMax uyumluluk referansı](https://platform.minimax.io/docs/api-reference/text-anthropic-api.md).

Önceden yerleşik olan OpenAI uyumlu sağlayıcı kimlikleri, `openai-chat` için takma ad olarak çalışmaya devam eder. Tanımlı olan varsayılan uç noktalar, modeller ve API anahtarı için kullanılan ortam değişkenleri korunur. Mevcut yapılandırmayı değiştirmeniz gerekmez.

Manuel API istekleri, otomatik yakalama ve profil istemlerini ilgili konuşma bağlamıyla birlikte yapılandırılan uç noktaya gönderir.

Sorun giderme:

- Otomatik yakalama hataları manuel `memory` araç kullanımını engellemez.
- Otomatik yakalama, gecikmeli özetleme çalışmadan önce iletilen V1/V2 olaylarından sınırlı
  son asistan metnini ve terminal araç sonuçlarını korur. Normal boşta yakalama yine de
  canlı host dökümünü tercih eder; oturum zaten yoksa (silme veya başlangıç yeniden oynatma)
  hazır bekleyen kanıt yedek olarak kullanılır. Kurtarma aynı projeyle sınırlıdır ve normal
  yakalama sağlayıcısını ve sahiplenme kuyruğunu kullanır. Tamamlanmış işi yalnızca istekten
  çıkarsamaz. Bir OpenCode oturumunu silmek bu bekleyen bellek kanıtını veya zaten
  yakalanmış bellekleri **silmez**.
- Bekleyen kanıt kalıcı hale getirilmeden önce özel etiketlerden arındırılır (tek bir
  asistan mesajındaki son metin parçalarına yayılan etiketler dahil); muhakeme, ekler, ham
  sağlayıcı meta verileri, akış deltaları ve araç argümanları hariç tutulur. Sınırlar parça
  başına 16 KiB, prompt başına 16 parça, genel olarak 256 parça (en fazla 4 MiB metin) ve
  yakalama başına 64 KiB’dir. Kesme işaretlenir; bütçe aşıldığında en eski parçalar
  çıkarılır. Kanıt 24 saat sonra sona erer ve sonraki depo erişiminde temizlenir. Yakalama
  bittiğinde/atlandığında veya prompt’u mevcut silme/saklama yollarıyla kaldırıldığında
  silinir. Bunlar mantıksal saklama sınırlarıdır, SQLite/WAL yedeklerinin güvenli silinmesi
  değildir.
- V2 olayları geçici bir akıştır: bağlantısı kopan/kaçırılan olaylar, çözülemeyen prompt
  ilişkilendirmesi ve süre dolumu/çıkarma nedeniyle kaybolan kanıt kurtarılamaz. Garanti,
  alınan, kaydedilen ve bir idle/deleted olayıyla hazır olarak kontrol noktasına alınan
  kanıttan yakalamadır; görülmemiş veya daha önce silinmiş dökümlerin yeniden oluşturulması
  değildir. Bu kontrol noktasından sonra oturum, bir sonraki yazılmış kullanıcı girdisine
  (V2 `session.inbox.delivered`) kadar geç yeniden
  bağlamalara karşı mühürlenir; böylece arabelleğe alınmış parçalar hazır kanıtı yeniden
  hazır olmayan duruma çeviremez. Terminal kontrol noktasından önceki bir bağlantı kopması,
  kısmi kanıtı sonraki bir kontrol noktasına kadar ertelenmiş bırakır; yeniden başlatma
  bitmemiş işin tamamlandığını varsaymaz. Capture, teslim edilen girdiyi
  `session.step.started` anında dondurur; en son kuyruğa alınan prompt’u tahmin etmez.
- Canlı host `Session.NotFoundError` bildirirse (veya silme/başlangıç yeniden oynatmada
  hazır kanıt yoksa), yakalama `skipped` / `session_not_found` günlüğe yazar, sahiplenmesini
  geri çekilme olmadan veya yeniden denemeleri tüketmeden bırakır ve o toplu işte host’a
  bağlı diğer aramaları atlar. Hazır kaydedilmiş kanıtı olan sonraki prompt’lar yine de
  devam eder. Sonraki bağımsız bir idle yeniden deneyebilir. Zaten tükenmiş prompt’lar
  yeniden canlandırılmaz. Diğer hatalar mevcut yeniden deneme davranışlarını korur.
- Otomatik yakalama eklemeleri proje/prompt başına kararlı bir kimlik kullanır; böylece
  ardışık çökme/yeniden başlatma yeniden oynatması, yeni kayıt eklemek veya yeniden
  canlandırmak yerine yumuşak silinmiş kayıtlar dahil önceki belleği yeniden kullanır. Bu,
  isteğe bağlı anlamsal güncelleme/yerine geçme işlemleri veya her çok süreçli çökme
  iç içe geçmesi için dağıtık tam-bir-kez semantiği iddia etmez.
- Otomatik yakalama bir sağlayıcının bağlı olmadığını bildirirse, sağlayıcı adını `opencode providers list` ile doğrulayın ve önce o sağlayıcıyı opencode’da yapılandırın.
- Bir proxy veya özel sağlayıcı yapılandırılmış/araç çıktısı yerine düz metin döndürürse, başka bir model/sağlayıcı seçin veya yukarıdaki manuel sağlayıcı modlarından birini kullanın.
- `openai-chat`: `temperature` reddeden modeller için manuel API yapılandırması kullanırken `"memoryTemperature": false` ekleyin.
- Zorlanmış araç çağrılarını (`tool_choice: "required"`, örn. bazı düşünme modları) reddeden modeller için `openai-chat` kullanırken `"forceToolChoice": false` ekleyin.
- `opencodeProvider` / `opencodeModel` için (örn. DeepSeek V4 thinking), OpenCode yapılandırılmış çıktı için hâlâ zorlanmış `tool_choice` gönderir. opencode-mem dahili `opencode-mem-structured` ajanında düşünmeyi devre dışı bırakır (ve varyant birleştirmesinden sonra bunu `chat.params` içinde yeniden uygular); böylece otomatik yakalama ve profil öğrenme tamamlanabilir. Etkileşimli sohbet ajanınız değişmez. Yakalama hâlâ bir thinking/`tool_choice` hatasıyla başarısız olursa, `opencodeModel` için düşünmeyen bir model seçin veya eksiksiz bir manuel yedek yapılandırın (`memoryModel` + `memoryApiUrl`).
- **`opencode-claude-auth` / Claude Code:** otomatik yakalama, kimlik doğrulanmış `anthropic` sağlayıcınızla OpenCode kullanır. Zorlanmış `format: json_schema` Claude-auth ile sık sık döngüye girer; bu nedenle opencode-mem `opencodeProvider: "anthropic"` için kimlik doğrulamayı koruyan bir **metin-JSON** yolu kullanır (zorlanmış `StructuredOutput` araçları yok; yanıt Zod ile ayrıştırılır). Bir adım watchdog’u hâlâ 2 adımdan sonra kaçak dahili oturumları iptal eder. Yakalama hâlâ başarısız olursa, eksiksiz bir manuel Anthropic API anahtarı yedeği yapılandırın (`memoryProvider: "anthropic"` + `memoryModel` + `memoryApiUrl` + `memoryApiKey`) — Claude Pro/Max OAuth OpenCode dışında yeniden kullanılamaz.
- **Desteklenmeyen platformlar:** Intel Mac (`darwin/x64`) desteklenmez — `@tursodatabase/database` ve sabit `onnxruntime-node` sürümleri (sabitlenmiş `1.31.1`) x64 yerel bağlayıcı yayınlamaz. Apple Silicon, Linux veya Windows kullanın; ya da `embeddingApiUrl` + `embeddingApiKey` ile uzak bir embedding uç noktası. MLX desteklenmez.
