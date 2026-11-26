# Запуск в Telegram: GitHub + Cloudflare Tunnel

Схема: Telegram → `https://durak.<ваш-домен>` (Cloudflare, HTTPS) → Tunnel → сервер с Docker (app + PostgreSQL).
Порты на сервере открывать не нужно. Cloudflare не исполняет сам сервер игры — нужен VPS (или любой
постоянно включённый Linux-компьютер с Docker).

## 1. Домен в Cloudflare
Домен должен быть добавлен в Cloudflare (Add a domain → смена NS у регистратора) и иметь статус **Active**.

## 2. Бот (BotFather)
1. `/newbot` → имя → username на `bot` → сохранить **токен** (только в `.env` на сервере).
2. Пункт 6 после запуска: `/newapp` → бот → название, описание, картинка 640×360 →
   Web App URL `https://durak.<ваш-домен>/` → short name `play`.

## 3. Tunnel в Cloudflare
1. dash.cloudflare.com → **Networking → Tunnels → Create Tunnel**, имя `durak`.
2. Скопировать **токен** туннеля (строка после `--token` в команде запуска).
3. Туннель → **Routes → Add route → Published application**:
   - Hostname: subdomain `durak`, domain — ваш домен
   - Service: `HTTP`, URL `app:8080`
   - Сохранить. DNS-запись Cloudflare создаст сам. WebSocket работает по умолчанию.

## 4. Сервер
```bash
ssh root@<IP>
curl -fsSL https://get.docker.com | sh
ssh-keygen -t ed25519 -N "" -f ~/.ssh/durak_deploy && cat ~/.ssh/durak_deploy.pub
```
GitHub → `durak-svoi` → Settings → Deploy keys → Add deploy key (вставить ключ, без write access).
```bash
GIT_SSH_COMMAND="ssh -i ~/.ssh/durak_deploy -o StrictHostKeyChecking=accept-new" \
  git clone git@github.com:estepanov-blip/durak-svoi.git
cd durak-svoi && git config core.sshCommand "ssh -i ~/.ssh/durak_deploy"
cp deploy/env.cloudflare.example .env
sed -i "s/^SESSION_SECRET=.*/SESSION_SECRET=$(openssl rand -hex 32)/" .env
sed -i "s/^POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=$(openssl rand -hex 16)/" .env
nano .env    # CLOUDFLARE_TUNNEL_TOKEN, TELEGRAM_BOT_TOKEN, BOT_USERNAME (без @)
chmod 600 .env
```

## 5. Запуск
```bash
docker compose -f docker-compose.cloudflare.yml up -d --build
docker compose -f docker-compose.cloudflare.yml logs -f app cloudflared
curl https://durak.<ваш-домен>/api/health      # {"ok":true,"db":true,...}
```
В Cloudflare туннель должен стать **Healthy**.

## 6. Mini App и проверка
`/newapp` из шага 2 (если ещё не сделали) → открыть `https://t.me/<бот>/play` на телефоне →
практика → приглашение другу → партия вдвоём → чат → свернуть Telegram на 30 с и вернуться.

## Обслуживание
```bash
alias dc="docker compose -f docker-compose.cloudflare.yml"
git pull && dc up -d --build                                             # обновление
dc exec db pg_dump -U durak durak | gzip > backup_$(date +%F).sql.gz     # бэкап
```

## Проблемы
| Симптом | Что проверить |
|---|---|
| 502 / 1033 на домене | туннель не Healthy, или Service в route не `http://app:8080` |
| Ошибка авторизации в Telegram | `TELEGRAM_BOT_TOKEN`; открывать через бота, не через браузер |
| `INITDATA_EXPIRED` | время сервера: `timedatectl set-ntp true` |
| Приглашение ведёт не туда | `BOT_USERNAME`, `MINIAPP_SHORT_NAME` |
| Игра открывается, но «Нет соединения» | в Cloudflare → Network → WebSockets включены |
