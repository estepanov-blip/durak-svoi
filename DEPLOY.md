# Запуск в Telegram: GitHub → Cloudflare Workers → бот

Схема как у Dog Fight: код в GitHub, при push в `main` Cloudflare Workers Builds сам собирает и выкладывает игру.
Сервер, база и HTTPS — всё на Cloudflare (Worker + Durable Objects со встроенным SQLite). VPS не нужен.

Адрес игры после деплоя: `https://durak-svoi.<ваш-поддомен>.workers.dev` (у вас, как у Dog Fight, — `e-stepanov`).

## 1. Бот в BotFather
`/newbot` → имя («Дурак — Свои») → username на `bot` → сохраните **токен**. Он вводится только в Cloudflare (шаг 3), никуда больше.

## 2. Подключить репозиторий к Cloudflare
1. dash.cloudflare.com → **Workers & Pages → Create → Import a repository** (GitHub уже подключён — тот же, что для Dog Fight).
2. Выберите `estepanov-blip/durak-svoi`.
3. Настройки:
   - **Project name**: `durak-svoi` (должно совпадать с `name` в `wrangler.toml`)
   - **Build command**: `npm ci`
   - **Deploy command**: `npx wrangler deploy`
   - Root directory — пусто (корень репозитория)
4. **Deploy**. Первая сборка 1–3 минуты. Клиент собирается автоматически (`[build]` в `wrangler.toml`), Durable Object `Room` создаётся миграцией `v1`.

## 3. Секреты
Worker → **Settings → Variables and Secrets → Add** — тип **Secret** для каждого:

| Имя | Значение |
|---|---|
| `TELEGRAM_BOT_TOKEN` | токен из BotFather |
| `SESSION_SECRET` | случайная строка ≥ 32 символов (например, `openssl rand -hex 32` или генератор паролей на 64 символа) |
| `BOT_USERNAME` | username бота без `@` |
| `MINIAPP_SHORT_NAME` | `play` |

Сохранение секрета сразу выкатывает новую версию. Проверка:
`https://durak-svoi.<поддомен>.workers.dev/api/health` → `"configured": true`.

## 4. Mini App
BotFather → `/newapp` → ваш бот → название, описание, картинка 640×360 (GIF — `/empty`) →
**Web App URL**: `https://durak-svoi.<поддомен>.workers.dev/` → **short name**: `play`.

Игра: `https://t.me/<бот>/play`. Приглашения: `https://t.me/<бот>/play?startapp=<код>` (кнопка «Пригласить по ссылке» делает их сама).
Желательно: `/mybots` → бот → Bot Settings → Menu Button → тот же URL, текст «Играть».

## 5. Проверка на телефоне
1. Открыть `t.me/<бот>/play` → меню с вашим именем → Практика до итогов.
2. «Играть с друзьями» → «Пригласить по ссылке» → друг попадает сразу в лобби.
3. Партия вдвоём, чат с открытой клавиатурой, реакции.
4. Свернуть Telegram на 30 с во время хода → вернуться → рука на месте.
5. Android и iOS — по `docs/RELEASE_CHECKLIST.md`.

## Обновления
`git push` в `main` → автодеплой. Логи: Worker → **Observability / Logs** (JSON, без токенов и текста чата).
Откат: Worker → **Deployments** → предыдущая версия → **Rollback**.

## Если что-то не так
| Симптом | Что проверить |
|---|---|
| «Откройте приложение через Telegram-бота» | открыто в браузере, а не через бота; или нет `TELEGRAM_BOT_TOKEN` |
| `/api/health` → `"configured": false` | не заданы `SESSION_SECRET` (≥ 32 символа) или `TELEGRAM_BOT_TOKEN` |
| Сборка падает на `vite: not found` | Build command должен быть `npm ci` |
| Сборка: имя Worker не совпадает | Project name = `durak-svoi`, как в `wrangler.toml` |
| Приглашение открывает не ту игру | `BOT_USERNAME` (без @) и `MINIAPP_SHORT_NAME` |
| «Нет соединения» в игре | обновить Mini App; WebSocket идёт на `/ws` того же домена |

## Локальная разработка
```bash
npm install
cp .dev.vars.example .dev.vars        # ENVIRONMENT=development, DEV_AUTH=1
npm run dev                           # http://localhost:5173 (wrangler dev :8787 + Vite)
```
Каждая вкладка — отдельный игрок; ссылку-приглашение (`?join=…`) открывайте в другой вкладке.
