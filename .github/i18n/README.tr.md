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

- **Yerel veritabanı:** `storagePath` altında saklanan, yerel vektör aramalı gömülü Turso/libSQL. Ayrı bir vektör veritabanı gerekmez.
- **Akıllı prompt tabanlı bellek çıkarımı (auto-capture):** bir oturum boşta kaldığında, arka planda çalışan bir AI isteği teknik çalışmayı kalıcı proje belleklerine dönüştürür.
- **Otomatik hatırlama:** ilgili bellekler ve kullanıcı profili modelin bağlamına (`chatMessage`) eklenir.
- **Otomatik kullanıcı profili öğrenme:** tercihlerinizin, kalıplarınızın ve iş akışlarınızın projeler arası bir özeti.
- **Bellek hijyeni:** akıllı tekilleştirme, isteğe bağlı update-on-capture ve kurtarılabilir çöp kutusuyla isteğe bağlı dreaming birleştirmesi.
- **Çoklu sağlayıcı AI desteği:** OpenCode'da yapılandırılmış herhangi bir sağlayıcı (`opencodeProvider` / `opencodeModel`) veya manuel bir API: OpenAI Chat Completions, OpenAI Responses, Anthropic, MiniMax, OrcaRouter, Atlas Cloud, Cheaper Inference, API Route, Runcrate, CloudGPU.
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
| **Veritabanı / eklenti**                                          | `storagePath` altında diskte Turso/libSQL. Boyut GPU belleğiyle değil, sakladığınız bellek sayısıyla büyür.                                                                                                                                                                        |

