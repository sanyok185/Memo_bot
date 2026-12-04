// Сюди Telegram надсилає повідомлення й натискання кнопок бота-нагадувача (вебхук).
const {
  parseFull: parse, repeatLabel, fmt, send, edit, tg, escapeHtml,
  addReminder, getReminder, updateReminder, listReminders, listAll, removeReminder,
  setPendingEdit, getPendingEdit, clearPendingEdit, isAllowed, isAdmin, redis, tomorrowAt, fromAi, wall,
} = require('./_reminders');
const { aiParse } = require('./_ai');

const HELP = [
  'Пиши як зазвичай, я сам знайду час:',
  '',
  '• <i>сьогодні в 18:30 купити хліб</i>',
  '• <i>завтра о 9 подзвонити мамі</i>',
  '• <i>в пʼятницю о 7 вечора кіно</i>',
  '• <i>25.12 о 10 привітати Олю</i>',
  '• <i>через 30 хв вимкнути духовку</i>',
  '',
  'Регулярні:',
  '• <i>щодня о 8 випити таблетки</i>',
  '• <i>по буднях о 7:30 зарядка</i>',
  '• <i>щопонеділка о 10 нарада</i>',
  '• <i>кожного 5 числа оплатити інтернет</i>',
  '',
  'Якщо вкажеш лише день, нагадаю о 9:00.',
  '',
  '/list — твої нагадування: натисни на будь-яке, щоб змінити чи видалити',
].join('\n');

let appUrl = '';
const appButton = () => (appUrl ? [[{ text: '📋 Відкрити нагадування', web_app: { url: appUrl } }]] : undefined);

const short = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

// ---------- Клавіатури ----------
const itemButtons = (id) => [[
  { text: '✏️ Змінити', callback_data: `edit:${id}` },
  { text: '🗑 Видалити', callback_data: `del:${id}` },
]];

const rep = (r) => (r.repeat ? `\n🔁 ${repeatLabel(r)}` : '');
const card = (r) => `⏰ <b>${fmt(r.due)}</b>\n${escapeHtml(r.text)}${rep(r)}`;

async function listView(chatId) {
  const items = await listReminders(chatId);
  if (!items.length) return { text: 'Нагадувань немає.', keyboard: [] };
  return {
    text: `Твої нагадування (${items.length}). Натисни, щоб змінити або видалити:`,
    keyboard: items.map((r) => [{ text: short(`${r.repeat ? '🔁 ' : ''}${fmt(r.due)} · ${r.text}`, 60), callback_data: `open:${r.id}` }]),
  };
}

