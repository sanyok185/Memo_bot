// Цю адресу щохвилини відкриває cron-job.org: функція надсилає нагадування, час яких настав.
// Ця ж адреса з ?setup=1 один раз підключає бота до Telegram (вебхук).
const { fireDue, tg, wall } = require('./_reminders');
const { aiParse } = require('./_ai');

module.exports = async (req, res) => {
  const secret = process.env.REMINDER_SECRET;
  if (!secret || req.query.key !== secret) return res.status(401).json({ ok: false });

  if (req.query.setup) {
    const url = `https://${req.headers.host}/api/reminder-bot`;
    const r = await tg('setWebhook', { url, secret_token: secret, allowed_updates: ['message', 'callback_query'] });
    await tg('setMyCommands', {
      commands: [
        { command: 'app', description: 'Відкрити застосунок' },
        { command: 'list', description: 'Усі нагадування' },
        { command: 'notes', description: 'Мої нотатки та ідеї' },
        { command: 'cancel', description: 'Скасувати зміну' },
        { command: 'help', description: 'Як писати нагадування' },
        { command: 'all', description: 'Нагадування всіх (для власника)' },
      ],
    });
    const menu = await tg('setChatMenuButton', {
      menu_button: { type: 'web_app', text: 'Відкрити Memo', web_app: { url: `https://${req.headers.host}/app/` } },
    });
    let ai = 'не підключено (немає GEMINI_API_KEY)';
    if (process.env.GEMINI_API_KEY) {
      const test = await aiParse('завтра о 9 подзвонити мамі', wall(Date.now()));
      ai = test && test.reminders.length ? `працює: «${test.reminders[0].text}»` : 'ключ є, але Gemini не відповів (дивись Logs у Vercel)';
    }
    return res.status(200).json({ webhook: url, telegram: r, menuButton: menu.ok, ai });
  }

  try {
    const sent = await fireDue(Date.now());
    return res.status(200).json({ ok: true, sent });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ ok: false, error: String(e.message || e) });
  }
};
