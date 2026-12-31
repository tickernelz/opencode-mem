# OpenCode Memory

[![npm version](https://img.shields.io/npm/v/opencode-mem.svg)](https://www.npmjs.com/package/opencode-mem)
[![npm downloads](https://img.shields.io/npm/dm/opencode-mem.svg)](https://www.npmjs.com/package/opencode-mem)
[![license](https://img.shields.io/npm/l/opencode-mem.svg)](https://www.npmjs.com/package/opencode-mem)
[![GitHub stars](https://img.shields.io/github/stars/tickernelz/opencode-mem.svg)](https://github.com/tickernelz/opencode-mem)
[![Website](https://img.shields.io/badge/website-opencode--mem.zhafron.my.id-blue)](https://opencode-mem.zhafron.my.id)
[![Docs](https://img.shields.io/badge/docs-opencode--mem.zhafron.my.id%2Fdocs-blue)](https://opencode-mem.zhafron.my.id/docs/)

![OpenCode Memory Banner](../pics/banner.png)

Diller: [🇬🇧](../../README.md) | [🇩🇪](./README.de.md) | [🇨🇳](./README.zh.md) | [🇸🇦](./README.ar.md) | **🇹🇷** | [🇳🇱](./README.nl.md) | [🇫🇷](./README.fr.md)

Yerel vektör veritabanı teknolojisi kullanarak oturumlar arasında uzun vadeli bağlam saklamayı sağlayan, yapay zeka kodlama ajanları için kalıcı bir bellek sistemi.

## Temel Özellikler

- **Yerel veritabanı:** `storagePath` altında saklanan, yerel vektör aramalı gömülü Turso. Ayrı bir vektör veritabanı gerekmez.
- **Akıllı prompt tabanlı bellek çıkarımı (auto-capture):** bir oturum boşta kaldığında, arka planda çalışan bir AI isteği teknik çalışmayı kalıcı proje belleklerine dönüştürür.
- **Otomatik hatırlama:** ilgili bellekler ve kullanıcı profili modelin bağlamına (`chatMessage`) eklenir.
- **Otomatik kullanıcı profili öğrenme:** tercihlerinizin, kalıplarınızın ve iş akışlarınızın projeler arası bir özeti.
- **Bellek hijyeni:** akıllı tekilleştirme, isteğe bağlı update-on-capture ve kurtarılabilir çöp kutusuyla isteğe bağlı dreaming birleştirmesi.
- **Çoklu sağlayıcı AI desteği:** OpenCode'da yapılandırılmış herhangi bir sağlayıcı (`opencodeProvider` / `opencodeModel`) veya manuel bir API: OpenAI Chat Completions, OpenAI Responses, Anthropic, MiniMax.
- **Embedding'ler:** CPU üzerinde çalışan 12+ yerel embedding modeli (GPU gerekmez) veya OpenAI uyumlu herhangi bir embedding API'si.
- **Tam özellikli web arayüzü:** birleşik memory–prompt timeline, kullanıcı profili, beceri kütüphanesi, Markdown vault ve sağlık istatistikleri; isteğe bağlı HTTP Basic Auth ile.
- **Gizlilik:** `<private>` etiketleri, yakalama öncesinde kimlik bilgisi maskeleme ve isteğe bağlı bekleyen veri şifrelemesi.
- **Taşınabilirlik:** isteğe bağlı Markdown vault arka ucu ve taşınan veya kopyalanan projeler için `memory` aracının `export` / `import` / `migrate` komutları.

## Ön Koşullar

Bu eklenti, gömülü Turso (`@tursodatabase/database`) ile `F32_BLOB` vektörleri ve `vector_distance_cos` üzerinden kesin kosinüs araması kullanır. Ayrı bir vektör veritabanı veya özel SQLite derlemesi gerekmez.

**Önerilen çalışma zamanı:**

- Bun
- Standart OpenCode eklenti ortamı
- Varsayılan yerel embedding modelini kullanıyorsanız ilk kullanımda internet erişimi gerekir; çünkü model `@huggingface/transformers` tarafından indirilir.
- Kaynak/geliştirme kurulumlarında derlemeden veya testten önce `bun install` çalıştırın. Yayınlanan eklenti paketi çalışma zamanı bağımlılıklarını OpenCode üzerinden otomatik kurar.

**CI’da test edilen platformlar:** Linux, Windows ve Apple Silicon üzerinde macOS 15 / macOS 26 (`darwin/arm64`). **Intel Mac (`darwin/x64`) desteklenmez** — `@tursodatabase/database` ve sabit `onnxruntime-node` sürümleri x64 yerel bağlayıcı yayınlamaz. Daha eski macOS sürümleri bu matris tarafından dışlanmaz; yalnızca mevcut GitHub barındırmalı runner kümesinin dışındadırlar.

**Notlar:**

- Vektör embedding’leri doğrudan Turso’da saklanır ve aranır; eklemeler kesin kosinüs sıralaması için `F32_BLOB` vektörleri depolar.
- Vektör araması `vector_distance_cos` ile kesin kosinüs mesafesi kullanır (DiskANN / yaklaşık dizin yok); bir sorgu dizgesi verildiğinde isteğe bağlı anahtar kelime hibrit sıralaması vardır (`@tursodatabase/database` FTS5 içermez).
- Oturum aramaları indeksli bir `session_id` sütunu kullanır (şema v2’de `metadata.sessionID` üzerinden geri doldurulur).
- Otomatik yakalama ve kullanıcı profili öğrenme, yapılandırılmış/araç-çağrısı çıktısı döndürebilen bir AI sağlayıcısı gerektirir. Bellek arama/ekleme/listeleme, otomatik yakalama sağlayıcı yapılandırması olmadan da çalışır.

### Donanım / kaynak beklentileri

opencode-mem bir GPU **gerektirmez**. Yerel embedding’ler `@huggingface/transformers` ve ONNX üzerinden CPU’da çalışır (MLX backend yoktur). Ekstra VRAM gerekmez.

| İş yükü                                                           | Tipik ek kaynaklar                                                                                                                                                                                                                                                                 |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Yerel embedding’ler** (varsayılan `Xenova/nomic-embed-text-v1`) | Model yükleniyken yaklaşık **0,5–2 GB RAM**, seçtiğiniz Hugging Face kimliğine bağlı. İlk kullanım modeli indirir; disk önbelleği `{storagePath}/.cache` altında yaşar (varsayılan `~/.opencode-mem/data/.cache`) ve model başına genelde **yüzlerce MB ile ~1–2 GB** arasındadır. |
| **Uzak embedding’ler** (`embeddingApiUrl` + `embeddingApiKey`)    | İhmal edilebilir yerel ML RAM — yalnızca eklenti + Turso ek yükü.                                                                                                                                                                                                                  |
| **Veritabanı / eklenti**                                          | `storagePath` altında diskte Turso. Boyut GPU belleğiyle değil, sakladığınız bellek sayısıyla büyür.                                                                                                                                                                        |

Yukarıdaki platform sınırlamaları geçerlidir (Intel Mac `darwin/x64` yok; Apple Silicon, Linux, Windows veya uzak bir embedding uç noktası kullanın). Bkz. [Embedding seçimi / yapılandırması](#embedding-seçimi--yapılandırması).

### Eski SQLite shard’larından yükseltme

Eski libSQL/DiskANN dizinleri artık otomatik dönüştürülmez. Tüm OpenCode oturumlarını kapatın, `storagePath` dizinini yedekleyin ve aynı yolda bir kez `opencode-mem@3.1.1` çalıştırın. Yükseltmeden önce anıların erişilebilir olduğunu doğrulayın. Yeni veya taşınmış Turso veritabanları için bu adım gerekmez.

Tam 2.x→3.0 kontrol listesi: [docs/MIGRATION-3.0.md](https://github.com/tickernelz/opencode-mem/blob/40ba2ff/docs/MIGRATION-3.0.md).

macOS ve Linux’ta birden fazla OpenCode oturumu, Turso’nun deneysel `multiprocess_wal` özelliğiyle aynı `storagePath`’i paylaşabilir (her süreç aynı modu kullanmalıdır — yükseltmeden sonra tüm oturumları yeniden başlatın). Windows’ta motor bu bayrağı reddeder; bu nedenle aynı anda yalnızca bir OpenCode oturumu bellek veritabanlarının sahibi olabilir.

`tursoMultiprocessWal: false` bunun yerine tek-sahip modunda açar: diğer süreçler depoyu paylaşmak yerine `database is locked` ile başarısız olur. Eklenti dışı araçlar aynı dosyalara dokunuyorsa bu daha güvenlidir; çünkü _yazan_ yabancı bir SQLite süreci Turso’nun WAL dizinini bayatlatır ve bir sonraki yazma sessizce kaybolur. `tursoAutoHeal` (varsayılan `true`), bir açılış bayat WAL dizininden dolayı başarısız olduğunda ana veritabanının bir kopyasını doğruladıktan sonra deponun `-shm`/`-tshm` indeks yan dosyalarını `storagePath/recovery/<db>-<timestamp>/` altına taşır ve bir kez yeniden dener. Boş olmayan bir `-wal` asla taşınmaz; böylece commit edilmiş ama henüz checkpoint edilmemiş işlemler korunur; yalnızca eksik veya 0 baytlık `-wal` kaldırılır. Eşzamanlı oturumlar iyileştirmeyi `storagePath/recovery/<db>.lock` üzerinden serileştirir.

Bir shard uyumsuz hale gelirse (örneğin `embeddingDimensions` değiştikten sonra), yazmalar engellenir ve orijinal veritabanına dokunulmaz. Yerine geçmeden önce bir yedek oluşturup doğrulamak için Web arayüzünün yeniden-embedding migrasyonunu kullanın. Önceki shard `<shard>.db.pre-reembed-<pid>-<timestamp>.bak` olarak kullanılabilir kalır. Manuel boyut migrasyonları `.turso-operation.lock` kullanır; diğer eklenti süreçleri migrasyon bitene kadar yeni bellek yazılarını reddeder.

## Şema migrasyonları

Yerel Turso shard’ları ve yardımcı veritabanları (`metadata.db`, `user-prompts.db`, `user-profiles.db`, `ai-sessions.db`), `src/storage/turso/schema-migrations.ts` içindeki sıralı `PRAGMA user_version` migrasyonlarıyla yükseltilir. Migrasyonlar idempotent’tir: eklentiyi başlatmak yalnızca bekleyen sürümleri uygular.

## Başlarken

OpenCode v2 için paketi yerel `plugins` listesine ekleyin:

```jsonc
{
  "plugins": ["opencode-mem@3"],
}
```

OpenCode ayrıca paketin `./tui` eşlikçisini otomatik yükler; böylece
otomatik yakalama / profil / hata toast’ları TUI’de görünür (sunucu eklentileri
`ui.toast`’ı doğrudan çağıramaz). `plugins` içinde ikinci bir girdiye
ihtiyacınız yoktur. Uzak bir OpenCode sunucusuna karşı yalnızca CLI TUI
çalıştırıyorsanız, eşlikçinin toast RPC olaylarına abone olabilmesi için
o CLI’nin eklenti listesine (örneğin `cli.json`) `opencode-mem/tui` kaydedin.

OpenCode’un 3.x satırında kalması için `opencode-mem@3` kullanın; `@latest`
yerine bunu tercih edin. OpenCode kendisi `name@latest` (ve semver aralıkları)
eklentilerini başlangıçta ve yaklaşık her 24 saatte kurar ve hot-reload eder —
majörler dahil (`2.x` → `3.0`). Bu host yolu `opencode-mem.jsonc` içindeki
`autoUpdate`’i **okumaz**. 2.x’te kalmak için `opencode-mem@2` veya
`opencode-mem@latest-2`. Tam sürüm (örn. `opencode-mem@3.0.4`) OpenCode
tarafından otomatik çekilmez.

`autoUpdate: true` (varsayılan) ayarıyla eklenti, desteklenen OpenCode
sarmalayıcılarında (`@latest` veya sürüm aralığı) yalnızca npm’i kontrol eder ve
daha yeni bir sürüm varsa sizi bilgilendirir. `opencode-mem@3.0.4` gibi sabitlenmiş
tam sürümleri atlar. Eklenti hiçbir zaman önbelleği temizlemez veya güncelleme
yüklemez. Güncellemeleri OpenCode yönetir. DiskANN için önce `opencode-mem@3.1.1` kullanın —
[docs/MIGRATION-3.0.md](https://github.com/tickernelz/opencode-mem/blob/40ba2ff/docs/MIGRATION-3.0.md).

### OpenCode v2’de otomatik bellek bağlamı

v2 eklentisi, modelin sistem bağlamı üzerinden otomatik bellek bağlamı sağlar.
Bu bloklar yazılan kullanıcı prompt’una eklenmez veya sohbet dökümünde saklanmaz.
Otomatik bellek bağlamı, her yazılan kullanıcı turunda yenilenerek hatırlamayı
geçerli prompt ile hizalı tutar (`recall: "relevant"` / `"both"`, issue #460).

Bir ana bilgisayar veya eklenti yeniden başlatmasından sonra, devam ettirilen bir
oturum, yeni bir kullanıcı prompt’u gelmese bile bir sonraki model isteğinde
bağlamını mevcut bellek deposundan yeniden oluşturur.
Yeniden oluşturulan bağlam, bellekler ve profil geliştikçe orijinalinden
farklı olabilir. Geri yükleme sentetik bir kullanıcı prompt’u yakalamaz veya
bellek metninin ikinci bir kopyasını OpenCode eklenti depolamasında saklamaz.
Sıkıştırma, önbelleğe alınmış otomatik bağlamı geçersiz kılar; mevcut
sıkıştırma-bellek geri yüklemesi de çalışmaya devam eder.

### Yerel bir checkout kullanma

Eklentiyi npm sürümü yerine yerel bir kaynak checkout’undan çalıştırmak için checkout’ta `bun install && bun run build` çalıştırın, ardından `plugins` listesini checkout dizinine yönlendirin:

```jsonc
{
  "plugins": ["/absolute/path/to/opencode-mem"],
}
```

`dist/` veya tek bir dosyaya değil, paket köküne işaret edin. OpenCode bir dizin eklentisini `<directory>/index`’e geri düşerek çözer (OpenCode mevcut sürümlerde bir yol belirtimi için `package.json` `exports`/`main` okumaz); bu nedenle bu depo, `dist/plugin.js`’deki derlenmiş v2 giriş noktasını yeniden dışa aktaran ince bir kök `index.js` ve TUI eşlikçisi için `dist/tui.js`’yi yeniden dışa aktaran bir kök `tui.js` sağlar. Bir dosya yolu reddedilir (`configured plugin path must be a directory`); kök `index.js` olmayan bir dizin sessizce atlanır.

### İsteğe bağlı durağan veritabanı şifrelemesi

Yerel Turso shard’ları için AES-256-GCM şifrelemesini `~/.config/opencode/opencode-mem.jsonc` içinde etkinleştirin:

```jsonc
{
  "databaseEncryptionEnabled": true,
}
```

İlk başlangıçta eklenti `~/.config/opencode/opencode-mem-db.key` oluşturur (32 bayt hex anahtar, `chmod 600`) ve mevcut düz metin shard’larını taşır. Anahtarı kendiniz yönetiyorsanız `"databaseEncryptionKey": "env://OPENCODE_MEM_DB_KEY"` veya `"file://~/path/to.key"` ile geçersiz kılın. Anahtarı kaybetmek, şifreli veritabanlarının açılamayacağı anlamına gelir. `databaseEncryptionCipher` şifreleme algoritmasını seçer: `aes256gcm` (varsayılan), `aes128gcm`, `aegis256`, `aegis256x2`, `aegis128l`, `aegis128x2` veya `aegis128x4`.

**Windows:** `%USERPROFILE%\.config\opencode\opencode.json` kullanın (örneğin `C:\Users\<you>\.config\opencode\opencode.json`). Bu eklenti OpenCode eklenti girişi için `%APPDATA%` veya `%LOCALAPPDATA%` **okumaz** — dosyayı kullanıcı profilinizdeki `.config\opencode` altına koyun, ardından OpenCode’u yeniden başlatın. Eklenti görünmezse yolu doğrulayın ve yeniden başlatın.

Eklenti bir sonraki başlangıçta otomatik olarak indirilir.

## Günlük kullanım

Eklentinin çalışması için OpenCode’dan bir şeyleri “hatırlamasını” istemeniz **gerekmez**. Varsayılanlarla bellek, siz çalıştıkça birikir.

### Tipik günlük akış

1. Eklentiyi etkinleştirin (bkz. [Başlarken](#başlarken)) ve OpenCode’u yeniden başlatın.
2. Otomatik yakalama için bir AI sağlayıcısı yapılandırın — önerilen: `opencodeProvider` + `opencodeModel` (veya `"opencodeModel": "inherit"`). Ayrıntılar [Otomatik yakalama AI sağlayıcısı](#otomatik-yakalama-ai-sağlayıcısı) altında.
3. OpenCode’da normal şekilde çalışın. Bir oturum boşta kaldığında otomatik yakalama hatırlanmaya değer teknik bağlamı çıkarır ve saklar.
4. Sonraki oturumlarda ilgili bellekler bağlama enjekte edilir (bkz. `chatMessage` / sıkıştırma ayarları). Bunlara `http://127.0.0.1:4747` adresindeki web arayüzünden göz atın veya düzenleyin.
5. Bir şeyin hemen saklanmasını veya alınmasını istediğinizde `memory` aracını kullanın (bkz. [Kullanım Örnekleri](#kullanım-örnekleri)).

### Otomatik ve manuel bellek

| Yaklaşım                                                       | Ne zaman çalışır                                  | Sizin yaptığınız                                                                                   |
| -------------------------------------------------------------- | ------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| **Otomatik yakalama** (`autoCaptureEnabled: true`, varsayılan) | Oturum boşta kaldığında konuşma turlarından sonra | Hiçbir şey — çıkarım otomatiktir                                                                   |
| **Manuel** `memory` aracı / komutlar                           | İsteğe bağlı                                      | `add`, `search`, `list`, `profile`, `forget`, `list-shards`, `migrate`, `export`, `import`, `help` |

Manuel arama/ekleme/listeleme, otomatik yakalama için yapılandırılmış bir sağlayıcı olmasa bile çalışır. Otomatik yakalama ve kullanıcı profili öğrenme, yapılandırılmış/araç-çağrısı çıktısı döndürebilen bir sağlayıcı gerektirir.

### Bellek ve AGENTS.md ve Skills

| **Bellekte** saklayın                                                  | **AGENTS.md** / statik dokümanlarda saklayın                    | **Skills** olarak saklayın (web arayüzü / `skills.db`)     |
| ---------------------------------------------------------------------- | --------------------------------------------------------------- | ---------------------------------------------------------- |
| Projeye özgü kararlar, hata kalıpları, “X’i denedik ve başarısız oldu” | Nadiren değişen kararlı kurallar ve iş akışları                 | Ajanın gerektiğinde yüklediği yeniden kullanılabilir prosedürler |
| Oturumlar boyunca keşfedilen kullanıcı tercihleri                      | Her zaman geçerli kodlama kuralları ve süreç                    | Aynı depolama üzerinden düzenlenebilir ekip skill paketleri |
| Sohbetler arasında sizi takip etmesi gereken gerçekler                 | Erişimden bağımsız olarak her ajanın görmesi gereken talimatlar | OpenCode yerel `skill` aracı (V2 eklenti köprüsü)          |

Parmak kuralı: kalıcı always-on proje talimatları → `AGENTS.md`; büyüyen çalışma bağlamı → bellek; yeniden kullanılabilir on-demand prosedürler → **Skills**.

#### Shared Skills (V2)

- Web gezgininde skill oluşturun/düzenleyin (**Skills** sekmesi `/skill-library`).
- Eklenti depolama yolundaki `skills.db` içinde saklanır (bellek vektörleri olarak değil).
- OpenCode **V2**’de eklenti, etkin skill’leri `ctx.skill.transform` ile kaydeder; ajan bunları yerel `skill` aracıyla yükleyebilir.
- Diğer OpenCode örnekleri için isteğe bağlı HTTP kataloğu: `"skills": ["http://127.0.0.1:4747/skills/"]` (`/skills/index.json` ve `/skills/<id>/<id>.md` sunar — UI yolundan ayrı).
- REST: `GET/POST /api/v2/skills`, `GET/PUT/DELETE /api/v2/skills/:id`.

### Sağlık istatistikleri

Web arayüzünün **Stats** sekmesi (`/stats`) bellek sistemi sağlığını bir bakışta gösterir: kapsam başına toplamlar, bayat/eksik shard uyarıları ve aynı-etiket çoğaltma vekiliyle shard başına bellek sayıları, etkin kullanıcı profili sürümü ve `~/.opencode-mem/` içindeki yapılandırılmış eklenti günlüklerinden ayrıştırılan 14 günlük etkinlik serisi (yakalamalar, atlanan yakalamalar, profil/sıkıştırma enjeksiyonları ve mesaja göre gruplanmış hatalar). Salt okunur — `GET /api/v2/stats` — ve bir veritabanı kullanılamazsa bölüm bölüm bozulur; böylece olay sırasında raporlamaya devam eder.

### Akıllı prompt tabanlı bellek çıkarımı

Özellik listesindeki bu ifade **otomatik yakalama**dır: bir konuşmadan sonra arka plan bir AI isteği teknik çalışmayı özetler ve bellek olarak kaydeder. Sizden özel bir prompt gerekmez. Ayarlandığında `opencodeProvider` / `opencodeModel` kullanır; aksi halde manuel `memoryProvider` yedeğine düşer.

**Özetin zamanlaması.** Otomatik yakalama, oturumun yürütme-bitişi olayını geciktirir (debounce): özet, son turun üzerinden `autoCaptureIdleDelayMs` geçtikten sonra çalışır (varsayılan `10000`, `0..3600000` arasında sınırlı). Bunu yükseltin — örneğin `1200000` (20 dakika) — özet modeli etkileşimli kullandığınız modelle aynıysa ve arka plan yakalamaları sürekli onun kuyruğuna giriyorsa. `autoCaptureIdleResetOnPrompt: true` (açıkça etkinleştirilir) ile, o oturuma yeni bir prompt gönderdiğinizde bekleyen özet çalışmak yerine düşürülür: siz çalışırken özet acil değildir ve bir sonraki boşta dönem gecikmeyi yeniden kurar. Hiçbir şey atlanmaz — prompt'lar bekler durumda kalır ve bir sonraki yakalama (ya da yeniden başlatma sonrası başlangıç kurtarma taraması) onları kapsar. Bir oturumu silmek yine de anında yakalar; eklenti kapatılırken bekleyen zamanlayıcılar temizlenir.

### Kullanıcı profili

**Kullanıcı Profili**, nasıl çalışmayı sevdiğinizin (tercihler, alışkanlıklar) ayrı, projeler arası bir özetidir. Bir aralıkta güncellenir (`userProfileAnalysisInterval`, varsayılan her 10 analiz edilen prompt), web arayüzünün profil görünümünde gösterilir ve `memory({ mode: "profile" })` ile okunabilir. Normal kullanım için elle doldurmazsınız — bir sağlayıcı hazır olduğunda profil öğrenme doldurur. Çıktı dili `autoCaptureLanguage`’ı izler (varsayılan `"auto"`, prompt’larınızın dilini yansıtır); otomatik yakalanan bellekler için aynı ayar kullanılır.

**“No profile found. Keep chatting to build your profile.”** beklenen boş durumdur, bir çökme değildir. Profil öğrenme şunları gerektirir:

1. Erişilebilir bir sağlayıcıyla çalışan otomatik yakalama (`opencodeProvider` + `opencodeModel`, veya `memoryModel` + `memoryApiUrl` ile eksiksiz bir manuel yedek).
2. Son analizden bu yana yeterli oturum prompt’u — en az `userProfileAnalysisInterval` (varsayılan **10**).
3. O sağlayıcının yapılandırılmış/araç-çağrısı çıktısını desteklemesi (otomatik yakalama ile aynı gereksinim).

Bir süre sohbet ettikten sonra hâlâ bu mesajı görüyorsanız, otomatik yakalamanın günlüklerde gerçekten ateşlendiğini ve yapılandırılmış sağlayıcının başarılı olduğunu kontrol edin (sağlayıcı hata verdiğinde başarısız profil analizi artık genel bir boş durumun ardında gizlenmez).

### Web arayüzü

memory–prompt timeline'a göz atmak, yakalamaları incelemek ve kullanıcı profilini yönetmek için `http://127.0.0.1:4747` adresini açın. Arayüzde beş görünüm bulunur: **Project memories** (`/project-memories`), **User profile** (`/user-profile`), **Skill library** (`/skill-library`), **Markdown vault** (`/markdown-vault`) ve **Stats** (`/stats`). Portu `webServerPort` ile değiştirin veya web arayüzü olmadan çalıştırmak için `webServerEnabled: false` ayarlayın. Sunucuyu loopback dışına bağlarsanız bkz. [Web arayüzü HTTP Basic Auth](#web-arayüzü-http-basic-auth).

## Kullanım Örnekleri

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

Görsel bellek gezinme ve yönetimi için web arayüzüne `http://127.0.0.1:4747` adresinden erişin.

**Ağ bağlama güvenliği:** UI’yi bilerek dışarı açmadığınız sürece `webServerHost`’u `127.0.0.1`’de tutun. `0.0.0.0`’a (veya herhangi bir loopback dışı ana bilgisayara) bağlamak `webServerApiToken` gerektirir; tüm `/api/*` istekleri ardından `Authorization: Bearer <token>` veya `X-Opencode-Mem-Token` göndermelidir. Tarayıcının saklayıp göndermesi için UI’yi `?apiToken=<token>` ile açın.

Boyut migrasyonları önce her yeni embedding’i üretir, bunları geçici indeksli bir shard’a içe aktarır, satır sayısını doğrular ve ancak o zaman orijinal dosyayı değiştirir. Başarısız migrasyonlar kaynak shard’a dokunmaz.

## Yapılandırma Temelleri

`~/.config/opencode/opencode-mem.jsonc` konumunda yapılandırın:

**Windows:** `%USERPROFILE%\.config\opencode\opencode-mem.jsonc` (yukarıdakiyle aynı `.config\opencode` dizini — AppData değil). Varsayılan depolama `%USERPROFILE%\.opencode-mem\data` olarak çözülür (`~` biçimi Windows’ta da kullanıcı ev dizinine genişler).

Eklenti ilk açılışta kısa bir yapılandırma dosyası oluşturur. Gelişmiş seçenekler için bkz. [`opencode-mem.example.jsonc`](../../opencode-mem.example.jsonc).

Sık ayarlanan üst düzey seçenekler:

| Seçenek                                                               | Varsayılan                      | Ne yapar                                                                                                                                        |
| --------------------------------------------------------------------- | ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `storagePath`                                                         | `"~/.opencode-mem/data"`        | Bellek veritabanlarının bulunduğu konum.                                                                                                        |
| `webServerEnabled` / `webServerPort` / `webServerHost`                | `true` / `4747` / `"127.0.0.1"` | Web UI sunucusu anahtarı, portu ve bağlanma adresi.                                                                                             |
| `autoCaptureEnabled`                                                  | `true`                          | Boştaki oturumları belleklere özetler (bir sağlayıcı gerektirir, bkz. [Auto-Capture AI Sağlayıcısı](#otomatik-yakalama-ai-sağlayıcısı)).                |
| `autoCaptureIdleDelayMs` / `autoCaptureIdleResetOnPrompt`             | `10000` / `false`               | Bu özetin çalışmasından önceki boşta bekleme süresi ve oturuma dönmenin bekleyen bir çalışmayı düşürüp düşürmemesi.                                     |
| `similarityThreshold` / `maxMemories`                                 | `0.6` / `10`                    | Bellek araması için minimum benzerlik puanı ve maksimum sonuç sayısı.                                                                           |
| `injectProfile`                                                       | `true`                          | Kullanıcı profilini (tercihler, kalıplar, iş akışları) AI bağlamına enjekte eder.                                                               |
| `deduplicationEnabled` / `deduplicationSimilarityThreshold`           | `true` / `0.9`                  | Yinelenen bellekleri tespit eder ve kaldırır.                                                                                                   |
| `autoCleanupEnabled` / `autoCleanupRetentionDays`                     | `true` / `30`                   | Günde en fazla bir kez, saklama süresinden eski istemleri ve bu süre içinde güncellenmemiş bellekleri siler. Sabitlenmiş bellekler korunur.                                   |
| `showAutoCaptureToasts` / `showUserProfileToasts` / `showErrorToasts` | `true`                          | auto-capture, profil güncellemeleri ve hatalar için bildirimler.                                                                                |
| `autoUpdate`                                                          | `true`                          | Yalnızca desteklenen OpenCode sarmalayıcılarında npm’i kontrol eder ve yeni sürümleri bildirir. Sabitlenmiş tam sürümleri atlar. Güncellemeleri OpenCode yönetir. |

### [Markdown vault backend (`memoryBackend`)](../../docs/tr/configuration.md#markdown-vault-backend-memorybackend)

### [Sohbet mesajı yakalama ve enjekte etme (`chatMessage`)](../../docs/tr/configuration.md#sohbet-mesajı-yakalama-ve-enjekte-etme-chatmessage)

### [Update-on-capture (isteğe bağlı)](../../docs/tr/configuration.md#update-on-capture-isteğe-bağlı)

### [Dreaming (isteğe bağlı bellek birleştirme)](../../docs/tr/configuration.md#dreaming-isteğe-bağlı-bellek-birleştirme)

### [Embedding seçimi / yapılandırması](../../docs/tr/configuration.md#embedding-seçimi--yapılandırması)

### [Bellek kapsamı](../../docs/tr/configuration.md#bellek-kapsamı)

### [Web arayüzü HTTP Basic Auth](../../docs/tr/configuration.md#web-arayüzü-http-basic-auth)

### [İç içe repolar arasında tek proje belleğini paylaşma](../../docs/tr/projects.md#i̇ç-içe-repolar-arasında-tek-proje-belleğini-paylaşma)

### [Proje belleklerini taşıma veya kurtarma](../../docs/tr/projects.md#proje-belleklerini-taşıma-veya-kurtarma)

### [Otomatik yakalama AI sağlayıcısı](../../docs/tr/providers.md#otomatik-yakalama-ai-sağlayıcısı)

## Genel Alt Yol Dışa Aktarımları

Ana eklenti girişine ek olarak `opencode-mem`, diğer opencode eklentilerinin
doğrudan içe aktarabileceği bir kararlı alt yol dışa aktarır. Bu, aynı bellek
deposuna okuyan veya yazan üçüncü taraf araçlar yazarken konteyner-etiket
sözleşmelerini tersine mühendislik ihtiyacını ortadan kaldırır.

### `opencode-mem/tags`

Kanonik konteyner-etiket yardımcıları. opencode-mem’in otomatik yakalanan
bellekleri kapsamlandırmak için kullandığı aynı işlevler.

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

Bu yardımcıların ürettiği etiketler, otomatik yakalamanın yazdıklarıyla eşleşir;
böylece `POST /api/v2/memories` çağıran üçüncü taraf eklentiler, sistemin geri
kalanının zaten anladığı aynı shard’lara iner. Alt dizgesi `_project_` veya
`_user_` olmayan elle yapılmış etiketler, `/api/v2/stats` ve `/api/v2/memories`’in
sessizce filtrelediği gölge shard’lara düşer — bu yardımcıları kullanmak o
tuzaktan kaçınır.

## Geliştirme ve Katkı

Yerelde derleyin ve test edin:

```bash
bun install
bun run build
bun test
bun run check
```

`bun run check`, `format:check`, `lint` ve `typecheck` komutlarını çalıştırır; `bun run format` biçimlendirmeyi yeniden yazar.

[Belgeler](https://opencode-mem.zhafron.my.id/docs/) bu README'den ve `docs/` altındaki kılavuzlar ile `.github/i18n/` altındaki çevirilerden oluşturulur; [açılış sayfası](https://opencode-mem.zhafron.my.id) `github-site/src/` içinde bulunur. Her README başlığı `github-site/docs-map.json` içinde bir belge sayfasına eşlenmelidir, aksi takdirde site derlemesi başarısız olur. Siteyi yerelde `cd github-site && bun install && bun run build` ile derleyin.

Bu proje, AI kodlama ajanları için nihai bellek eklentisi olmak üzere aktif olarak katkı arıyor. Hataları düzeltmek, özellik eklemek, belgeleri iyileştirmek veya embedding model desteğini genişletmek olsun, katkılarınız kritiktir. Kod tabanı iyi yapılandırılmış ve iyileştirmeye hazırdır. Lütfen Issue veya Feature request şablonlarıyla issue açın ve bir PR gönderdiğinizde pull request şablonunu doldurun — katkıları hızlıca inceler ve birleştiririz.

**README çevirileri:** `README.md` (İngilizce) esas kaynaktır. İçeriğini değiştirdiğinizde `.github/i18n/` altındaki dosyaları (`README.de.md`, `README.zh.md`, `README.ar.md`, `README.tr.md`, `README.nl.md` ve `README.fr.md`) buna uyacak şekilde güncelleyin.

## Lisans ve Bağlantılar

MIT License - see LICENSE file

- **Web Sitesi**: https://opencode-mem.zhafron.my.id
- **Belgeler**: https://opencode-mem.zhafron.my.id/docs/
- **Depo**: https://github.com/tickernelz/opencode-mem
- **Issues**: https://github.com/tickernelz/opencode-mem/issues
- **npm**: https://www.npmjs.com/package/opencode-mem
- **OpenCode Platform**: https://opencode.ai

[opencode-supermemory](https://github.com/supermemoryai/opencode-supermemory) tarafından ilham alınmıştır