// ---------- Повідомлення ----------
async function handleMessage(msg) {
  const chatId = msg.chat.id;
  const text = (msg.text || '').trim();
  if (!text) return;

  if (!isAllowed(chatId)) {
    if (text.startsWith('/start')) await send(chatId, `Цей бот приватний. Твій chat id: <code>${chatId}</code>`);
    return;
  }

  // Кнопка біля поля вводу одразу відкриває застосунок (ставимо саме для цього чату, щоб Telegram оновив її одразу)
  if (appUrl && (text.startsWith('/start') || !(await redis('GET', `rem:menu:${chatId}`)))) {
    const r = await tg('setChatMenuButton', {
      chat_id: chatId,
      menu_button: { type: 'web_app', text: 'Нагадування', web_app: { url: appUrl } },
    });
    if (r.ok) await redis('SET', `rem:menu:${chatId}`, appUrl);
  }

  const [cmd, arg] = text.split(/\s+/);
  const command = cmd.startsWith('/') ? cmd.split('@')[0].toLowerCase() : null;
  if (command) await clearPendingEdit(chatId);

  if (command === '/start' || command === '/help') {
    return send(chatId, `${HELP}\n\nЗручно змінювати й видаляти — в застосунку (кнопка нижче або «Нагадування» біля поля вводу).\n\nТвій chat id: <code>${chatId}</code>`, appButton());
  }

  if (command === '/cancel') return send(chatId, 'Гаразд, нічого не змінюю.');

  if (command === '/app') return send(chatId, 'Тут можна додавати, змінювати й видаляти нагадування:', appButton());

  if (command === '/list') {
    const v = await listView(chatId);
    return send(chatId, v.text, v.keyboard);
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
    if (!id) return send(chatId, 'Простіше так: /list і натисни на нагадування.');
    const ok = await removeReminder(id, isAdmin(chatId) ? undefined : chatId);
    return send(chatId, ok ? `🗑 Видалив нагадування №${id}.` : `Нагадування №${id} не знайдено.`);
  }

  if (command) return send(chatId, HELP);

  const now = Date.now();
  const result = parse(text, now);

  // Чекаємо на зміну після кнопки «Змінити»
  const editId = await getPendingEdit(chatId);
  if (editId) {
    await clearPendingEdit(chatId);
    const r = await getReminder(editId);
    if (!r || r.chatId !== chatId) return send(chatId, 'Цього нагадування вже немає (можливо, воно вже спрацювало).');
    if (result && result.error) return send(chatId, 'Такої дати чи часу не існує. Натисни «Змінити» ще раз.');
    if (result) {
      if (result.due <= now) return send(chatId, 'Цей час уже минув. Натисни «Змінити» ще раз.');
      r.due = result.due;
      if (result.text) r.text = result.text.slice(0, 1000);
      if (result.repeat) { r.repeat = result.repeat; r.rd = result.rd; }
    } else {
      r.text = text.slice(0, 1000); // час не вказано — міняємо лише текст
    }
    await updateReminder(r);
    return send(chatId, `✅ Змінив. Нагадаю ${fmt(r.due)}:\n${escapeHtml(r.text)}${rep(r)}`, itemButtons(r.id));
  }

  const from = msg.from || {};
  const who = [from.first_name, from.last_name].filter(Boolean).join(' ') || (from.username ? '@' + from.username : String(chatId));

  // Спершу пробуємо ШІ (якщо підключено), він краще розуміє вільний текст
  const ai = await aiParse(text, wall(now));
  if (ai) {
    const items = ai.reminders.map((x) => fromAi(x, now)).filter(Boolean);
    if (items.length) {
      for (const it of items) {
        const id = await addReminder(chatId, it.due, it.text, who, it.repeat, it.rd);
        const first = it.repeat ? `✅ Перший раз ${fmt(it.due)}` : `✅ Нагадаю ${fmt(it.due)}`;
        await send(chatId, `${first}:\n${escapeHtml(it.text)}${rep(it)}`, itemButtons(id));
      }
      return;
    }
    if (ai.reminders.length) return send(chatId, 'Цей час уже минув. Напиши, коли нагадати, наприклад: <i>завтра о 10 …</i>');
    if (ai.clarify && !result) return send(chatId, `🤔 ${escapeHtml(ai.clarify)}\n\nНапиши ще раз разом із часом, наприклад: <i>завтра о 10 …</i>`);
  }

  if (!result) return send(chatId, `Не зрозумів, коли нагадати 🤔\n\n${HELP}`);
  if (result.error) return send(chatId, 'Такої дати чи часу не існує. Перевір, будь ласка.');
  if (!result.text) return send(chatId, 'А про що нагадати? Допиши текст після часу.');
  if (result.due <= now) return send(chatId, 'Цей час уже минув.');

  const id = await addReminder(chatId, result.due, result.text.slice(0, 1000), who, result.repeat, result.rd);
  const first = result.repeat ? `✅ Перший раз ${fmt(result.due)}` : `✅ Нагадаю ${fmt(result.due)}`;
  return send(chatId, `${first}:\n${escapeHtml(result.text)}${rep(result)}`, itemButtons(id));
}

