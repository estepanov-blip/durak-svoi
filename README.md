# ДУРАК — Свои · Telegram Mini App (prototype v0.1)

Карточная игра «Дурак» для своих: практика против ботов и приватные столы с друзьями в Telegram.
Без ставок. Сервер авторитетный — вся игровая логика выполняется в Cloudflare Worker (Durable Object на каждый стол),
клиент получает только персональные снапшоты.

**Запуск в Telegram: [DEPLOY.md](DEPLOY.md)** — GitHub → Cloudflare Workers Builds → бот (как Dog Fight).

> v0.2: сервер перенесён с Node.js/Socket.IO/PostgreSQL на Cloudflare Workers + Durable Objects (SQLite) + WebSocket.
> Движок правил, боты и интерфейс не менялись.

## Что реализовано

| Требование SPEC | Где |
|---|---|
| Главное меню Modern Casual: «Практика», «Играть с друзьями», вход по ссылке | `apps/client/src/screens/Menu.tsx` |
| Практика: 1 человек + 1–5 ботов, старт без ожидания, «Ещё партию», выход | `Setup.tsx`, `core.ts` (mode `practice`) |
| Реальный мультиплеер: WebSocket, сервер авторитетный, Durable Object на стол, SQLite | `apps/worker` |
| Приватные комнаты, invite-токен, deep link `startapp`, шаринг через Telegram | `core.ts`, `net.ts`, `telegram.ts` |
| Подкидной / переводной — независимые тумблеры (все 4 комбинации) + «подкидывают все» | `packages/shared/src/engine.ts` |
| 2–6 участников; колоды 24/36/52 (24 → максимум 4) | `rules.ts` |
| Таймер 15/30/60/без лимита; таймаут: атакующий пасует / ходит младшей, защитник берёт | `engine.ts#applyTimeout`, `core.ts#planJob` (alarm) |
| Маша / Меглин / Мэттью — аватары и боты (3 профиля эвристик) | `packages/shared/src/bot.ts` |
| Чат комнаты (лобби, партия, итоги), 500 симв., 5 сообщ./10 с, mute, unread, всплывающие | `Chat.tsx`, `core.ts#chatSend` |
| Эмоции и реакции персонажей (помечены «реакция», не действие) | `ReactionBubble`, `core.ts#botReactions` |
| Переподключение (место и рука сохраняются), рестарт сервера, итоги, реванш | `core.ts` + DO storage, `Results.tsx` |
| Хост, готовность, настройки между партиями, боты на свободные места по действию хоста | `Lobby.tsx` |
| Локальный режим без Telegram (dev auth, каждая вкладка — отдельный игрок) | `.dev.vars`: `DEV_AUTH=1` |

## Структура

```
packages/shared   правила (чистый reducer), персональные view, боты, протокол — общий код
apps/worker       Cloudflare Worker: auth (Telegram initData), REST, WebSocket → Durable Object Room
                  core.ts — логика стола (без привязки к платформе), room.ts — DO: SQLite, hibernation, alarm
apps/client       React + Vite + TS: Telegram WebApp, экраны, ассеты из Production Pack
e2e               Playwright против wrangler dev (workerd + Durable Objects)
docs              ТЗ, референсы, отчёт о тестах, чек-лист релиза, известные дефекты
wrangler.toml     конфигурация Worker, Durable Object, статика
```

## Локально (без Telegram)

```bash
npm install
cp .dev.vars.example .dev.vars        # ENVIRONMENT=development, DEV_AUTH=1
npm run dev                           # wrangler dev :8787 (настоящий рантайм Cloudflare) + Vite :5173
```

Откройте http://localhost:5173 и введите имя. **Каждая вкладка — отдельный игрок.** Создайте стол, нажмите
«Пригласить по ссылке» (в dev копируется `http://…/?join=…`) и откройте ссылку в другой вкладке.
QA-страница всех 52 карт: http://localhost:5173/?gallery

## Тесты

```bash
npm run test:unit     # движок, 100+300 симуляций, ядро стола (таймеры, рестарт, безопасность), auth
npm run test:live     # те же сценарии по WebSocket против настоящего wrangler dev, вкл. рестарт рантайма
npm run test:e2e      # Playwright: браузеры против wrangler dev
npm test              # unit + live
```
Playwright ищет Chrome в `/usr/bin/google-chrome`, иначе `npx playwright install chromium`. Отчёт — `docs/TEST_REPORT.md`.

## Протокол (кратко)

REST: `GET /api/health`, `GET /api/config`, `POST /api/auth/telegram {initData}`, `POST /api/auth/dev` (только dev),
`POST /api/rooms` (создать стол; id выводится из пользователя и actionId → повтор идемпотентен), `POST /api/join {inviteToken}`.
WebSocket `/ws?room=<id>&token=<сессия>` → Durable Object стола. Сообщения: `{t:"req",id,ev,p}` → `{t:"ack",id,a}`,
события сервера `{t:"ev",ev,p}`: `state:sync`, `chat:message`, `room:reaction`, `game:events`, `room:closed`.
Команды: `room:ready|settings|avatar|addBot|removeBot|start|rematch|leave`, `game:attack|defend|transfer|pass|take`,
`chat:send|history|react`, `state:sync`. Каждая мутирующая команда несёт `actionId` (идемпотентность) и `expectedVersion`.
Durable Object обрабатывает события стола строго по одному, сохраняет снапшот + событие одной SQLite-транзакцией
и рассылает каждому **персональный** снапшот (своя рука, у остальных — количество; колода не покидает сервер).
Таймеры хода, ходы ботов, автодействия и закрытие стола — через alarm DO, поэтому переживают перезапуск/выгрузку.
Чат не меняет версию и не останавливает таймер.

## Правила (формализация GDD, зафиксирована на партию)

Козырь — последняя карта колоды (открыта, добирается последней). Первым ходит владелец младшего козыря.
Лимит атаки — min(6, рука защитника на начало защиты); в первом раунде тоже 6 (рабочий default, не подтверждён).
Подкидной: подкидывать карты достоинств со стола (все или только атакующий — тумблер); после «Взять» — финальное подкидывание.
Переводной: до первого отбоя карта того же достоинства передаёт атаку следующему, если у него хватает карт; нельзя на исходного атакующего и при двух игроках.
Добор: исходный атакующий → по часовой → защитник последним. После пустой колоды игроки без карт выходят; последний — дурак, одновременный выход — ничья.
