// Сюди Telegram надсилає повідомлення, які ти пишеш боту-нагадувачу (вебхук).
const { parse, fmt, send, escapeHtml, addReminder, listReminders, listAll, removeReminder, isAllowed, isAdmin } = require('./_reminders');

const HELP = [
  'Пиши як зазвичай, я сам знайду час:',
  '',
  '• <i>сьогодні в 18:30 купити хліб</i>',
  '• <i>завтра о 9 подзвонити мамі</i>',
  '• <i>в пʼятницю о 7 вечора кіно</i>',
  '• <i>25.12 о 10 привітати Олю</i>',
  '• <i>через 30 хв вимкнути духовку</i>',
  '',
  'Якщо вкажеш лише день, нагадаю о 9:00.',
  '',
  '/list — усі нагадування',
  '/del 3 — видалити нагадування №3',
].join('\n');

async function handle(msg) {
  const chatId = msg.chat.id;
  const text = (msg.text || '').trim();
  if (!text) return;

  if (!isAllowed(chatId)) {
    if (text.startsWith('/start')) await send(chatId, `Цей бот приватний. Твій chat id: <code>${chatId}</code>`);
    return;
  }

  const [cmd, arg] = text.split(/\s+/);
  const command = cmd.startsWith('/') ? cmd.split('@')[0].toLowerCase() : null;

  if (command === '/start' || command === '/help') {
    return send(chatId, `${HELP}\n\nТвій chat id: <code>${chatId}</code>`);
  }

  if (command === '/list') {
    const items = await listReminders(chatId);
    if (!items.length) return send(chatId, 'Нагадувань немає.');
    return send(chatId, items.map((r) => `№${r.id} · ${fmt(r.due)} — ${escapeHtml(r.text)}`).join('\n'));
  }

  if (command === '/all') {
    if (!isAdmin(chatId)) return send(chatId, 'Ця команда лише для власника бота.');
    const items = await listAll();
    if (!items.length) return send(chatId, 'Нагадувань немає ні в кого.');
    const lines = items.map(
      (r) => `№${r.id} · ${fmt(r.due)} · <b>${escapeHtml(r.who || r.chatId)}</b> — ${escapeHtml(r.text)}`
    );
    // Telegram приймає до 4096 символів в одному повідомленні
    let chunk = `Усі нагадування (${items.length}):`;
    for (const line of lines) {
      if (chunk.length + line.length > 3900) { await send(chatId, chunk); chunk = ''; }
      chunk += (chunk ? '\n' : '') + line;
    }
    return send(chatId, chunk);
  }

  if (command === '/del') {
    const id = Number((arg || '').replace('№', ''));
    if (!id) return send(chatId, 'Напиши номер: /del 3 (номери є в /list)');
    const ok = await removeReminder(id, chatId);
    return send(chatId, ok ? `🗑 Видалив нагадування №${id}.` : `Нагадування №${id} не знайдено.`);
  }

  if (command) return send(chatId, HELP);

  const now = Date.now();
  const result = parse(text, now);
  if (!result) return send(chatId, `Не зрозумів, коли нагадати 🤔\n\n${HELP}`);
  if (result.error) return send(chatId, 'Такої дати чи часу не існує. Перевір, будь ласка.');
  if (!result.text) return send(chatId, 'А про що нагадати? Допиши текст після часу.');
  if (result.due <= now) return send(chatId, 'Цей час уже минув.');

  const from = msg.from || {};
  const who = [from.first_name, from.last_name].filter(Boolean).join(' ') || (from.username ? '@' + from.username : String(chatId));
  await addReminder(chatId, result.due, result.text.slice(0, 1000), who);
  return send(chatId, `✅ Нагадаю ${fmt(result.due)}:\n${escapeHtml(result.text)}`);
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).end();
  // Telegram додає цей заголовок до кожного запиту, тож чужі запити сюди не пройдуть
  if (req.headers['x-telegram-bot-api-secret-token'] !== process.env.REMINDER_SECRET) return res.status(401).end();

  let update = req.body;
  if (typeof update === 'string') {
    try { update = JSON.parse(update); } catch (e) { update = {}; }
  }
  try {
    if (update && update.message) await handle(update.message);
  } catch (e) {
    console.error(e);
  }
  // Завжди відповідаємо 200, інакше Telegram повторюватиме те саме повідомлення
  return res.status(200).json({ ok: true });
};