// ---------- Кнопки ----------
async function handleCallback(q) {
  const chatId = q.message && q.message.chat.id;
  const messageId = q.message && q.message.message_id;
  const [action, rawId] = String(q.data || '').split(':');
  const answer = (text) => tg('answerCallbackQuery', { callback_query_id: q.id, ...(text ? { text } : {}) });
  if (!chatId || !isAllowed(chatId)) return answer();

  if (action === 'list') {
    const v = await listView(chatId);
    await edit(chatId, messageId, v.text, v.keyboard);
    return answer();
  }

  const r = await getReminder(rawId);
  if (!r || r.chatId !== chatId) {
    await answer('Цього нагадування вже немає');
    const v = await listView(chatId);
    return edit(chatId, messageId, v.text, v.keyboard);
  }

  if (action === 'done') {
    if (r.repeat) {
      await edit(chatId, messageId, `✅ <s>${escapeHtml(r.text)}</s>\nВиконано\n\n🔁 ${repeatLabel(r)} · наступне ${fmt(r.due)}`);
      return answer('Готово 👍');
    }
    await removeReminder(r.id, chatId);
    await edit(chatId, messageId, `✅ <s>${escapeHtml(r.text)}</s>\nВиконано`);
    return answer('Готово 👍');
  }

  if (action === 'snz') {
    const how = String(q.data).split(':')[2];
    const due = how === 'tm' ? tomorrowAt(9) : Date.now() + Number(how) * 60e3;
    if (!due || due <= Date.now()) return answer();
    if (r.repeat) {
      // регулярне не зсуваємо: створюємо разове нагадування-копію
      const copyId = await addReminder(chatId, due, r.text, r.who);
      await edit(chatId, messageId, `⏰ ${escapeHtml(r.text)}\n\n💤 Відкладено до <b>${fmt(due)}</b>\n🔁 Розклад не змінився`, itemButtons(copyId));
      return answer(`Нагадаю ${fmt(due)}`);
    }
    await updateReminder({ ...r, due });
    await edit(chatId, messageId, `⏰ ${escapeHtml(r.text)}\n\n💤 Відкладено до <b>${fmt(due)}</b>`, itemButtons(r.id));
    return answer(`Нагадаю ${fmt(due)}`);
  }

  if (action === 'open') {
    await edit(chatId, messageId, card(r), [...itemButtons(r.id), [{ text: '⬅️ До списку', callback_data: 'list' }]]);
    return answer();
  }

  if (action === 'del') {
    await removeReminder(r.id, chatId);
    await edit(chatId, messageId, `🗑 Видалено:\n<s>${escapeHtml(r.text)}</s>`, [[{ text: '📋 Мої нагадування', callback_data: 'list' }]]);
    return answer('Видалено');
  }

  if (action === 'edit') {
    await setPendingEdit(chatId, r.id);
    await answer();
    return send(
      chatId,
      `✏️ Змінюємо:\n${card(r)}\n\nНапиши новий варіант:\n• <i>завтра о 10</i> — лише час\n• <i>купити 2 банани</i> — лише текст\n• <i>о 18:00 купити хліб</i> — і час, і текст\n\n/cancel — скасувати`
    );
  }

  return answer();
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).end();
  // Telegram додає цей заголовок до кожного запиту, тож чужі запити сюди не пройдуть
  if (req.headers['x-telegram-bot-api-secret-token'] !== process.env.REMINDER_SECRET) return res.status(401).end();
  appUrl = `https://${req.headers.host}/app/`;

  let update = req.body;
  if (typeof update === 'string') {
    try { update = JSON.parse(update); } catch (e) { update = {}; }
  }
  try {
    if (update && update.message) await handleMessage(update.message);
    else if (update && update.callback_query) await handleCallback(update.callback_query);
  } catch (e) {
    console.error(e);
  }
  // Завжди відповідаємо 200, інакше Telegram повторюватиме те саме повідомлення
  return res.status(200).json({ ok: true });
};
