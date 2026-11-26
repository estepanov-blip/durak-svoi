# Запуск «Дурак — Свои» в Telegram

Итог: `https://<домен>` → Caddy (HTTPS) → приложение → PostgreSQL, всё в Docker на одном VPS.
Mini App открывается по `https://t.me/<бот>/<short_name>`, приглашения — `…?startapp=<токен>`.

## 0. Что нужно
- VPS с Ubuntu 22.04/24.04, публичный IPv4, от 1 vCPU / 1–2 GB RAM / 10 GB диска.
- Домен (или поддомен) с доступом к DNS. Telegram открывает Mini App только по HTTPS.
  Быстрый вариант без своего домена: `<IP-через-дефисы>.sslip.io`, например `203-0-113-10.sslip.io`.
- Аккаунт Telegram для BotFather.

## 1. DNS
A-запись `durak.example.ru → IP сервера`. Проверка: `ping durak.example.ru` показывает IP сервера.
(Для sslip.io ничего настраивать не нужно.)

## 2. Бот в BotFather
1. @BotFather → `/newbot` → имя («Дурак — Свои») → username (на `bot`, например `durak_svoi_bot`).
   Сохраните **токен** — он пойдёт только в `.env` на сервере, никуда больше.
2. `/newapp` → выберите бота → название, описание, картинка 640×360, GIF можно пропустить (`/empty`) →
   **Web App URL**: `https://durak.example.ru/` → **short name**: `play`.
   Ссылка на игру: `https://t.me/durak_svoi_bot/play`.
3. (Желательно) `/mybots` → бот → Bot Settings → Menu Button → URL `https://durak.example.ru/`, текст «Играть».

## 3. Сервер
```bash
ssh root@<IP>
curl -fsSL https://get.docker.com | sh
ufw allow 22,80,443/tcp && ufw --force enable      # если используется ufw
```

Репозиторий приватный — нужен ключ только для чтения:
```bash
ssh-keygen -t ed25519 -N "" -f ~/.ssh/durak_deploy
cat ~/.ssh/durak_deploy.pub
# GitHub → репозиторий → Settings → Deploy keys → Add deploy key (без write access) → вставить ключ
GIT_SSH_COMMAND="ssh -i ~/.ssh/durak_deploy -o StrictHostKeyChecking=accept-new" \
  git clone git@github.com:estepanov-blip/durak-svoi.git
cd durak-svoi
git config core.sshCommand "ssh -i ~/.ssh/durak_deploy"
```

## 4. Конфигурация
```bash
cp deploy/env.production.example .env
sed -i "s/^SESSION_SECRET=.*/SESSION_SECRET=$(openssl rand -hex 32)/" .env
sed -i "s/^POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=$(openssl rand -hex 16)/" .env
nano .env    # DOMAIN, TELEGRAM_BOT_TOKEN, BOT_USERNAME (без @), MINIAPP_SHORT_NAME
chmod 600 .env
```

## 5. Запуск
```bash
docker compose up -d --build
docker compose ps                     # db healthy, app и caddy up
docker compose logs -f app            # ждём "server listening"
curl https://durak.example.ru/api/health   # {"ok":true,"db":true,...}
```
Сертификат Caddy получает сам за 10–60 с после старта (порты 80/443 должны быть открыты, DNS — указывать на сервер).

## 6. Проверка
1. Откройте `https://t.me/<бот>/play` в Telegram на телефоне → меню с вашим именем.
2. Практика до итогов.
3. «Играть с друзьями» → «Пригласить по ссылке» → отправить другу → он попадает сразу в лобби.
4. Партия вдвоём, чат с открытой клавиатурой, сворачивание Telegram на 30 с и возврат.
5. `docker compose restart app` посреди партии → игра продолжается.
6. Пройти `docs/RELEASE_CHECKLIST.md` на Android и iOS.

## Обслуживание
```bash
git pull && docker compose up -d --build                     # обновление
docker compose logs --tail=200 app                           # логи (JSON, без токенов и чата)
docker compose exec db pg_dump -U durak durak | gzip > backup_$(date +%F).sql.gz   # бэкап
gunzip -c backup.sql.gz | docker compose exec -T db psql -U durak durak            # восстановление
```

## Если что-то не так
| Симптом | Причина |
|---|---|
| В Telegram «Откройте приложение через Telegram-бота» / ошибка авторизации | неверный `TELEGRAM_BOT_TOKEN` или приложение открыто не через бота |
| `INITDATA_EXPIRED` | часы сервера сбиты — `timedatectl set-ntp true` |
| Caddy не получает сертификат | DNS не указывает на сервер или закрыты 80/443 |
| Ссылка-приглашение ведёт не туда | проверьте `BOT_USERNAME` и `MINIAPP_SHORT_NAME` |
| «Нет соединения» в игре | прокси без WebSocket (в нашем Caddy уже настроено) |
