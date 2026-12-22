// Сюди Telegram надсилає повідомлення й натискання кнопок бота-нагадувача (вебхук).
const {
  bump, parseFull: parse, repeatLabel, fmt, when, send, edit, tg, escapeHtml,
  addReminder, getReminder, updateReminder, listReminders, listAll, removeReminder, completeReminder, listDone, reopenReminder,
  setPendingEdit, getPendingEdit, clearPendingEdit, isAllowed, isAdmin, redis, tomorrowAt, todayAt, fromAi, wall,
} = require('./_reminders');
const { aiParse, aiTranscribe } = require('./_ai');

// Голосове / аудіо / кружечок → текст через Gemini
async function voiceToText(msg) {
  const media = msg.voice || msg.audio || msg.video_note;
  if (!media) return null;
  if ((media.duration || 0) > 300) return { error: 'Голосове задовге: до 5 хвилин, будь ласка.' };
  if (!process.env.GEMINI_API_KEY) return { error: 'Голосові розумію лише з підключеним ШІ (GEMINI_API_KEY).' };
  const f = await tg('getFile', { file_id: media.file_id });
  if (!f.ok) return { error: 'Не вдалося завантажити голосове. Спробуй ще раз.' };
  const r = await fetch(`https://api.telegram.org/file/bot${process.env.REMINDER_BOT_TOKEN}/${f.result.file_path}`);
  if (!r.ok) return { error: 'Не вдалося завантажити голосове. Спробуй ще раз.' };
  const base64 = Buffer.from(await r.arrayBuffer()).toString('base64');
  const mime = msg.voice ? 'audio/ogg' : msg.video_note ? 'video/mp4' : media.mime_type || 'audio/mpeg';
  const text = await aiTranscribe(base64, mime);
  if (text === null) return { error: 'Не вдалося розпізнати голосове 😕 Напиши текстом або спробуй пізніше.' };
  if (!text) return { error: 'Нічого не почув 🙉 Спробуй ще раз.' };
  return { text };
}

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
  '📝 Без часу (<i>треба купити молоко</i>) — запишу як завдання.',
  '📨 Можна пересилати повідомлення від інших — теж збережу як завдання.',
  '🎙 Розумію й голосові (свої та переслані).',
  '',
  '💡 Нотатки: почни з <i>ідея:</i>, <i>думка:</i> чи <i>нотатка:</i> — збережу у «Нотатки».',
  '',
  '/list — нагадування й завдання: натисни на будь-яке, щоб змінити чи видалити',
].join('\n');

let appUrl = '';
const MENU_TEXT = 'Відкрити Memo';
const appButton = () => (appUrl ? [[{ text: '📋 Відкрити Memo', web_app: { url: appUrl } }]] : undefined);

const short = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

// ---------- Клавіатури ----------
const itemButtons = (id) => [[
  { text: '✏️ Змінити', callback_data: `edit:${id}` },
  { text: '🗑 Видалити', callback_data: `del:${id}` },
]];

// Завдання без часу: відмітити, призначити час, видалити
const taskButtons = (id) => [
  [{ text: '✅ Зроблено', callback_data: `done:${id}` }, { text: '⏰ Нагадати', callback_data: `when:${id}` }],
  [{ text: '✏️ Змінити', callback_data: `edit:${id}` }, { text: '🗑 Видалити', callback_data: `del:${id}` }],
];
const whenButtons = (id) => [
  [{ text: 'Сьогодні 18:00', callback_data: `snz:${id}:t18` }, { text: 'Завтра 9:00', callback_data: `snz:${id}:tm` }],
  [{ text: 'Через годину', callback_data: `snz:${id}:60` }, { text: '✏️ Свій час', callback_data: `edit:${id}` }],
  [{ text: '⬅️ Назад', callback_data: `open:${id}` }],
];
// Пункти списку (покупки тощо): кожен — кнопка, яка відмічає/знімає відмітку
const checkButtons = (r, id = r.id) => (r.items || []).map((it, i) => [{ text: short(`${it.d ? '✅' : '⬜️'} ${it.t}`, 60), callback_data: `chk:${id}:${i}` }]);
const noteButtons = (id) => [[
  { text: '📝 Зробити завданням', callback_data: `n2t:${id}` },
  { text: '🗑 Видалити', callback_data: `del:${id}` },
]];
const isNote = (r) => r.kind === 'note';
const buttonsFor = (r, id = r.id) => isNote(r) ? noteButtons(id) : [...checkButtons(r, id), ...(r.due ? itemButtons(id) : taskButtons(id))];

