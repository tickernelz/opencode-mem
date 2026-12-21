## Markdown vault backend (`memoryBackend`)

Varsayılan olarak bellekler yalnızca `storagePath` altındaki Turso’da yaşar. İsteğe bağlı olarak **genel bir Markdown klasörünü** doğruluk kaynağı olarak ayarlayabilirsiniz (Obsidian/Raneto uyumlu düz `.md` dosyaları — Obsidian’a özel bir entegrasyon değildir):

```jsonc
{
  "memoryBackend": "markdown",
  "markdownPath": "~/Documents/LLM-Wiki",
}
```

| Anahtar         | Varsayılan   | Ne yapar                                                                                                                                    |
| --------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `memoryBackend` | `"database"` | `"database"` içeriği Turso’da tutar. `"markdown"`, `markdownPath` altındaki tüm `.md` dosyalarını doğruluk kaynağı olarak kullanır.         |
| `markdownPath`  | —            | `memoryBackend` `"markdown"` iken zorunlu. Vault klasörüne mutlak veya `~/…` yolu. Ayrı bir bellek alt klasörü yok — yol _kendisi_ depodur. |

Markdown modu açıkken:

- Eklentinin oluşturduğu bellekler YAML frontmatter + gövde ile `{id}.md` olarak yazılır.
- Klasördeki mevcut notlar (herhangi bir Markdown sayfa stili) içe aktarılır/indekslenir; Turso yalnızca yeniden oluşturulabilir bir anlamsal arama indeksidir.
- Dosya ekleme/düzenleme/silme izlenir ve yeniden indekslenir; Web arayüzü yalnızca bu modda bir **Markdown** kenar çubuğu sayfası gösterir (durum, dosya listesi, yeniden indeks).
- Markdown’a geçiş indeksi klasörden yeniden oluşturur. Eşleşen dosyası olmayan, yalnızca veritabanında bulunan kayıtlar ancak okunabilir ve boş olmayan bir vault tamamen tarandıktan sonra silinir. Eski veritabanı belleklerini saklamak istiyorsanız önce `memory export` ile dışa aktarın.
- Vault yoksa, okunamıyorsa, yalnızca kısmen taranmış veya işlenmişse ya da hiç Markdown dosyası içermiyorsa uzlaştırma silme işlemini atlar ve uyarı verir; mevcut indekslenmiş bellekler korunur. Vault'u geri yükleyin veya sorunu giderin, ardından yeniden indeksleyin. Son dosyanın indekslenmiş belleğini bilerek kaldırmak için bu belleği araç veya Web UI üzerinden açıkça silin.
- Sağlıklı ve boş olmayan bir vault'ta, dosyaları artık bulunmayan indekslenmiş bellekler yine kalıcı olarak silinir. Önce dışa aktarın veya yedek alın: bu önlemler yedeklemenin yerini tutmaz ve sağlıklı, boş olmayan bir vault gibi görünen eksik senkronizasyonu tespit edemez.

## Sohbet mesajı yakalama ve enjekte etme (`chatMessage`)

Bu ayarlar `~/.config/opencode/opencode-mem.jsonc` içindeki `chatMessage` anahtarı altında yaşar:

| Seçenek                                                | Varsayılan       | Ne yapar                                                                                                                                                                                                                                                                                                                       |
| ------------------------------------------------------ | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `enabled`                                              | `true`           | Yazılan kullanıcı prompt’larını yakala ve bellek bağlamını enjekte et.                                                                                                                                                                                                                                                         |
| `recall`                                               | `"relevant"`     | Enjekte edilen belleklerin nasıl seçildiği: `"relevant"` her turda gömer ve arar; `"both"` kalan yerleri Newest-N ile doldurur. Eski `"recent"` → `"relevant"`. Bağlam her yazılan turda yenilenir (issue #460).                                                                                                               |
| `recallScope`                                          | `"default"`      | Otomatik hatırlama kapsamı: `"default"` `memory.defaultScope` değerini izler veya `"project"` / `"all-projects"` zorlanabilir. Tüm projelerde arama yapılırken mevcut projeden gelen sonuçlar küçük bir benzerlik artışı alır.                                                                                                 |
| `similarityThreshold`                                  | (üst düzey)      | İsteğe bağlı enjeksiyon başına alt sınır; aksi halde üst düzey `similarityThreshold` kullanılır.                                                                                                                                                                                                                               |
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

## Update-on-capture (isteğe bağlı)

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

## Dreaming (isteğe bağlı bellek birleştirme)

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

## Embedding seçimi / yapılandırması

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
| `embeddingUseTaskPrefixes` | Özel/ön ayar önekleri ayarlanmamışken Nomic `search_query:` / `search_document:` öneklerine katılma. Varsayılan `true`                             |
| `embeddingDtype`           | İsteğe bağlı yerel ONNX dtype geçersiz kılması (örn. `"q8"`, `"fp32"`). Ayarlandığında transformers.js `pipeline({ dtype })`’a iletilir            |
| `embeddingIdleTimeoutMs`   | Yerel modeli bu kadar milisaniye boşta kaldıktan sonra serbest bırakır. Varsayılan `600000` (10 dakika). `0` süreç ömrü boyunca yüklü tutar        |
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

## Bellek kapsamı

- `scope: "project"`: yalnızca mevcut projeyi sorgula. Bu varsayılandır.
- `scope: "all-projects"`: tüm proje shard’larında `search` / `list` sorgula.
- `memory.defaultScope`, açık bir kapsam sağlanmadığında varsayılan sorgu kapsamını ayarlar.

## Web arayüzü HTTP Basic Auth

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
