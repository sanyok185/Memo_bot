# Memo bot — бот-нагадувач у Telegram

Пишеш боту звичайною мовою: `сьогодні в 18:30 купити хліб`, `завтра о 9 подзвонити мамі`, `в пʼятницю о 7 вечора кіно`, `25.12 о 10 привітати Олю`, `через 30 хв вимкнути духовку`, і він нагадує в потрібний час.
Команда `/list` показує всі нагадування, `/del 3` видаляє №3.

Бот працює безкоштовно на Vercel:
- `api/reminder-bot.js` приймає повідомлення з Telegram;
- `api/reminder-cron.js` щохвилини надсилає нагадування, час яких настав (його запускає cron-job.org);
- `api/_reminders.js` містить спільний код;
- нагадування зберігаються в базі Upstash Redis.

## Змінні середовища у Vercel

| Назва | Що це |
|---|---|
| `REMINDER_BOT_TOKEN` | токен від @BotFather |
| `REMINDER_SECRET` | довгий пароль лише з латинських літер і цифр |
| `KV_REST_API_URL`, `KV_REST_API_TOKEN` | додаються самі, коли підключаєш Upstash у Vercel → Storage |
| `ALLOWED_CHAT_IDS` | твій chat id, щоб ботом не користувався ніхто інший |
| `BOT_TZ` | необов'язково, за замовчуванням `Europe/Kyiv` |

Підключити бота до Telegram (один раз): `https://АДРЕСА/api/reminder-cron?key=REMINDER_SECRET&setup=1`
Адреса для cron-job.org (щохвилини): `https://АДРЕСА/api/reminder-cron?key=REMINDER_SECRET`
