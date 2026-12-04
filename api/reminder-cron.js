// Цю адресу щохвилини відкриває cron-job.org: функція надсилає нагадування, час яких настав.
// Ця ж адреса з ?setup=1 один раз підключає бота до Telegram (вебхук).
const { fireDue, tg } = require('./_reminders');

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
        { command: 'cancel', description: 'Скасувати зміну' },
        { command: 'help', description: 'Як писати нагадування' },
        { command: 'all', description: 'Нагадування всіх (для власника)' },
      ],
    });
    const menu = await tg('setChatMenuButton', {
      menu_button: { type: 'web_app', text: 'Нагадування', web_app: { url: `https://${req.headers.host}/app/` } },
    });
    return res.status(200).json({ webhook: url, telegram: r, menuButton: menu.ok });
  }

  try {
    const sent = await fireDue(Date.now());
    return res.status(200).json({ ok: true, sent });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ ok: false, error: String(e.message || e) });
  }
};
