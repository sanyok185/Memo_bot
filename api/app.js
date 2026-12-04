// API для міні-застосунку в Telegram: список, додавання, зміна й видалення нагадувань.
const {
  verifyInitData, isAllowed, addReminder, getReminder, updateReminder, listReminders, removeReminder,
} = require('./_reminders');

const cleanText = (t) => String(t || '').trim().slice(0, 1000);

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).end();
  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch (e) { body = {}; }
  }
  body = body || {};

  const user = verifyInitData(body.initData);
  if (!user || !user.id) return res.status(401).json({ ok: false, error: 'Відкрий застосунок через бота в Telegram.' });
  const chatId = user.id; // в особистому чаті chat id збігається з id користувача
  if (!isAllowed(chatId)) return res.status(403).json({ ok: false, error: 'Цей бот приватний.' });

  const fail = (error, code = 400) => res.status(code).json({ ok: false, error });
  const due = Number(body.due);
  const text = cleanText(body.text);

  try {
    switch (body.action) {
      case 'list':
        break;
      case 'add': {
        if (!text) return fail('Напиши, про що нагадати.');
        if (!due || due <= Date.now()) return fail('Вибери час у майбутньому.');
        const who = [user.first_name, user.last_name].filter(Boolean).join(' ') || (user.username ? '@' + user.username : String(chatId));
        await addReminder(chatId, due, text, who);
        break;
      }
      case 'update': {
        const r = await getReminder(body.id);
        if (!r || r.chatId !== chatId) return fail('Цього нагадування вже немає.', 404);
        if (!text) return fail('Напиши, про що нагадати.');
        if (!due || due <= Date.now()) return fail('Вибери час у майбутньому.');
        await updateReminder({ ...r, text, due });
        break;
      }
      case 'delete': {
        await removeReminder(Number(body.id), chatId);
        break;
      }
      default:
        return fail('Невідома дія.');
    }
    const items = await listReminders(chatId);
    return res.status(200).json({ ok: true, items: items.map(({ id, due: d, text: t }) => ({ id, due: d, text: t })) });
  } catch (e) {
    console.error(e);
    return fail('Щось пішло не так. Спробуй ще раз.', 500);
  }
};
