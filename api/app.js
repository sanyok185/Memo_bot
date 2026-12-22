// API для міні-застосунку в Telegram: список, додавання, зміна й видалення нагадувань.
const {
  setRegularOff, nextDue, getVer, verifyInitData, isAllowed, REPEATS, repeatLabel, wall, addReminder, getReminder, updateReminder, listReminders, removeReminder, completeReminder, listDone, reopenReminder,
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
  const due = body.due == null ? null : Number(body.due); // null — завдання без часу
  const text = cleanText(body.text);
  const repeat = REPEATS.includes(body.repeat) ? body.repeat : null;
  // Пункти списку: [{t, d}] (undefined — не чіпати, [] — прибрати)
  const checklist = Array.isArray(body.list)
    ? body.list.map((x) => ({ t: cleanText(x && x.t).slice(0, 200), d: !!(x && x.d) })).filter((x) => x.t).slice(0, 25)
    : undefined;
  const rd = due && (repeat === 'monthly' || repeat === 'yearly') ? wall(due).d : null;

  try {
    // Дешева перевірка: чи щось змінилось (1 запит до бази)
    if (body.action === 'ver') return res.status(200).json({ ok: true, ver: await getVer(chatId) });
    switch (body.action) {
      case 'list':
        break;
      case 'add': {
        if (!text) return fail('Напиши, про що нагадати.');
        if (due !== null && (!due || due <= Date.now())) return fail('Вибери час у майбутньому.');
        const who = [user.first_name, user.last_name].filter(Boolean).join(' ') || (user.username ? '@' + user.username : String(chatId));
        if (body.kind === 'note') await addReminder(chatId, null, text, who, null, null, { kind: 'note' });
        else await addReminder(chatId, due, text, who, repeat, rd, checklist ? { items: checklist } : {});
        break;
      }
      case 'update': {
        const r = await getReminder(body.id);
        if (!r || r.chatId !== chatId) return fail('Цього нагадування вже немає.', 404);
        if (!text) return fail('Напиши, про що нагадати.');
        if (due !== null && (!due || due <= Date.now())) return fail('Вибери час у майбутньому.');
        const { repeat: _old, rd: _oldRd, ...rest } = r;
        const { items: _oldItems, kind: oldKind, ...rest2 } = rest;
        // нотатка лишається нотаткою, поки її явно не перетворять на завдання (kind: 'task')
        const kind = body.kind === 'note' ? 'note' : body.kind === 'task' ? null : oldKind || null;
        if (kind === 'note') await updateReminder({ ...rest2, text, due: null, kind });
        else await updateReminder({ ...rest2, text, due, ...(due && repeat ? { repeat, rd } : {}), ...(checklist ? { items: checklist } : {}) });
        break;
      }
      case 'done': {
        const r = await getReminder(Number(body.id));
        if (r && r.chatId === chatId && !r.done) await completeReminder(r);
        break;
      }
      case 'check': {
        const r = await getReminder(Number(body.id));
        const i = Number(body.idx);
        if (!r || r.chatId !== chatId || !r.items || !r.items[i]) return fail('Цього пункту вже немає.', 404);
        r.items[i].d = !r.items[i].d;
        if (r.items.every((x) => x.d) && !r.due) await completeReminder(r);
        else await updateReminder(r);
        break;
      }
      case 'toggle': {
        const r = await getReminder(Number(body.id));
        if (!r || r.chatId !== chatId || !r.repeat) return fail('Цього нагадування вже немає.', 404);
        await setRegularOff(r, !r.off);
        break;
      }
      case 'undo':
        await reopenReminder(Number(body.id), chatId);
        break;
      case 'delete': {
        await removeReminder(Number(body.id), chatId);
        break;
      }
      default:
        return fail('Невідома дія.');
    }
    const [items, done, ver] = await Promise.all([listReminders(chatId), listDone(chatId), getVer(chatId)]);
    const now = Date.now();
    // у вимкненого регулярного показуємо наступний час за розкладом, а не той, що вже минув
    const shownDue = (r) => (r.off && r.repeat && r.due <= now ? nextDue(r, now) : r.due || null);
    return res.status(200).json({
      ok: true,
      ver,
      items: items.map((r) => ({ id: r.id, kind: r.kind || null, at: r.at || null, due: shownDue(r), off: !!(r.off && r.repeat), text: r.text, from: r.from || null, list: r.items || [], repeat: r.due && r.repeat ? r.repeat : null, repeatLabel: r.due ? repeatLabel(r) : '' })),
      done: done.map((r) => ({ id: r.id, text: r.text, from: r.from || null, list: r.items || [], done: r.done, timed: !!r.due })),
    });
  } catch (e) {
    console.error(e);
    return fail('Щось пішло не так. Спробуй ще раз.', 500);
  }
};