const rep = (r) => (r.repeat ? `\n🔁 ${repeatLabel(r)}` : '');
const fromLine = (r) => (r.from ? `\n👤 від ${escapeHtml(r.from)}` : '');
// Картка: жирний текст, нижче — коли, чи повторюється і від кого
const progress = (r) => (r.items && r.items.length ? ` (${r.items.filter((x) => x.d).length}/${r.items.length})` : '');
const listHint = (r) => (r.items && r.items.length ? '\n\n<i>Натискай на пункти, щоб відмітити:</i>' : '');
const card = (r, icon = '📌') =>
  isNote(r)
    ? `💡 ${escapeHtml(r.text)}`
    : r.due
    ? `${icon} <b>${escapeHtml(r.text)}</b>${progress(r)}\n🕒 ${when(r.due)}${rep(r)}${fromLine(r)}${listHint(r)}`
    : `📝 <b>${escapeHtml(r.text)}</b>${progress(r)}${fromLine(r)}${listHint(r)}`;

// Список із ШІ ({text, items}) або з тексту з рядками → запис
const toItems = (arr) => (arr || []).map((t) => String(t).trim()).filter(Boolean).slice(0, 25).map((t) => ({ t: capital(t).slice(0, 200), d: false }));
async function saveTask(chatId, task, who, extra = {}, moreButtons = () => []) {
  const data = { ...extra, ...(task.items && task.items.length ? { items: toItems(task.items) } : {}) };
  const id = await addReminder(chatId, null, task.text, who, null, null, data);
  const r = { id, text: task.text, due: null, ...data };
  await send(chatId, card(r), [...buttonsFor(r), ...moreButtons(id)]);
}

// ---------- Підписи для тих, хто пересилає («Dana …» → «Кохана 💎») ----------
const aliasKey = (chatId) => `rem:alias:${chatId}`;
const getAlias = (chatId, name) => redis('HGET', aliasKey(chatId), name);
async function setAlias(chatId, realName, alias) {
  await redis('HSET', aliasKey(chatId), realName, alias);
  // оновлюємо вже збережені записи
  const [items, done] = await Promise.all([listReminders(chatId), listDone(chatId)]);
  let n = 0;
  for (const r of [...items, ...done]) {
    if (r.from !== realName) continue;
    const { id, ...data } = r;
    await redis('SET', `rem:${id}`, JSON.stringify({ ...data, from: alias }), ...(data.done ? ['KEEPTTL'] : []));
    n++;
  }
  if (n) await bump(chatId);
  return n;
}
// Без ШІ: «Купити:\n- яйця\n- сирок» → назва + пункти
function splitList(text) {
  const lines = text.split(/\n+/).map((l) => l.replace(/^\s*(?:[-–—•*·▪️]|\d+[.)])\s*/u, '').trim()).filter(Boolean);
  if (lines.length < 3) return { text: capital(text), items: [] };
  const head = lines[0].replace(/:$/, '');
  return /:$/.test(lines[0]) || head.split(/\s+/).length <= 2
    ? { text: capital(head), items: lines.slice(1) }
    : { text: 'Список', items: lines };
}

// Хто переслав повідомлення (або null, якщо не переслане)
function forwardName(msg) {
  const o = msg.forward_origin;
  const name = (u) => [u.first_name, u.last_name].filter(Boolean).join(' ') || (u.username ? '@' + u.username : '');
  if (o) {
    if (o.sender_user) return name(o.sender_user);
    if (o.sender_user_name) return o.sender_user_name;
    if (o.sender_chat) return o.sender_chat.title;
    if (o.chat) return o.chat.title;
    return 'переслане';
  }
  if (msg.forward_from) return name(msg.forward_from);
  if (msg.forward_sender_name) return msg.forward_sender_name;
  if (msg.forward_from_chat) return msg.forward_from_chat.title;
  return null;
}