Yukarıdaki platform sınırlamaları geçerlidir (Intel Mac `darwin/x64` yok; Apple Silicon, Linux, Windows veya uzak bir embedding uç noktası kullanın). Bkz. [Embedding seçimi / yapılandırması](#embedding-seçimi--yapılandırması).

### Eski SQLite shard’larından yükseltme

**opencode-mem 3.0 eski libSQL/DiskANN depolarını taşımaz veya algılamaz.** 3.x’e yükseltmeden önce mevcut `storagePath`’e karşı bir kez **en son 2.x** sürümünü çalıştırın; motor dönüşümü ve shard migrasyonu orada tamamlansın. Taze 3.x depoları ve zaten taşınmış Turso depoları için yükseltme adımı gerekmez; başlangıç yalnızca kesintiye uğramış yeniden-embedding değişimlerini, şifreleme migrasyonunu ve shard-yolu değişimlerini kurtarır.

Tam 2.x→3.0 kontrol listesi: [docs/MIGRATION-3.0.md](../../docs/MIGRATION-3.0.md).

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

Ayrıca `autoUpdate: true` (varsayılan) ile OpenCode `@latest` / aralık
sarmalayıcısı altındayken eklenti, daha yeni bir **same-major** npm sürümünde
önbelleği temizler ve yeniden başlatmanızı ister. Bu anahtar `@latest`’i eski
bir majörde tutmaz. `opencode-mem@3.0.4` gibi sabit sarmalayıcıları eklenti de
temizlemez. Eski depolar ilk 3.0.1+ açılışında taşınır —
[docs/MIGRATION-3.0.md](docs/MIGRATION-3.0.md).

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

Eklenti ilk başlangıçta bu yolda tam yorumlu bir şablon oluşturur. Her ayar ve yorum için bkz. [`opencode-mem.example.jsonc`](../../opencode-mem.example.jsonc).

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
| `autoUpdate`                                                          | `true`                          | Daha yeni same-major npm sürümünde OpenCode önbelleğini temizler (`@latest` majör atlamasını host’ta durdurmaz).                                      |

### Markdown vault backend (`memoryBackend`)

Varsayılan olarak bellekler yalnızca `storagePath` altındaki Turso’da yaşar. İsteğe bağlı olarak **genel bir Markdown klasörünü** doğruluk kaynağı olarak ayarlayabilirsiniz (Obsidian/Raneto uyumlu düz `.md` dosyaları — Obsidian’a özel bir entegrasyon değildir):

```jsonc
{
  "memoryBackend": "markdown",
  "markdownPath": "~/Documents/LLM-Wiki",
}
```

| Anahtar         | Varsayılan   | Ne yapar                                                                                                                                           |
| --------------- | ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `memoryBackend` | `"database"` | `"database"` içeriği Turso’da tutar. `"markdown"`, `markdownPath` altındaki tüm `.md` dosyalarını doğruluk kaynağı olarak kullanır.               |
| `markdownPath`  | —            | `memoryBackend` `"markdown"` iken zorunlu. Vault klasörüne mutlak veya `~/…` yolu. Ayrı bir bellek alt klasörü yok — yol _kendisi_ depodur.       |

Markdown modu açıkken:

- Eklentinin oluşturduğu bellekler YAML frontmatter + gövde ile `{id}.md` olarak yazılır.
- Klasördeki mevcut notlar (herhangi bir Markdown sayfa stili) içe aktarılır/indekslenir; Turso yalnızca yeniden oluşturulabilir bir anlamsal arama indeksidir.
- Dosya ekleme/düzenleme/silme izlenir ve yeniden indekslenir; Web arayüzü yalnızca bu modda bir **Markdown** kenar çubuğu sayfası gösterir (durum, dosya listesi, yeniden indeks).
- Markdown’a geçiş indeksi klasörden yeniden oluşturur. Eşleşen dosyası olmayan, yalnızca veritabanında bulunan kayıtlar ancak okunabilir ve boş olmayan bir vault tamamen tarandıktan sonra silinir. Eski veritabanı belleklerini saklamak istiyorsanız önce `memory export` ile dışa aktarın.
- Vault yoksa, okunamıyorsa, yalnızca kısmen taranmış veya işlenmişse ya da hiç Markdown dosyası içermiyorsa uzlaştırma silme işlemini atlar ve uyarı verir; mevcut indekslenmiş bellekler korunur. Vault'u geri yükleyin veya sorunu giderin, ardından yeniden indeksleyin. Son dosyanın indekslenmiş belleğini bilerek kaldırmak için bu belleği araç veya Web UI üzerinden açıkça silin.
- Sağlıklı ve boş olmayan bir vault'ta, dosyaları artık bulunmayan indekslenmiş bellekler yine kalıcı olarak silinir. Önce dışa aktarın veya yedek alın: bu önlemler yedeklemenin yerini tutmaz ve sağlıklı, boş olmayan bir vault gibi görünen eksik senkronizasyonu tespit edemez.

### Sohbet mesajı yakalama ve enjekte etme (`chatMessage`)

Bu ayarlar `~/.config/opencode/opencode-mem.jsonc` içindeki `chatMessage` anahtarı altında yaşar:

| Seçenek                                                | Varsayılan       | Ne yapar                                                                                                                                                                                                                                                                                                                       |
| ------------------------------------------------------ | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `enabled`                                              | `true`           | Yazılan kullanıcı prompt’larını yakala ve bellek bağlamını enjekte et.                                                                                                                                                                                                                                                         |
| `recall`                                               | `"relevant"`     | Enjekte edilen belleklerin nasıl seçildiği: `"relevant"` her turda gömer ve arar; `"both"` kalan yerleri Newest-N ile doldurur. Eski `"recent"` → `"relevant"`. Bağlam her yazılan turda yenilenir (issue #460).                                          |
| `recallScope`                                          | `"default"`      | Otomatik hatırlama kapsamı: `"default"` `memory.defaultScope` değerini izler veya `"project"` / `"all-projects"` zorlanabilir. Tüm projelerde arama yapılırken mevcut projeden gelen sonuçlar küçük bir benzerlik artışı alır.                                                                                                  |
| `similarityThreshold`                                  | (üst düzey)      | İsteğe bağlı enjeksiyon başına alt sınır; aksi halde üst düzey `similarityThreshold` kullanılır.                                                                                                                                                                                                                                |
| `maxMemories` / `excludeCurrentSession` / `maxAgeDays` | `3` / `true` / — | Enjekte edilen bağlamın kaç bellek tutacağı, mevcut oturumda yakalanan belleklerin hariç tutulup tutulmayacağı ve isteğe bağlı gün cinsinden yaş sınırı.                                                                                                                                                                       |
| `filterInjectedPrompts`                                | `true`           | Ana bilgisayar veya diğer OpenCode eklentileri tarafından enjekte edilen prompt metnini (sistem hatırlatıcıları, orkestrasyon yönergeleri, arka plan görev bildirimleri) atla; böylece kullanıcı yazmış gibi asla saklanmaz.                                                                                                   |
| `injectionMarkers`                                     | yerleşikler      | Enjekte edilmiş blokları tanımlayan ek işaretçiler; yerleşik listeye eklenir, asla onun yerine geçmez.                                                                                                                                                                                                                         |
| `captureChildSessions`                                 | `false`          | Orkestratör alt oturumlarından (`parentID` olan oturumlar, örn. OpenCode görev/alt ajan çocukları) prompt yakala. Bunların “kullanıcı” mesajları sizin değil üst ajan tarafından yazılır; bu nedenle varsayılan olarak saklanmaz, otomatik yakalanmaz, profil öğrenmede kullanılmaz veya enjekte edilmiş bellek bağlamı almaz. |

Oturum ve yaşa göre hariç tutma kuralları, enjekte edilen bellek sayısı sınırından
önce uygulanır; böylece hariç tutulan bellekler uygun belleklere ayrılabilecek yerleri
doldurmaz. `chatMessage.maxMemories` değerini `0` yapmak proje belleği enjeksiyonunu
devre dışı bırakır; kullanıcı profili etkinleştirilmişse yine de enjekte edilebilir.

Enjekte edilen bellek etiketleri `selection="recent"` veya `selection="semantic"` olarak
tanımlanır. Son seçimler (`both` içindeki geri dönüş ve son bellek doldurma dahil) sayısal
puan taşımaz. Semantik seçimler, mevcut olduğunda sonlu bir `retrieval_score` taşır;
bu, mevcut proje artışını içerebilen bir sıralama sinyalidir, ilgililik veya olgusal
doğruluk olasılığı değildir. Eksik veya geçersiz puanlar atlanır. Bu, bellek seçimini,
sıralamasını, içeriğini veya kaynağını değiştirmeden eski `relevance="...%"` prompt
özniteliğinin yerini alır. Sıkıştırma (compaction) mevcut biçimini korur.

Semantik hatırlama başarısız olduğunda (örneğin gömme kullanılamıyorsa), `relevant` ve
`both`, aynı kapsam, sayı, oturum ve yaş kısıtlamalarıyla mevcut son bellek listelemesine
geri döner. Uygun eşleşme bulunmayan başarılı bir arama `relevant` modunda boş kalır;
`both` ise her zamanki gibi son belleklerle doldurmaya devam eder. Kısmi parça (shard)
uyarıları başarısızlık geri dönüşünü tetiklemez. Son bellek geri dönüşü de başarısız olursa,
hatırlama boş ve ölümcül olmayan şekilde kalır. Eksik sorgu geri dönüşü ve tur başına
yenileme davranışı değişmeden kalır.

### Update-on-capture (isteğe bağlı)

Gerçekler değiştikçe bellekleri güncel tutmak için isteğe bağlı yol.
`updateOnCaptureEnabled: true` iken otomatik yakalama yeni özeti gömer,
`updateOnCaptureSimilarityThreshold` (varsayılan `0.75`) üzerindeki benzer
bellekleri arar ve yakalama modelinin `add`, `update` (yerinde yeniden yazma)
veya `supersede` (yeniyi kaydet + eskisini çöp kutusuna soft-delete) seçmesini
sağlar. Sabitlenmiş (pinned) bellekler atlanır. Varsayılan kapalıdır; mevcut
kurulumlar add-only kalır.

```jsonc
"updateOnCaptureEnabled": true,
"updateOnCaptureSimilarityThreshold": 0.75,
"updateOnCaptureMaxCandidates": 5,
```

İpucu: `Xenova/nomic-embed-text-v1` için `embeddingUseTaskPrefixes: true`
(ve isteğe bağlı olarak daha düşük recall `similarityThreshold`) uzun belleklerde
eşleşme kalitesini çoğu zaman iyileştirir. 3.0’da varsayılan `true`; yükseltmeden sonra yeniden embed edin veya `embeddingUseTaskPrefixes: false` ayarlayın.

### Dreaming (isteğe bağlı bellek birleştirme)

`dreaming.relatedThreshold` (varsayılan `0.75`, `deduplicationSimilarityThreshold`
ile bağımsız) ile **ilgili** bellekleri bulan isteğe bağlı arka plan geçişi;
yapılandırılmış `opencodeProvider` / `opencodeModel` ile `merge` / `update` /
`supersede` / `keep` / `flag` (çelişkiler) uygular ve geçersiz kılınan satırları
geri yüklenebilir çöp kutusuna soft-delete eder. Sabitlenmiş bellekler dokunulmaz.
`dreaming.crossProject: true` (veya `memory.defaultScope: "all-projects"`) ile
proje etiketleri arasında gruplanır; kullanıcı kapsamı ayrı kalır.
`opencode-mem.jsonc` içinde `dreaming` altında yapılandırın (`enabled` varsayılan
`false`). Web arayüzü **Trash** ve **Dream** sunar. Soft-silinen satırlar
`dreaming.trashRetentionDays` sonra temizlikte kalıcı silinir.

### Embedding seçimi / yapılandırması

Embedding’ler bellekler ve kullanıcı profili için benzerlik aramasını güçlendirir. Bunları aynı dosyada yapılandırın (`~/.config/opencode/opencode-mem.jsonc`). **MLX backend yoktur** — yerel embedding’ler Apple MLX değil, ONNX ile `@huggingface/transformers` kullanır.

**Yerel (varsayılan):** yalnızca `embeddingModel` ayarlayın. İlk kullanımda model Hugging Face’ten indirilir ve `{storagePath}/.cache` altında önbelleğe alınır (varsayılan `~/.opencode-mem/data/.cache`). Ağırlıklar `embeddingIdleTimeoutMs` boşta kalana kadar bellekte kalır (varsayılan 10 dakika); sonraki bellek işlemi onları yerel önbellekten yeniden ısıtır (yeniden indirme değil, yaklaşık bir saniye). `embeddingIdleTimeoutMs: 0` onları süreç ömrü boyunca yüklü tutar.

**Uzak (OpenAI uyumlu):** hem `embeddingApiUrl` hem `embeddingApiKey` ayarlayın. Eklenti ardından Bearer belirteciyle `{embeddingApiUrl}/embeddings` çağırır. `embeddingApiKey`, `memoryApiKey` ile aynı gizli biçimleri kabul eder (`literal`, `env://…`, `file://…`).

**Docker / yalnızca uzak (#525):** `@huggingface/transformers` ve `onnxruntime-node` `optionalDependencies`’tir (varsayılan kurulumda gelir). Yalnızca yapılandırma `node_modules`’ü küçültmez — kurulumdan sonra `node_modules/@huggingface/transformers`, `onnxruntime-node` ve `onnxruntime-web`’i silin (~740 MB). Yalnız `install --omit=optional` kullanmayın (Turso platform bağlayıcılarını da kaldırır).

| Anahtar                    | Rol                                                                                                                                                |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `embeddingModel`           | Hugging Face kimliği (yerel) veya API model adı (uzak). Varsayılan: `Xenova/nomic-embed-text-v1`                                                   |
| `embeddingDimensions`      | İsteğe bağlı geçersiz kılma; genellikle atlayın — boyutlar yerleşik bir haritadan alınır                                                           |
| `embeddingPooling`         | Yerel pooling: `"mean"` (varsayılan), `"cls"` veya `"last_token"`. Ayarlanmamış → küçük bilinen-model ön ayarı veya `"mean"`                       |
| `embeddingQueryPrefix`     | Sorgu-görevi embedding’leri için önek. Ayarlanmamış → model ön ayarı veya `embeddingUseTaskPrefixes` true iken Nomic. Açık `""` devre dışı bırakır |
| `embeddingDocumentPrefix`  | Belge-görevi embedding’leri için önek (`embeddingQueryPrefix` ile aynı çözüm kuralları)                                                            |
| `embeddingUseTaskPrefixes` | Özel/ön ayar önekleri ayarlanmamışken Nomic `search_query:` / `search_document:` öneklerine katılma. Varsayılan `true`                            |
| `embeddingDtype`           | İsteğe bağlı yerel ONNX dtype geçersiz kılması (örn. `"q8"`, `"fp32"`). Ayarlandığında transformers.js `pipeline({ dtype })`’a iletilir            |
| `embeddingIdleTimeoutMs`   | Yerel modeli bu kadar milisaniye boşta kaldıktan sonra serbest bırakır. Varsayılan `600000` (10 dakika). `0` süreç ömrü boyunca yüklü tutar |
| `embeddingApiUrl`          | OpenAI uyumlu bir embeddings API’si için temel URL (`/v1` ötesinde sondaki yol yok)                                                                |
| `embeddingApiKey`          | O uç nokta için API anahtarı (`embeddingApiUrl` ile birlikte gerekli)                                                                              |

Önerilen yerel modeller:

| Model                                | Boyut | Notlar                                           |
| ------------------------------------ | ----- | ------------------------------------------------ |
| `Xenova/nomic-embed-text-v1`         | 768   | Varsayılan; çok dilli, 8192 bağlam; mean pooling |
| `Xenova/jina-embeddings-v2-base-en`  | 768   | Yalnızca İngilizce, 8192 bağlam                  |
| `Xenova/jina-embeddings-v2-small-en` | 512   | Daha hızlı, 8192 bağlam                          |
| `Xenova/all-MiniLM-L6-v2`            | 384   | Çok hızlı, 512 bağlam                            |
| `Xenova/all-mpnet-base-v2`           | 768   | İyi kalite, 512 bağlam                           |
| `Xenova/bge-m3`                      | 1024  | Çok dilli; otomatik CLS pooling                  |
| `intfloat/multilingual-e5-large`     | 1024  | Otomatik `query:` / `passage:` önekleri          |

Örnek — uzak OpenAI embedding’leri:

```jsonc
{
  "embeddingApiUrl": "https://api.openai.com/v1",
  "embeddingApiKey": "env://OPENAI_API_KEY",
  "embeddingModel": "text-embedding-3-small",
}
```

Örnek — yerel bge-m3 (pooling ön ayar üzerinden CLS’ye varsayılan; gerekirse geçersiz kılın):

```jsonc
{
  "embeddingModel": "Xenova/bge-m3",
  // "embeddingPooling": "cls",
  // "embeddingDtype": "q8",
}
```

`embeddingModel`, boyutlar, pooling veya görev öneklerini değiştirmek, depo ve sorgu vektörlerinin hizalı kalması için saklanan belleklerin yeniden embedding’ini gerektirebilir. Belirli bir veri dizini için bir modeli (ve pooling/önek ayarlarını) bir kez seçip bunlara bağlı kalmayı tercih edin. Aynı ağırlıkların bilinen Hugging Face aynaları (örneğin eski meta veri `baai/bge-m3` ile yapılandırma `Xenova/bge-m3`) aynı vektör uzayı sayılır ve yeniden embedding zorlamaz.

**Desteklenmez — Intel Mac (`darwin/x64`):** Yerel kalıcılık, Intel Mac yerel bağlayıcısı yayınlamayan `@tursodatabase/database` gerektirir. Sabit `onnxruntime-node` sürümleri (`1.24.1+`, sabitlenmiş `1.31.1` dahil) de darwin/x64 içermez. Apple Silicon Mac, Linux veya Windows kullanın; ya da `embeddingApiUrl` + `embeddingApiKey` ile uzak bir uç nokta (yukarıdaki örnek). Desteklenen platformlarda `opencode-mem`, `onnxruntime-node@1.31.1`’ı sabitler (`1.24.1` / #225’ten Ort::Env teardown düzeltmesi) ve OpenCode iç içe kurulumlarının o bağlayıcıyı koruması için transformers’ı bir CJS çözüm shim’i üzerinden yükler. Transformers, o shim kurulmadan önce mutlak bir yola çözülür; böylece OpenCode’un Bun `--compile` ana bilgisayarı `Cannot find module '@huggingface/transformers' from ''` ile başarısız olmaz. Yükseltmeden sonra OpenCode’un iç içe eklenti önbelleğini temizleyin (`~/.cache/opencode/packages/opencode-mem@*`) ve yeniden kurun.

### Bellek kapsamı

- `scope: "project"`: yalnızca mevcut projeyi sorgula. Bu varsayılandır.
- `scope: "all-projects"`: tüm proje shard’larında `search` / `list` sorgula.
- `memory.defaultScope`, açık bir kapsam sağlanmadığında varsayılan sorgu kapsamını ayarlar.

### Web arayüzü HTTP Basic Auth

`webServerHost` loopback dışında herhangi bir şeye ayarlandığında (örneğin `0.0.0.0`), web arayüzüne ağdaki herkes erişebilir. Belleklerinizi LAN’dan uzak tutmak için web sunucusunu diğer her şey için kullanılan aynı yapılandırma dosyası üzerinden HTTP Basic Auth ile kapayın:

```jsonc
{
  "webServerHost": "0.0.0.0", // optional: reach the UI from the LAN
  "webServerAuthPassword": "pick-a-strong-one",
  "webServerAuthUsername": "admin", // optional, defaults to the current OS user
}
```

| Alan                    | Varsayılan               | Etki                                                                                                                          |
| ----------------------- | ------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| `webServerAuthPassword` | _(boş)_                  | Ayarlandığında sunucu her istekte HTTP Basic Auth kimlik bilgileri ister. Varsayılan açık davranışı korumak için boş bırakın. |
| `webServerAuthUsername` | OS kullanıcısı (`$USER`) | Basic Auth challenge’ının gerektirdiği kullanıcı adı.                                                                         |

`webServerAuthPassword`, `memoryApiKey` ile aynı gizli biçimleri kabul eder:

- bir düz metin dize (basit, kişisel makineler için uygun),
- başlangıçta ortamdan değeri almak için `env://SOME_ENV_VAR`,
- bir dosyadan okumak için `file:///path/to/secret` (`chmod 600` önerilir — dosya dünya tarafından okunabilirse eklenti uyarır).

Tarayıcı yerel Basic Auth iletişim kutusunu açar ve kimlik bilgilerini mevcut oturum için hatırlar; tüm tarayıcı pencerelerini kapatmak onları siler, bu nedenle tarayıcıyı yeniden açmak yeniden oturum açmayı gerektirir. Kimlik bilgileri sabit süreli bir kontrolle karşılaştırılır ve kimlik doğrulanmamış 401 yanıtı `Cache-Control: no-store` taşır; böylece hiçbir ara önbellek onu yeniden oynatmaz. Auth açıkken CORS da gevşetilir; böylece aynı LAN’daki diğer araçlar kimlik doğrulamasından sonra API ile konuşabilir.

### İç içe repolar arasında tek proje belleğini paylaşma

Varsayılan olarak bir proje, onu çevreleyen git deposuyla tanımlanır; bu nedenle her
fiziksel git deposu kendi yalıtılmış bellek deposunu alır. Bu, çoklu-repo
çalışma alanları için yanlıştır — Google [`repo`](https://gerrit.googlesource.com/git-repo/+/HEAD/Docs/manual-repo.md)
ile yönetilen ağaçlar, monorepolar veya birkaç iç içe git deposunun tek bir
mantıksal projeye ait olduğu herhangi bir düzen — çünkü her alt depo silolanırdı.

Çalışma alanı köküne boş bir **`.opencode-mem-project`** işaretçi dosyası bırakın:

```
my-workspace/
├── .opencode-mem-project   ← workspace root
├── kernel/                 (own git repo)
├── userspace/              (own git repo)
└── tools/                  (own git repo)
```

İşaretçinin altındaki herhangi bir yerde başlatılan her oturum ardından o
köke çözülür ve çalışma dizininin hangi alt depoda yaşadığına bakılmaksızın
tek bir bellek deposunu paylaşır:

```sh
touch ~/my-workspace/.opencode-mem-project
```

İşaretçi, her kod yolunun zaten ilettiği çalışma dizininden yukarı yürüyerek
aranır (eklentinin çalışma dizini, web API’nin `process.cwd()`’si); böylece
kimlik **dizin odaklı ve süreçten bağımsızdır**.
Burada güvenilmez olacak ortam değişkenlerine veya genel bir yapılandırma
değerine dayanmaz: opencode-mem, tek bir web sunucusunu paylaşan birden fazla
opencode sürecinde çalışır ve bu süreçlerin yalnızca bazıları belirli bir
ortam değişkenini taşır. İşaretçiyle proje kökü her zaman oturumun gerçekten
çalıştığı yerden türetilir.

İşaretçi, git tespitine göre önceliklidir. Mevcut olduğunda alt deponun kendi
git remote’u kasıtlı olarak yok sayılır (yalnızca bir iç içe depoyu tanımlardı).
İşaretçi olmadan davranış değişmez (git tabanlı kimlik).

### Proje belleklerini taşıma veya kurtarma

opencode-mem proje shard’larını proje kimliğinin bir karmasıyla anahtarlar. Bir
depoyu taşımak (OS migrasyonu, yol yeniden düzenleme, Windows bağlama noktasından
yerel bir yola geçiş) bu nedenle eski shard’ı
`~/.opencode-mem/data/projects/` altında yetim bırakabilir; yeni yol için yeni
boş bir shard oluşturulurken.

Bunlar terminalde çalıştırılacak komutlar değil, JSON argümanlı OpenCode
`memory` araç çağrılarıdır. Issue tarzı `memory migrate --from ...` notasyonu
`memory({ mode: "migrate", fromPath: "..." })` ile eşleşir.

**1. Eski yolu hâlâ bildiğinizde yerel taşıma**

OpenCode’u **yeni** proje dizininde açın. Hedef proje zaten bellek
içermemelidir (çatışmada migrasyon değişmeden iptal edilir). Herhangi bir şeyi
değiştirmeden önce algılanan kaynağı, hedefi ve dosya eylemlerini önizleyin:

```typescript
memory({ mode: "migrate", fromPath: "/old/path/to/project", dryRun: true });
memory({ mode: "migrate", fromPath: "/old/path/to/project" });
```

Güvenlik için migrasyon, saklanan proje dizini hâlâ var olan bir kaynağı reddeder.
Aktif bir kaynağı kasıtlı olarak taşımak istiyorsanız önce dry-run çıktısını
inceleyin ve ardından `allowLinkedSource: true` geçirin. Orijinal kaynak shard
dosyaları zaman damgalı `*.pre-path-migrate-*.bak` yedekleri olarak saklanır.

**2. Eski yol yok — önce yetim shard’ı keşfedin**

```typescript
memory({ mode: "list-shards" });
memory({ mode: "migrate", fromHash: "fa645294d88bbae2" });
```

`list-shards` her proje karmasını, saklanan `projectPath`’i, bellek sayısını
ve durumu (`current`, `linked`, `orphaned`, `missing-file`, `empty` veya
`ambiguous`) bildirir. `fromHash`, bu çağrı tarafından döndürülen 16 karakterlik
küçük harf onaltılık `scopeHash`’tir. Eski dizin artık yoksa veya birden fazla
shard aynı saklanan yolu içeriyorsa bunu tercih edin; çünkü git tabanlı kimlikler
eksik bir yoldan her zaman yeniden hesaplanamaz.

**3. Makineler arası yedekleme / geri yükleme**

```typescript
// on the source machine / old checkout
memory({ mode: "export", outputPath: "./memories.json" });

// on the destination machine / new checkout
memory({ mode: "import", inputPath: "./memories.json", dryRun: true });
memory({ mode: "import", inputPath: "./memories.json" });
```

Export, vektörsüz sürümlü bir JSON belgesi yazar. Import, bellekleri mevcut
projeye yeniden eşler ve şu anda yapılandırılmış modelle embedding’leri yeniden
hesaplar. Import, mevcut bir projeye bellek ekler; ancak yinelenen bellek
kimlikleri yazmadan önce tüm import’u iptal eder; bu, boş bir hedef gerektiren
`migrate`’ten farklıdır.

Export dosyaları düz metindir ve bellek içeriği, kullanıcı adları/e-posta
adresleri, depo URL’leri ve mutlak proje yolları içerebilir. Bunları diğer
hassas yedekler gibi saklayın ve artık gerekmediğinde silin. Tamamen özel
girdiler atlanır; kullanıcı profilleri ve prompt geçmişi dahil edilmez. Belge
`schemaVersion: 1` içerir; import’lar tahmin etmek yerine daha yeni desteklenmeyen
şema sürümlerini reddeder.

### Otomatik yakalama AI sağlayıcısı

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
"memoryModel": "gpt-4o-mini",
"memoryApiUrl": "https://api.openai.com/v1",
"memoryApiKey": "sk-...",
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
- `orcarouter`: Ad alanlı model kimlikleriyle OpenAI uyumlu model ağ geçidi. `memoryApiUrl` ve `memoryModel` isteğe bağlıdır — varsayılanları `https://api.orcarouter.ai/v1` ve `orcarouter/auto`’dur (istek başına yetenekli bir model seçen bir yönlendirme takma adı). `memoryModel` ayarlarsanız `openai/gpt-5.5` veya `deepseek/deepseek-v4-flash` gibi ad alanlı bir kimlik kullanın; OrcaRouter çıplak model adlarını reddeder. Örnek:
  ```jsonc
  "memoryProvider": "orcarouter",
  "memoryApiKey": "<OrcaRouter API key>",
  ```
  [OrcaRouter](https://www.orcarouter.ai) aynı uç noktada AI ajanları için ağ geçidi düzeyinde, sıfır güven güvenlik de çalıştırır — her prompt/yanıtı tarar ve varsayılan-reddet temelinde her araç çağrısını yönetir; uygulama kodu değişikliği gerekmez.
- `atlas-cloud`: [Atlas Cloud](https://www.atlascloud.ai) için OpenAI uyumlu Chat Completions ön ayarı. `memoryApiUrl` ve `memoryModel` isteğe bağlıdır — varsayılanları `https://api.atlascloud.ai/v1` ve `deepseek-ai/deepseek-v4-pro`’dur. `memoryApiKey` atlanırsa ortamdan `ATLASCLOUD_API_KEY` kullanılır. Örnek:
  ```jsonc
  "memoryProvider": "atlas-cloud",
  "memoryApiKey": "env://ATLASCLOUD_API_KEY",
  ```
  Bu sağlayıcı seçildiğinde otomatik yakalama / profil prompt’ları, model yanıtları ve ilgili konuşma bağlamı `https://api.atlascloud.ai` adresine iletilir.
- `cheaper-inference`: [Cheaper Inference](https://cheaperinference.com) için OpenAI uyumlu Chat Completions ön ayarı. `memoryApiUrl` ve `memoryModel` isteğe bağlıdır — varsayılanları `https://api.cheaperinference.com/v1` ve `gpt-5.4-mini`’dir. `memoryApiKey` atlanırsa ortamdan `CHEAPER_INFERENCE_API_KEY` kullanılır. Örnek:
  ```jsonc
  "memoryProvider": "cheaper-inference",
  "memoryApiKey": "env://CHEAPER_INFERENCE_API_KEY",
  ```
  Bu sağlayıcı seçildiğinde otomatik yakalama / profil prompt’ları, model yanıtları ve ilgili konuşma bağlamı `https://api.cheaperinference.com` adresine iletilir.
- `api-route`: [API Route](https://www.api-route.com/en/docs/quickstart) için OpenAI uyumlu Chat Completions ön ayarı. `memoryApiUrl` ve `memoryModel` isteğe bağlıdır — varsayılanları `https://global.api-route.com/v1` ve `gpt-6.1-sol`’dir. `memoryApiKey` atlanırsa ortamdan `API_ROUTE_API_KEY` kullanılır. Örnek:
  ```jsonc
  "memoryProvider": "api-route",
  "memoryApiKey": "env://API_ROUTE_API_KEY",
  ```
  Bu sağlayıcı seçildiğinde otomatik yakalama / profil prompt’ları, model yanıtları ve ilgili konuşma bağlamı `https://global.api-route.com` adresine iletilir.
- `runcrate`: [Runcrate](https://www.runcrate.ai) için OpenAI uyumlu Chat Completions ön ayarı. `memoryApiUrl` ve `memoryModel` isteğe bağlıdır — varsayılanları `https://api.runcrate.ai/v1` ve `deepseek-ai/DeepSeek-V4.1-Flash`’dir. `memoryApiKey` atlanırsa ortamdan `RUNCRATE_API_KEY` kullanılır. Örnek:
  ```jsonc
  "memoryProvider": "runcrate",
  "memoryApiKey": "env://RUNCRATE_API_KEY",
  ```
  Bu sağlayıcı seçildiğinde otomatik yakalama / profil prompt’ları, model yanıtları ve ilgili konuşma bağlamı `https://api.runcrate.ai` adresine iletilir.
- `cloudgpu`: [CloudGPU](https://cloudgpu.app) için OpenAI uyumlu Chat Completions ön ayarı. `memoryApiUrl` ve `memoryModel` isteğe bağlıdır — varsayılanları `https://cloudgpu.app/v1` ve `deepseek-v4.1-flash`’tir. `memoryApiKey` atlanırsa ortamdan `CLOUDGPU_API_KEY` kullanılır (anahtar oluşturma: https://cloudgpu.app/api/console; API belgeleri: https://cloudgpu.app/api/docs). Örnek:
  ```jsonc
  "memoryProvider": "cloudgpu",
  "memoryApiKey": "env://CLOUDGPU_API_KEY",
  ```
  Bu sağlayıcı seçildiğinde otomatik yakalama / profil prompt’ları, model yanıtları ve ilgili konuşma bağlamı `https://cloudgpu.app` adresine iletilir.
- `standardcompute`: [Standard Compute](https://standardcompute.com) için OpenAI uyumlu Chat Completions ön ayarı. `memoryApiUrl` ve `memoryModel` isteğe bağlıdır — varsayılanları `https://api.stdcmpt.com/v1` ve `StandardCompute`’tir. `memoryApiKey` atlanırsa ortamdan `STANDARDCOMPUTE_API_KEY` kullanılır (anahtar oluşturma: https://standardcompute.com/dashboard; API belgeleri: https://docs.standardcompute.com). Örnek:
  ```jsonc
  "memoryProvider": "standardcompute",
  "memoryApiKey": "env://STANDARDCOMPUTE_API_KEY",
  ```
  Bu sağlayıcı seçildiğinde otomatik yakalama / profil prompt’ları, model yanıtları ve ilgili konuşma bağlamı `https://api.stdcmpt.com` adresine iletilir.
- `martllm`: [MartLLM](https://martllm.com) için OpenAI uyumlu Chat Completions ön ayarı. `memoryApiUrl` ve `memoryModel` isteğe bağlıdır — varsayılanları `https://api.martllm.com/v1` ve `deepseek/deepseek-v4-flash`’tir. `memoryApiKey` atlanırsa ortamdan `MARTLLM_API_KEY` kullanılır (anahtar oluşturma: https://martllm.com/signup; API belgeleri: https://martllm.com/docs/quickstart). Örnek:
  ```jsonc
  "memoryProvider": "martllm",
  "memoryApiKey": "env://MARTLLM_API_KEY",
  ```
  Bu sağlayıcı seçildiğinde otomatik yakalama / profil prompt’ları, model yanıtları ve ilgili konuşma bağlamı `https://api.martllm.com` adresine iletilir.
- `aigrow`: [AIGROW](https://aigrow.gg/ai-api) için OpenAI uyumlu Chat Completions ön ayarı. `memoryApiUrl` ve `memoryModel` isteğe bağlıdır: varsayılanları `https://aigrow.gg/v1` ve `claude-haiku-5.5`’tir. `memoryApiKey` atlanırsa ortamdan `AIGROW_API_KEY` kullanılır (anahtar oluşturma: https://aigrow.gg/dashboard/api; API belgeleri: https://aigrow.gg/ai-api/guide). Örnek:
  ```jsonc
  "memoryProvider": "aigrow",
  "memoryApiKey": "env://AIGROW_API_KEY",
  ```
  Bu sağlayıcı seçildiğinde otomatik yakalama / profil prompt’ları, model yanıtları ve ilgili konuşma bağlamı `https://aigrow.gg` adresine iletilir.
- `teamorouter`: [TeamoRouter](https://teamorouter.com) için OpenAI uyumlu Chat Completions ön ayarı. `memoryApiUrl` ve `memoryModel` isteğe bağlıdır: varsayılanları `https://api.teamorouter.com/v1` ve `deepseek-v4-flash`’tir. `memoryApiKey` atlanırsa ortamdan `TEAMOROUTER_API_KEY` kullanılır (anahtar oluşturma: https://teamorouter.com/dashboard?tab=api-keys; API belgeleri: https://teamorouter.com/docs). Örnek:
  ```jsonc
  "memoryProvider": "teamorouter",
  "memoryApiKey": "env://TEAMOROUTER_API_KEY",
  ```
  Bu sağlayıcı seçildiğinde otomatik yakalama / profil prompt’ları, model yanıtları ve ilgili konuşma bağlamı `https://api.teamorouter.com` adresine iletilir.
- `onomeo`: [onomeo](https://onomeo.com) için OpenAI uyumlu Chat Completions ön ayarı. `memoryApiUrl` ve `memoryModel` isteğe bağlıdır: varsayılanları `https://onomeo.com/v1` ve `deepseek-v4.1-flash`’tir. `memoryApiKey` atlanırsa ortamdan `ONOMEO_API_KEY` kullanılır (anahtar oluşturma: https://onomeo.com/dashboard; API belgeleri: https://onomeo.com/integrations). Örnek:
  ```jsonc
  "memoryProvider": "onomeo",
  "memoryApiKey": "env://ONOMEO_API_KEY",
  ```
  Bu sağlayıcı seçildiğinde otomatik yakalama / profil prompt’ları, model yanıtları ve ilgili konuşma bağlamı `https://onomeo.com` adresine iletilir.
- `llmtr`: [LLMTR](https://llmtr.com) için OpenAI uyumlu Chat Completions ön ayarı. `memoryApiUrl` ve `memoryModel` isteğe bağlıdır: varsayılanları `https://llmtr.com/v1` ve `qwen/qwen3.8-flash`’tir. `memoryApiKey` atlanırsa ortamdan `LLMTR_API_KEY` kullanılır (anahtar oluşturma: https://llmtr.com/dashboard/keys; model listesi: `GET https://llmtr.com/v1/models`). Örnek:
  ```jsonc
  "memoryProvider": "llmtr",
  "memoryApiKey": "env://LLMTR_API_KEY",
  ```
  Bu sağlayıcı seçildiğinde otomatik yakalama / profil prompt’ları, model yanıtları ve ilgili konuşma bağlamı `https://llmtr.com` adresine iletilir.
- `morse`: [Morse](https://trymorse.ai/inference) için OpenAI uyumlu Chat Completions ön ayarı; Morse, standart modellerin yanı sıra sansürsüz ve abliterated açık ağırlıklı modelleri (DeepSeek, GLM, Qwen, Kimi, Gemma) veri saklamadan sunar. `memoryApiUrl` ve `memoryModel` isteğe bağlıdır: varsayılanları `https://inference.trymorse.ai/v1` ve `deepseek/deepseek-v4.1-flash`’tir. `memoryApiKey` atlanırsa ortamdan `MORSE_API_KEY` kullanılır (anahtar oluşturma: https://console.trymorse.ai; model listesi: `GET https://inference.trymorse.ai/v1/models`). Örnek:
  ```jsonc
  "memoryProvider": "morse",
  "memoryApiKey": "env://MORSE_API_KEY",
  ```
  Bu sağlayıcı seçildiğinde otomatik yakalama / profil prompt’ları, model yanıtları ve ilgili konuşma bağlamı `https://inference.trymorse.ai` adresine iletilir.
- `worldrouter`: [WorldRouter](https://router.worldclaw.ai) için OpenAI uyumlu Chat Completions ön ayarı; DeepSeek, GLM, Kimi, Claude, GPT ve Gemini için ön ödemeli bir geçittir. `memoryApiUrl` ve `memoryModel` isteğe bağlıdır: varsayılanları `https://inference-api.worldrouter.ai/v1` ve `deepseek-v4-flash`’tir. `memoryApiKey` atlanırsa ortamdan `WORLDROUTER_API_KEY` kullanılır. Bu geçitte Claude modelleri zorlanmış `tool_choice` reddeder; o durumda `"forceToolChoice": false` ayarlayın. Örnek:
  ```jsonc
  "memoryProvider": "worldrouter",
  "memoryApiKey": "env://WORLDROUTER_API_KEY",
  ```
  Bu sağlayıcı seçildiğinde otomatik yakalama / profil prompt’ları, model yanıtları ve ilgili konuşma bağlamı `https://inference-api.worldrouter.ai` adresine iletilir.
- `requesty`: [Requesty](https://www.requesty.ai) için OpenAI uyumlu Chat Completions ön ayarı; `vendor/model` kimlikleriyle birinci taraf sağlayıcılara (OpenAI, Anthropic, Google ve diğerleri) yönlendiren bir geçittir. `memoryApiUrl` ve `memoryModel` isteğe bağlıdır: varsayılanları `https://router.requesty.ai/v1` ve `openai/gpt-4o-mini`’dir. `memoryApiKey` atlanırsa ortamdan `REQUESTY_API_KEY` kullanılır. AB bölgesi için `memoryApiUrl` değerini `https://router.eu.requesty.ai/v1` olarak ayarlayın. Örnek:
  ```jsonc
  "memoryProvider": "requesty",
  "memoryApiKey": "env://REQUESTY_API_KEY",
  ```
  Bu sağlayıcı seçildiğinde otomatik yakalama / profil prompt’ları, model yanıtları ve ilgili konuşma bağlamı `https://router.requesty.ai` adresine iletilir.
- `straitly`: [Straitly](https://straitly.ai) için OpenAI uyumlu Chat Completions ön ayarı; Claude, GPT, Gemini, Grok ve DeepSeek dahil 100+ modele tek bir API anahtarıyla erişim sağlayan bir AI geçididir. `memoryApiUrl` ve `memoryModel` isteğe bağlıdır: varsayılanları `https://api.straitly.ai/v1` ve `deepseek/deepseek-v4-1-flash-1017`’dir. `memoryApiKey` atlanırsa ortamdan `STRAITLY_API_KEY` kullanılır. Model kimlikleri https://straitly.ai/models adresinde listelenir. Örnek:
  ```jsonc
  "memoryProvider": "straitly",
  "memoryApiKey": "env://STRAITLY_API_KEY",
  ```
  Bu sağlayıcı seçildiğinde otomatik yakalama / profil prompt’ları, model yanıtları ve ilgili konuşma bağlamı `https://api.straitly.ai` adresine iletilir.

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
- `temperature` reddeden modeller için manuel API yapılandırması kullanırken `"memoryTemperature": false` ekleyin.
- Zorlanmış araç çağrılarını (`tool_choice: "required"`, örn. bazı düşünme modları) reddeden modeller için `openai-chat` / `orcarouter` / `atlas-cloud` / `cheaper-inference` / `api-route` / `runcrate` / `cloudgpu` / `standardcompute` / `martllm` / `aigrow` / `teamorouter` / `onomeo` / `llmtr` / `morse` / `worldrouter` / `requesty` / `straitly` kullanırken `"forceToolChoice": false` ekleyin.
- `opencodeProvider` / `opencodeModel` için (örn. DeepSeek V4 thinking), OpenCode yapılandırılmış çıktı için hâlâ zorlanmış `tool_choice` gönderir. opencode-mem dahili `opencode-mem-structured` ajanında düşünmeyi devre dışı bırakır (ve varyant birleştirmesinden sonra bunu `chat.params` içinde yeniden uygular); böylece otomatik yakalama ve profil öğrenme tamamlanabilir. Etkileşimli sohbet ajanınız değişmez. Yakalama hâlâ bir thinking/`tool_choice` hatasıyla başarısız olursa, `opencodeModel` için düşünmeyen bir model seçin veya eksiksiz bir manuel yedek yapılandırın (`memoryModel` + `memoryApiUrl`).
- **`opencode-claude-auth` / Claude Code:** otomatik yakalama, kimlik doğrulanmış `anthropic` sağlayıcınızla OpenCode kullanır. Zorlanmış `format: json_schema` Claude-auth ile sık sık döngüye girer; bu nedenle opencode-mem `opencodeProvider: "anthropic"` için kimlik doğrulamayı koruyan bir **metin-JSON** yolu kullanır (zorlanmış `StructuredOutput` araçları yok; yanıt Zod ile ayrıştırılır). Bir adım watchdog’u hâlâ 2 adımdan sonra kaçak dahili oturumları iptal eder. Yakalama hâlâ başarısız olursa, eksiksiz bir manuel Anthropic API anahtarı yedeği yapılandırın (`memoryProvider: "anthropic"` + `memoryModel` + `memoryApiUrl` + `memoryApiKey`) — Claude Pro/Max OAuth OpenCode dışında yeniden kullanılamaz.
- **Desteklenmeyen platformlar:** Intel Mac (`darwin/x64`) desteklenmez — `@tursodatabase/database` ve sabit `onnxruntime-node` sürümleri (sabitlenmiş `1.31.1`) x64 yerel bağlayıcı yayınlamaz. Apple Silicon, Linux veya Windows kullanın; ya da `embeddingApiUrl` + `embeddingApiKey` ile uzak bir embedding uç noktası. MLX desteklenmez.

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

[Belgeler](https://opencode-mem.zhafron.my.id/docs/) bu README'den ve `.github/i18n/` altındaki çevirilerden oluşturulur; [açılış sayfası](https://opencode-mem.zhafron.my.id) `github-site/src/` içinde bulunur. Her README başlığı `github-site/docs-map.json` içinde bir belge sayfasına eşlenmelidir, aksi takdirde site derlemesi başarısız olur. Siteyi yerelde `cd github-site && bun install && bun run build` ile derleyin.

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
