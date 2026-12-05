# YouTube RU Subtitles (Расширение для Zen Browser)

Лёгкое расширение (Firefox Manifest V3) для потокового перевода субтитров YouTube с английского на русский на обычных роликах (`youtube.com/watch?v=...`).

Полная спецификация — в [`docs/PRD.md`](docs/PRD.md).

## Возможности MVP
* **Работает даже на роликах без русского в меню YouTube** (например, курсы Anthropic Academy, где среди славянских есть только украинский или отключён автоперевод `isTranslatable: false`).
* **Обходит защиту YouTube `exp=xpe` / PO Token:** перехватывает аутентифицированные запросы `/api/timedtext` самого плеера YouTube в `MAIN`-мире (с резервным fallback на расшифровку).
* **Склейка рваных авто-субтитров (ASR):** собирает короткие обрывки в законченные предложения до отправки в переводчик.
* **Потоковый перевод с упреждением и поддержкой любой скорости (`0.25x–3x+`, удержание ЛКМ/пробела для `2x`):**
  * Синхронизация строго по `video.currentTime` (`rAF` + бинарный поиск).
  * Динамическое масштабирование окна предзагрузки при смене `playbackRate`.
  * Мгновенная отмена устаревших запросов при перемотке (`AbortController`).
  * `pointer-events: none` на оверлее — жест удержания ЛКМ для `2x` работает даже поверх субтитров.
* **Движки перевода:**
  * **Google Translate (бесплатно, по умолчанию)** — работает сразу из коробки.
  * **LM Studio (локально)** — `http://127.0.0.1:1234/v1`, автоопределение загруженной модели (`auto` через `/v1/models`), JSON Schema structured output и автоматическое снятие `Origin` в Firefox (работает без ручного включения CORS).
  * **OpenAI-совместимый API** (OpenAI, OpenRouter, DeepSeek, Ollama и др.).
  * **Google Gemini API**.
* **Локальный кэш (IndexedDB):** до 50 видео / 30 дней — повторный просмотр переведённых фрагментов мгновенный.
* **Минималистичный UI:** кнопка `RU` на панели плеера + горячая клавиша `Alt+R` + слайдер прозрачности фона в popup.

---

## Сборка

Требуется Node.js 22+.

```bash
npm install
npm run build      # собирает расширение в .output/firefox-mv3/
npm run zip        # собирает .output/yt-ru-subs-zen-0.1.0-firefox.zip
npm test           # запускает unit-тесты (Vitest)
```

---

## Установка в Zen Browser

### Вариант 1: Быстрый запуск для теста (без подписи)
1. Выполните `npm run build`.
2. В Zen Browser откройте `about:debugging#/runtime/this-firefox`.
3. Нажмите **Загрузить временное дополнение (Load Temporary Add-on...)**.
4. Выберите файл `.output/firefox-mv3/manifest.json`.
5. Откройте любой англоязычный ролик YouTube и при необходимости нажмите в popup **«Выдать доступ»**.

*(Временное дополнение действует до перезапуска Zen Browser.)*

### Вариант 2: Постоянная установка для себя в Zen Browser
* **Через `about:config` (быстрее всего):**
  1. Откройте `about:config` → найдите `xpinstall.signatures.required` → переключите в `false`.
  2. Выполните `npm run zip` и перетащите `.output/yt-ru-subs-zen-0.1.0-firefox.zip` в окно Zen Browser (или откройте `about:addons` → шестерёнка → *Установить дополнение из файла*).
* **Через бесплатную подпись Mozilla AMO (без изменения `about:config`):**
  1. Создайте бесплатный аккаунт на `addons.mozilla.org/developers/` и получите API-ключи.
  2. Подпишите архив как **self-distributed (unlisted)** через `web-ext sign --channel=unlisted --source-dir=.output/firefox-mv3` — полученный `.xpi` установится навсегда без правки `about:config`.

---

## Подключение LM Studio (RTX 2060 Super 8 ГБ)
1. В **LM Studio** загрузите компактную модель, например **`translategemma-4b`** (~4 ГБ VRAM, очень быстрая) или **`qwen3-8b`** (Q4_K_M, ~6 ГБ VRAM, лучше держит контекст и терминологию).
2. Перейдите во вкладку **Developer** в LM Studio и включите **Start Server** (порт по умолчанию `1234`).
3. Откройте popup расширения → выберите **LM Studio (Локально)** → оставьте модель `auto` → нажмите **«Проверить соединение»**.