// Слова, що задають конкретний день чи повтор (тоді переслане може бути нагадуванням)
const VAGUE_EXCEPT = /(?<![\p{L}])(?:сьогодні|завтра|післязавтра|понеділ|вівтор|серед[уиа]|четвер|п['’ʼ]?ятниц|субот|неділ|через|щодня|щоранку|щовечора|щотижня|щомісяця|щороку|кожн|числа|січ|лют|берез|квіт|трав|черв|лип|серп|верес|жовт|листоп|груд)/iu;

const capital = (t) => t.trim().replace(/^\p{Ll}/u, (c) => c.toUpperCase()).slice(0, 1000);

async function listView(chatId) {
  const [items, done] = await Promise.all([listReminders(chatId), listDone(chatId)]);
  const doneBtn = done.length ? [[{ text: `✅ Виконані (${done.length})`, callback_data: 'donelist' }]] : [];
  if (!items.length) return { text: 'Поки нічого немає. Напиши, що й коли нагадати 🙂', keyboard: doneBtn };
  const notes = items.filter(isNote);
  const notesBtn = notes.length ? [[{ text: `💡 Нотатки (${notes.length})`, callback_data: 'notes' }]] : [];
  const rems = items.filter((r) => r.due), tasks = items.filter((r) => !r.due && !isNote(r));
  if (!rems.length && !tasks.length) return { text: 'Справ немає 🙂 Напиши, що й коли нагадати.', keyboard: [...notesBtn, ...doneBtn] };
  const parts = [];
  if (rems.length) parts.push(`⏰ Нагадування: ${rems.length}`);
  if (tasks.length) parts.push(`📝 Завдання: ${tasks.length}`);
  return {
    text: `${parts.join(' · ')}\nНатисни, щоб змінити, відмітити чи видалити:`,
    keyboard: [
      ...rems.map((r) => [{ text: short(r.off ? `⏸ вимкнено · ${r.text}` : `${r.repeat ? '🔁 ' : ''}${when(r.due)} · ${r.text}`, 60), callback_data: `open:${r.id}` }]),
      ...tasks.map((r) => [{ text: short(`📝 ${r.text}${progress(r)}`, 60), callback_data: `open:${r.id}` }]),
      ...notesBtn,
      ...doneBtn,
    ],
  };
}

// Нотатка: «ідея: …», «думка: …», «нотатка: …», 💡 …
const NOTE_RX = /^\s*(?:💡|📝)?\s*(?:нотатк[аи]|замітк[аи]|ідея|ідеї|думка|думки|note)\s*[:\-–—.]\s*/iu;
async function saveNote(chatId, text, who) {
  const t = capital(text).slice(0, 4000);
  const id = await addReminder(chatId, null, t, who, null, null, { kind: 'note' });
  return send(chatId, `💡 Нотатку збережено\n\n${escapeHtml(t)}`, noteButtons(id));
}

async function notesView(chatId) {
  const notes = (await listReminders(chatId)).filter(isNote).sort((a, b) => b.id - a.id).slice(0, 15);
  if (!notes.length) return { text: 'Нотаток поки немає. Напиши, наприклад: <i>ідея: …</i>', keyboard: [[{ text: '⬅️ До списку', callback_data: 'list' }]] };
  const body = notes.map((n) => `💡 ${escapeHtml(short(n.text, 300))}`).join('\n\n');
  return {
    text: `<b>Нотатки</b>\n\n${body}\n\nЗручніше читати й редагувати — в застосунку.`,
    keyboard: [...(appButton() || []), [{ text: '⬅️ До списку', callback_data: 'list' }]],
  };
}

// Не знайшли час — пропонуємо записати як завдання без часу
async function offerTask(chatId, text, intro) {
  await redis('SET', `rem:pending:${chatId}`, capital(text), 'EX', 900);
  return send(
    chatId,
    `${intro}\n\nМожу записати це як завдання без часу чи як нотатку, або напиши ще раз із часом, наприклад: <i>завтра о 10 …</i>\n\n/help — приклади`,
    [[{ text: '📝 Як завдання', callback_data: 'savetask:0' }, { text: '💡 Як нотатку', callback_data: 'savenote:0' }]]
  );
}

// ---------- Повідомлення ----------
async function handleMessage(msg) {
  const chatId = msg.chat.id;
  let text = (msg.text || msg.caption || '').trim();
  const isVoice = !text && !!(msg.voice || msg.audio || msg.video_note);
  if (!text && !isVoice) return;
  const fwd = forwardName(msg);

  if (!isAllowed(chatId)) {
    if (text.startsWith('/start')) await send(chatId, `Цей бот приватний. Твій chat id: <code>${chatId}</code>`);
    return;
  }

  if (isVoice) {
    tg('sendChatAction', { chat_id: chatId, action: 'typing' }).catch(() => {});
    const v = await voiceToText(msg);
    if (v.error) return send(chatId, v.error);
    text = v.text;
    await send(chatId, `🎙 <i>${escapeHtml(text)}</i>`);
  }

  // Кнопка біля поля вводу одразу відкриває застосунок (ставимо саме для цього чату, щоб Telegram оновив її одразу)
  if (appUrl && (text.startsWith('/start') || (await redis('GET', `rem:menu:${chatId}`)) !== `${appUrl}|${MENU_TEXT}`)) {
    const r = await tg('setChatMenuButton', {
      chat_id: chatId,
      menu_button: { type: 'web_app', text: MENU_TEXT, web_app: { url: appUrl } },
    });
    if (r.ok) await redis('SET', `rem:menu:${chatId}`, `${appUrl}|${MENU_TEXT}`);
  }

  const [cmd, arg] = text.split(/\s+/);
  const command = !fwd && !isVoice && cmd.startsWith('/') ? cmd.split('@')[0].toLowerCase() : null;
  if (command) { await clearPendingEdit(chatId); await redis('DEL', `rem:aliasfor:${chatId}`); }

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
      (r) => `<b>${escapeHtml(r.who || r.chatId)}</b> · ${when(r.due)}${r.repeat ? ' 🔁' : ''}\n${escapeHtml(r.text)}`
    );
    // Telegram приймає до 4096 символів в одному повідомленні
    let chunk = `Усі нагадування (${items.length}):`;
    for (const line of lines) {
      if (chunk.length + line.length > 3900) { await send(chatId, chunk); chunk = ''; }
      chunk += (chunk ? '\n\n' : '') + line;
    }
    return send(chatId, chunk);
  }

  if (command === '/del') {
    const id = Number((arg || '').replace('№', ''));
    if (!id) return send(chatId, 'Простіше так: /list і натисни на нагадування.');
    const ok = await removeReminder(id, isAdmin(chatId) ? undefined : chatId);
    return send(chatId, ok ? `🗑 Видалив нагадування №${id}.` : `Нагадування №${id} не знайдено.`);
  }

  const from = msg.from || {};
  const who = [from.first_name, from.last_name].filter(Boolean).join(' ') || (from.username ? '@' + from.username : String(chatId));

  // Нотатки: /note текст або «ідея: …»
  if (command === '/note' || command === '/notes') {
    const body = text.replace(/^\/\S+\s*/, '').trim();
    if (body) return saveNote(chatId, body, who);
    const v = await notesView(chatId);
    return send(chatId, v.text, v.keyboard);
  }
  if (!fwd && NOTE_RX.test(text) && text.replace(NOTE_RX, '').trim()) {
    await clearPendingEdit(chatId);
    return saveNote(chatId, text.replace(NOTE_RX, ''), who);
  }

  if (command) return send(chatId, HELP);

  const now = Date.now();
  const result = parse(text, now);


  // Переслане повідомлення (наприклад, від дружини) → завдання або нагадування «від неї»
  if (fwd) {
    await clearPendingEdit(chatId);
    const alias = await getAlias(chatId, fwd);
    const extra = { from: alias || fwd };
    // Поки підпису немає — пропонуємо його задати
    const aliasBtn = (id) => (alias ? [] : [[{ text: `🏷 Підписувати «${short(fwd, 30)}» інакше`, callback_data: `alias:${id}` }]]);
    const ai = await aiParse(text, wall(now), extra.from);
    // Без точного часу чи дати («ввечері», «зранку») переслане — це завдання, а не нагадування
    const vague = !/\d/.test(text) && !VAGUE_EXCEPT.test(text);
    if (ai && vague) {
      ai.tasks.push(...ai.reminders.map((x) => ({ text: x.text, items: [] })));
      ai.reminders = [];
    }
    let created = 0;
    if (ai) {
      for (const it of ai.reminders.map((x) => fromAi(x, now)).filter(Boolean)) {
        const id = await addReminder(chatId, it.due, it.text, who, it.repeat, it.rd, extra);
        await send(chatId, card({ ...it, ...extra }, '✅'), [...itemButtons(id), ...aliasBtn(id)]); created++;
      }
      for (const t of ai.tasks) { await saveTask(chatId, t, who, extra, aliasBtn); created++; }
    }
    if (created) return;
    if (result && !result.error && result.text && vague) return saveTask(chatId, { text: result.text }, who, extra, aliasBtn);
    if (result && !result.error && result.text && result.due > now) {
      const id = await addReminder(chatId, result.due, result.text, who, result.repeat, result.rd, extra);
      return send(chatId, card({ ...result, ...extra }, '✅'), [...itemButtons(id), ...aliasBtn(id)]);
    }
    return saveTask(chatId, splitList(text), who, extra, aliasBtn);
  }

  // Чекаємо на підпис після кнопки «Підписувати інакше»
  const aliasFor = await redis('GET', `rem:aliasfor:${chatId}`);
  if (aliasFor) {
    await redis('DEL', `rem:aliasfor:${chatId}`);
    const alias = text.trim().slice(0, 40);
    const n = await setAlias(chatId, aliasFor, alias);
    return send(chatId, `🏷 Готово! Тепер «${escapeHtml(aliasFor)}» — це <b>${escapeHtml(alias)}</b>.${n ? `\nОновив уже збережені: ${n}.` : ''}`);
  }

  // Чекаємо на зміну після кнопки «Змінити»
  const editId = await getPendingEdit(chatId);
  if (editId) {
    await clearPendingEdit(chatId);
    const r = await getReminder(editId);
    if (!r || r.chatId !== chatId) return send(chatId, 'Цього нагадування вже немає (можливо, воно вже спрацювало).');
    if (isNote(r)) {
      r.text = text.slice(0, 4000);
      await updateReminder(r);
      return send(chatId, `✏️ Змінено\n\n${card(r)}`, buttonsFor(r));
    }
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
    return send(chatId, `✏️ Змінено\n\n${card(r, '✅')}`, buttonsFor(r));
  }

  // Спершу пробуємо ШІ (якщо підключено), він краще розуміє вільний текст
  const ai = await aiParse(text, wall(now));
  if (ai) {
    const items = ai.reminders.map((x) => fromAi(x, now)).filter(Boolean);
    if (items.length) {
      for (const it of items) {
        const id = await addReminder(chatId, it.due, it.text, who, it.repeat, it.rd);
        await send(chatId, card(it, '✅'), itemButtons(id));
      }
    }
    if (ai.notes && ai.notes.length && !items.length && !ai.reminders.length && !ai.tasks.length) {
      for (const n of ai.notes) await saveNote(chatId, n, who);
      return;
    }
    if (ai.tasks.length && !items.length && !ai.reminders.length) {
      for (const t of ai.tasks) await saveTask(chatId, t, who);
      return;
    }
    if (items.length) return;
    if (ai.reminders.length) return send(chatId, 'Цей час уже минув. Напиши, коли нагадати, наприклад: <i>завтра о 10 …</i>');
    if (ai.clarify && !result) return offerTask(chatId, text, `🤔 ${escapeHtml(ai.clarify)}`);
  }

  if (!result) return offerTask(chatId, text, 'Не зрозумів, коли нагадати 🤔');
  if (result.error) return send(chatId, 'Такої дати чи часу не існує. Перевір, будь ласка.');
  if (!result.text) return send(chatId, 'А про що нагадати? Допиши текст після часу.');
  if (result.due <= now) return send(chatId, 'Цей час уже минув.');

  const id = await addReminder(chatId, result.due, result.text.slice(0, 1000), who, result.repeat, result.rd);
  return send(chatId, card(result, '✅'), itemButtons(id));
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

  if (action === 'donelist') {
    const done = await listDone(chatId, 20);
    if (!done.length) {
      const v = await listView(chatId);
      await edit(chatId, messageId, v.text, v.keyboard);
      return answer('Виконаних поки немає');
    }
    const lines = done.map((r) => `✅ <s>${escapeHtml(short(r.text, 80))}</s>${r.from ? ` · від ${escapeHtml(r.from)}` : ''}\n      <i>виконано ${when(r.done).replace(/ о .*/, '')}</i>`);
    await edit(chatId, messageId, `<b>Виконані</b> (зберігаються 30 днів)\n\n${lines.join('\n')}\n\nНатисни, щоб повернути в список:`, [
      ...done.map((r) => [{ text: short(`↩️ ${r.text}`, 60), callback_data: `undo:${r.id}` }]),
      [{ text: '⬅️ До списку', callback_data: 'list' }],
    ]);
    return answer();
  }

  if (action === 'undo') {
    const r = await reopenReminder(Number(rawId), chatId);
    if (!r) return answer('Цього вже немає');
    await edit(chatId, messageId, card(r, r.due ? '⏰' : '📝'), [...buttonsFor(r), [{ text: '📋 Мій список', callback_data: 'list' }]]);
    return answer('Повернув у список ↩️');
  }

  if (action === 'notes') {
    const v = await notesView(chatId);
    await edit(chatId, messageId, v.text, v.keyboard);
    return answer();
  }

  if (action === 'savenote') {
    const t = await redis('GET', `rem:pending:${chatId}`);
    if (!t) return answer('Не знайшов текст, напиши ще раз');
    await redis('DEL', `rem:pending:${chatId}`);
    const from = q.from || {};
    const id = await addReminder(chatId, null, t, from.first_name || String(chatId), null, null, { kind: 'note' });
    await edit(chatId, messageId, `💡 Нотатку збережено\n\n${escapeHtml(t)}`, noteButtons(id));
    return answer('Збережено 💡');
  }

  if (action === 'savetask') {
    const t = await redis('GET', `rem:pending:${chatId}`);
    if (!t) return answer('Не знайшов текст, напиши ще раз');
    await redis('DEL', `rem:pending:${chatId}`);
    const from = q.from || {};
    const id = await addReminder(chatId, null, t, from.first_name || String(chatId));
    await edit(chatId, messageId, card({ text: t, due: null }), taskButtons(id));
    return answer('Записав 📝');
  }

  const r = await getReminder(rawId);
  if (!r || r.chatId !== chatId) {
    await answer('Цього нагадування вже немає');
    const v = await listView(chatId);
    return edit(chatId, messageId, v.text, v.keyboard);
  }

  if (action === 'done') {
    if (r.repeat) {
      await edit(chatId, messageId, `✅ <s>${escapeHtml(r.text)}</s>\nЗроблено 👍\n\n🔁 ${repeatLabel(r)} · наступне ${when(r.due)}`);
      return answer('Готово 👍');
    }
    if (!r.done) await completeReminder(r);
    await edit(chatId, messageId, `✅ <s>${escapeHtml(r.text)}</s>\nЗроблено 👍`, [[
      { text: '↩️ Повернути', callback_data: `undo:${r.id}` },
      { text: '📋 Мій список', callback_data: 'list' },
    ]]);
    return answer('Готово 👍');
  }

  if (action === 'alias') {
    if (!r.from) return answer();
    await clearPendingEdit(chatId);
    await redis('SET', `rem:aliasfor:${chatId}`, r.from, 'EX', 900);
    await answer();
    return send(chatId, `Як підписувати «${escapeHtml(r.from)}»? Напиши, наприклад: <i>Кохана 💎</i>\n\n/cancel — скасувати`);
  }

  if (action === 'n2t') {
    const { kind, ...rest } = r;
    const task = { ...rest, due: null, text: capital(r.text.split('\n')[0]).slice(0, 1000) };
    await updateReminder(task);
    await edit(chatId, messageId, card(task), buttonsFor(task));
    return answer('Тепер це завдання 📝');
  }

  if (action === 'chk') {
    const i = Number(String(q.data).split(':')[2]);
    if (!r.items || !r.items[i]) return answer();
    r.items[i].d = !r.items[i].d;
    if (r.items.every((x) => x.d) && !r.due) {
      // усе відмічено — завдання виконане
      await completeReminder(r);
      await edit(chatId, messageId, `✅ <s>${escapeHtml(r.text)}</s>${progress(r)}${fromLine(r)}\nУсе зроблено 👍`, [[
        { text: '↩️ Повернути', callback_data: `undo:${r.id}` },
        { text: '📋 Мій список', callback_data: 'list' },
      ]]);
      return answer('Усе зроблено 🎉');
    }
    await updateReminder(r);
    await edit(chatId, messageId, card(r, '⏰'), buttonsFor(r));
    return answer(r.items[i].d ? `✅ ${short(r.items[i].t, 40)}` : 'Знято відмітку');
  }

  if (action === 'when') {
    await edit(chatId, messageId, `${card(r)}\n\nКоли нагадати?`, whenButtons(r.id));
    return answer();
  }

  if (action === 'snz') {
    const how = String(q.data).split(':')[2];
    const due = how === 'tm' ? tomorrowAt(9) : how === 't18' ? todayAt(18) : Date.now() + Number(how) * 60e3;
    if (!r.due) {
      // завдання без часу отримує час і стає нагадуванням
      const upd = { ...r, due };
      await updateReminder(upd);
      await edit(chatId, messageId, card(upd, '⏰'), buttonsFor(upd));
      return answer(`Нагадаю ${when(due)}`);
    }
    if (!due || due <= Date.now()) return answer();
    if (r.repeat) {
      // регулярне не зсуваємо: створюємо разове нагадування-копію
      const copyId = await addReminder(chatId, due, r.text, r.who);
      await edit(chatId, messageId, `💤 <b>${escapeHtml(r.text)}</b>\nНагадаю ще раз ${when(due)}\n\n🔁 Розклад не змінився`, itemButtons(copyId));
      return answer(`Нагадаю ${when(due)}`);
    }
    await updateReminder({ ...r, due });
    await edit(chatId, messageId, `💤 <b>${escapeHtml(r.text)}</b>\nНагадаю ще раз ${when(due)}`, itemButtons(r.id));
    return answer(`Нагадаю ${when(due)}`);
  }

  if (action === 'open') {
    await edit(chatId, messageId, card(r), [...buttonsFor(r), [{ text: '⬅️ До списку', callback_data: 'list' }]]);
    return answer();
  }

  if (action === 'del') {
    await removeReminder(r.id, chatId);
    await edit(chatId, messageId, `🗑 Видалено:\n<s>${escapeHtml(r.text)}</s>`, [[{ text: '📋 Мій список', callback_data: 'list' }]]);
    return answer('Видалено');
  }

  if (action === 'edit') {
    await redis('DEL', `rem:aliasfor:${chatId}`);
    await setPendingEdit(chatId, r.id);
    await answer();
    return send(
      chatId,
      isNote(r) ? `✏️ Змінюємо нотатку:\n\n${card(r)}\n\nНапиши новий текст.\n\n/cancel — скасувати` : `✏️ Змінюємо:\n\n${card(r)}\n\nНапиши новий варіант:\n• <i>завтра о 10</i> — ${r.due ? 'лише час' : 'нагадати в цей час'}\n• <i>купити 2 банани</i> — лише текст\n• <i>о 18:00 купити хліб</i> — і час, і текст\n\n/cancel — скасувати`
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
