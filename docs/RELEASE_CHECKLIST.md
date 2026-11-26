# Release checklist

## Cloudflare (см. DEPLOY.md)
- [ ] Workers & Pages → Import a repository → `durak-svoi`, Build `npm ci`, Deploy `npx wrangler deploy`
- [ ] Secrets: `TELEGRAM_BOT_TOKEN`, `SESSION_SECRET` (≥32), `BOT_USERNAME`, `MINIAPP_SHORT_NAME`
- [ ] `/api/health` → `"configured": true`
- [ ] `/api/auth/dev` → 404 (dev-вход выключен в production)
- [ ] Observability включён, в логах нет токенов и текста чата

## BotFather
- [ ] `/newbot` → токен (только в Secrets Cloudflare)
- [ ] `/newapp` → URL `https://durak-svoi.<поддомен>.workers.dev/`, short name `play`
- [ ] (опц.) Menu Button → тот же URL

## Smoke в реальном Telegram (обязательно для релиза)
- [ ] Android: запуск, авторизация, фото профиля, практика до итогов
- [ ] iOS: то же
- [ ] Приглашение через «Пригласить по ссылке» → друг открывает → сразу лобби
- [ ] Партия 2 человека до конца, чат с открытой клавиатурой (поле и «Ход» видимы), реакции
- [ ] Свернуть Telegram на 30 с во время хода → вернуться → рука и место на месте
- [ ] Кнопка «Назад» Telegram, подтверждение закрытия во время партии, safe areas (чёлка, home indicator)
- [ ] Новый деплой (push в main) во время партии → игроки переподключаются и продолжают
- [ ] 6 участников на маленьком экране

## Права и контент
- [ ] Портреты Маши/Меглина/Мэттью — кропы с концепта, узнаваемые образы: **заменить или лицензировать, получить согласие** до публичного релиза
- [ ] Логотип — растровый референс с фоном; нужен прозрачный мастер-файл
- [ ] Не публиковать прототип без проверки прав (SPEC)
