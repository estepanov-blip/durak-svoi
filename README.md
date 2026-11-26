# ДУРАК — Свои · Telegram Mini App (prototype v0.1)

Карточная игра «Дурак» для своих: практика против ботов и приватные столы с друзьями в Telegram.
Без ставок. Сервер авторитетный — вся игровая логика выполняется на Node.js, клиент получает только персональные снапшоты.

## Что реализовано

| Требование SPEC | Где |
|---|---|
| Главное меню Modern Casual: «Практика», «Играть с друзьями», вход по ссылке | `apps/client/src/screens/Menu.tsx` |
| Практика: 1 человек + 1–5 ботов, старт без ожидания, «Ещё партию», выход | `Setup.tsx`, `rooms.ts` (mode `practice`) |
| Реальный мультиплеер: Socket.IO, сервер авторитетный, PostgreSQL | `apps/server` |
| Приватные комнаты, invite-токен, deep link `startapp`, шаринг через Telegram | `rooms.ts`, `net.ts`, `telegram.ts` |
| Подкидной / переводной — независимые тумблеры (все 4 комбинации) + «подкидывают все» | `packages/shared/src/engine.ts` |
| 2–6 участников; колоды 24/36/52 (24 → максимум 4) | `rules.ts` |
| Таймер 15/30/60/без лимита; таймаут: атакующий пасует / ходит младшей, защитник берёт | `engine.ts#applyTimeout`, `rooms.ts#reschedule` |
| Маша / Меглин / Мэттью — аватары и боты (3 профиля эвристик) | `packages/shared/src/bot.ts` |
| Чат комнаты (лобби, партия, итоги), 500 симв., 5 сообщ./10 с, mute, unread, всплывающие | `Chat.tsx`, `rooms.ts#chatSend` |
| Эмоции и реакции персонажей (помечены «реакция», не действие) | `ReactionBubble`, `rooms.ts#botReactions` |
| Переподключение (место и рука сохраняются), рестарт сервера, итоги, реванш | `rooms.ts#restore`, `Results.tsx` |
| Хост, готовность, настройки между партиями, боты на свободные места по действию хоста | `Lobby.tsx` |
| Локальный режим без Telegram (dev auth, каждая вкладка — отдельный игрок) | `DEV_AUTH=1` |

## Структура

```
packages/shared   правила (чистый reducer), персональные view, боты, протокол — общий код
apps/server       Express + Socket.IO + PostgreSQL: auth, комнаты, таймеры, боты, чат
apps/client       React + Vite + TS: Telegram WebApp, экраны, ассеты из Production Pack
e2e               Playwright (реальный сервер + БД + браузеры)
docs              ТЗ, референсы, отчёт о тестах, чек-лист релиза, известные дефекты
```

## Быстрый старт (локально, без Telegram)

Требуется Node.js ≥ 20 и PostgreSQL 16 (или Docker).

```bash
npm install
docker compose -f docker-compose.dev.yml up -d   # или свой Postgres: БД durak, durak_test, durak_e2e
cp .env.example .env                              # DEV_AUTH=1 уже включён
npm run dev                                       # сервер :8080 + клиент :5173
```

Откройте http://localhost:5173 — введите имя. **Каждая вкладка/окно — отдельный игрок** (сессия в sessionStorage).
Создайте стол в одной вкладке, скопируйте ссылку («Пригласить по ссылке» → в dev копируется `http://…/?join=…`) и откройте её в другой.
Без `DATABASE_URL` сервер стартует на in-memory хранилище (только для разработки, без персистентности).

QA-страница всех 52 карт и рубашки: http://localhost:5173/?gallery

## Тесты

```bash
npm test              # Vitest: движок, 100+300 симуляций, сервис, интеграция Socket.IO+PostgreSQL
npm run build && npm run test:e2e   # Playwright, поднимает production-сборку на :8090
```

Переменные: `TEST_DATABASE_URL` (по умолчанию `postgres://durak:durak@localhost:5432/durak_test`, таблицы пересоздаются),
`E2E_DATABASE_URL` (`…/durak_e2e`). Playwright ищет Chrome в `/usr/bin/google-chrome`; иначе выполните `npx playwright install chromium`.
Результаты последнего прогона — `docs/TEST_REPORT.md`.

## Production / Telegram

Пошаговые инструкции:
- **[`deploy/DEPLOY_CLOUDFLARE.md`](deploy/DEPLOY_CLOUDFLARE.md)** — VPS + Docker + Cloudflare Tunnel (без открытых портов)
- [`deploy/DEPLOY.md`](deploy/DEPLOY.md) — VPS + Docker + Caddy (свой HTTPS)

1. **BotFather**: `/newbot` → получить токен; `/newapp` → привязать Mini App к HTTPS-URL сервера, задать short name.
2. На сервере создать `.env` (только там, не в git и не в чате):
   `NODE_ENV=production`, `SESSION_SECRET` (`openssl rand -hex 32`), `TELEGRAM_BOT_TOKEN`, `BOT_USERNAME`, `MINIAPP_SHORT_NAME`, `POSTGRES_PASSWORD`.
3. `docker compose up -d --build` — приложение на `:8080` (миграции применяются при старте), здоровье: `GET /api/health`.
4. Поставить HTTPS-прокси (Caddy/nginx) с поддержкой WebSocket перед `:8080`.
5. Смоук: `BASE_URL=https://… TELEGRAM_BOT_TOKEN=… npx tsx scripts/prod-smoke.mts`, затем реальные Android/iOS — см. `docs/RELEASE_CHECKLIST.md`.

Ссылки-приглашения в production: `https://t.me/<BOT_USERNAME>/<MINIAPP_SHORT_NAME>?startapp=<invite>`; `start_param` проверяется вместе с initData.
`DEV_AUTH` при `NODE_ENV=production` игнорируется всегда.

## Протокол (кратко)

REST: `GET /api/health`, `GET /api/config`, `POST /api/auth/telegram {initData}`, `POST /api/auth/dev` (только dev).
Socket.IO (`auth.token` = сессия): `room:create|join|resume|ready|settings|avatar|addBot|removeBot|start|rematch|leave`,
`game:attack|defend|transfer|pass|take`, `chat:send|history|react`, `state:sync`. Каждая мутирующая команда несёт
`actionId` (идемпотентность) и `expectedVersion` (монотонная версия комнаты); ответ — ack `{ok, error?, version?, duplicate?}`.
Сервер сериализует команды комнаты, сохраняет снапшот + событие в одной транзакции и рассылает каждому **персональный** снапшот
(своя рука, у остальных — количество; порядок колоды не покидает сервер). Чат не меняет версию и не останавливает таймер.

## Правила (формализация GDD, зафиксирована на партию)

Козырь — последняя карта колоды (открыта, добирается последней). Первым ходит владелец младшего козыря.
Лимит атаки — min(6, рука защитника на начало защиты); в первом раунде тоже 6 (рабочий default, не подтверждён).
Подкидной: подкидывать карты достоинств со стола (все или только атакующий — тумблер); после «Взять» — финальное подкидывание.
Переводной: до первого отбоя карта того же достоинства передаёт атаку следующему, если у него хватает карт; нельзя на исходного атакующего и при двух игроках.
Добор: исходный атакующий → по часовой → защитник последним. После пустой колоды игроки без карт выходят; последний — дурак, одновременный выход — ничья.
