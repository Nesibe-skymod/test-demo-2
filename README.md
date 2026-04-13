# SkyStudio Agentic Test Uygulaması V1

Bu proje, mevcut v0 login demosunu bozmeden V1 seviyesine çıkarır:

- Tester doğal dil/checklist metni girer.
- Sistem önce yapılandırılmış test planı üretir.
- Plan UI'da görünür.
- Kullanıcı `Run` ile planı başlatır.
- Runner adımları sırayla uygular.
- Video/screenshot/log/trace/response artifact'leri toplanır.
- Planner + executor token kullanımı gösterilir.

Bu sürüm **otomatik PASS/PARTIAL/FAIL üretmez**. Nihai değerlendirme tester'a bırakılır.

## V0 -> V1 Neler Eklendi

- `POST /api/agent/plan` endpoint'i
- Plan görünümü + explicit `Run` butonu
- `idle | planning | running | done | error` run durumu
- Checklist planner/parser katmanı (OpenAI + fallback parser)
- Test runner katmanı (item bazlı sıralı yürütme)
- UI-first surface navigation helper'ları + URL fallback
- Item ve run bazlı evidence kayıtları
- Planner/executor token paneli (maliyet hesabı yok)

## Mimari Katmanlar

- `Tester` (web UI üzerinden doğal dil/checklist giriş)
- `UI` (plan, run, log, evidence, token görünürlüğü)
- `Planner/Parser` (`src/planner`)
- `Structured Test Plan` (`src/types/testPlan.ts`)
- `Test Runner` (`src/runner/testRunner.ts`)
- `Agent Executor` (`src/agent/executor.ts`)
- `Harness` (`src/harness/browserHarness.ts`)
- `Evidence Collector` (`src/artifacts/evidenceCollector.ts`)
- `Run Summary` (tek sayfa UI panelleri)

## API Akışı

1. `POST /api/agent/plan`
   - Girdi: `{ "prompt": "..." }`
   - Çıktı: `runId`, plan, planner diagnostics, planner usage
2. UI planı gösterir
3. Kullanıcı `Run` butonuna basar
4. `POST /api/agent/run`
   - Girdi: `{ "runId": "..." }`
5. `GET /api/agent/run/:id`
   - Polling ile run state + plan item status + artifacts + tokens döner

## Planner Nasıl Çalışır

- Önce OpenAI planner JSON plan üretmeyi dener.
- JSON parse/schema uymazsa deterministic fallback parser devreye girer.
- Fallback nedeni diagnostics/log tarafında açıkça gösterilir.

## Runner Nasıl Çalışır

- Plan item'ları sırayla yürütülür.
- Precondition alanları uygulanır (`requiresLogin`, `requiredSurface`, `requiredFilesReady`).
- Her item için executor (OpenAI) önerisi alınır, ardından playbook/harness aksiyonu uygulanır.
- Her adımda evidence ve step log toplanır.

## UI-First Navigation + Fallback URL

Surface erişim yardımcıları:

- `goToChat()`
- `goToAssistant()`
- `goToWorkflow()`
- `goToIntegrations()`

Sıra:

1. UI navigation dene (menü/link/button/headline ipuçları)
2. Başarısızsa opsiyonel URL fallback
3. İkisi de başarısızsa okunabilir hata

Navigation tanılama logunda şunlar görünür:

- `surface`
- `attempt=ui|url_fallback`
- `final_result=success|error`
- `error_if_any`

## Evidence ve Artifact Klasörleri

Run bazlı üretim klasörleri:

- `artifacts/videos`
- `artifacts/screenshots`
- `artifacts/logs`
- `artifacts/traces`
- `artifacts/responses`

UI içinde:

- son screenshot
- HTML5 video player (`controls` + `preload="metadata"`)
- log/trace/video path
- response artifact path'leri

## Token Kullanımı

V1'de sadece token görünürlüğü vardır:

- planner input/output/total/reasoning
- executor input/output/total/reasoning
- run toplamı
- item bazlı token kırılımı

Maliyet hesabı yapılmaz.

## Fixture Kullanımı

Repo içi fixture dosyaları:

- `fixtures/files/sample.pdf`
- `fixtures/files/sample.docx`
- `fixtures/files/sample.xlsx`

Planner `requiredFiles` alanında bu fixture'lara referans verir.

## Kurulum

```bash
npm install
npx playwright install chromium
```

## Environment Hazırlığı

`.env.example` dosyasını `.env.local` olarak kopyalayın ve doldurun.

Zorunlu:

- `OPENAI_API_KEY`
- `OPENAI_MODEL` (önerilen/default: `gpt-5.4`)
- `SKYSTUDIO_BASE_URL`
- `SKYSTUDIO_LOGIN_URL`
- `SKYSTUDIO_USERNAME`
- `SKYSTUDIO_PASSWORD`
- `SKYSTUDIO_SUCCESS_INDICATOR_TEXT`

Opsiyonel fallback URL:

- `SKYSTUDIO_CHAT_URL`
- `SKYSTUDIO_ASSISTANT_URL`
- `SKYSTUDIO_WORKFLOW_URL`
- `SKYSTUDIO_IFRAME_URL`

Not: Bu dört fallback alanı boş bırakılabilir (`""`) veya tamamen tanımlanmayabilir.  
Sistem önce UI-first navigation dener, yalnızca ilgili fallback URL doluysa URL fallback uygular.

Playwright:

- `PLAYWRIGHT_HEADLESS`
- `PLAYWRIGHT_RECORD_VIDEO`
- `PLAYWRIGHT_VIDEO_DIR`
- `PLAYWRIGHT_NAVIGATION_TIMEOUT_MS`

## Çalıştırma

```bash
npm run dev
```

Ardından [http://localhost:3000](http://localhost:3000)

## Örnek Kullanım

- `skystudio ya log in ol`
- `gpt 5.4 nano için chat, assistant ve workflow yüzeylerinde temel smoke testi yap`
- `assistant tarafında pdf ve xlsx yükleyip dokümandan cevap veriyor mu test et`
- `chat, assistant ve integrations yüzeylerinde test çalıştır`

## Bilinen Limitler

- UI-first navigation selector'ları ürün UI değişirse güncellenebilir.
- Fallback parser deterministic olduğu için semantik kapsamı sınırlıdır.
- Item aksiyonları playbook-first; tam serbest agentic browser control bu sürümde amaçlanmadı.
- Run state in-memory tutulur; server restart sonrası geçmiş kaybolur.
- Fixture örnek dosyaları demo amaçlıdır.

## Sonraki Sürüm İçin Doğal Adaylar

- Daha güçlü surface selector öğrenimi
- Daha ayrıntılı item-level response/evidence özetleme
- Kalıcı run depolama
- Canlı stream/SSE log yayını
