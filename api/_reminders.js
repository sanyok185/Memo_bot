// Спільний код бота-нагадувача (файли з «_» Vercel не відкриває як адреси).
// Змінні середовища у Vercel:
//   REMINDER_BOT_TOKEN   — токен бота-нагадувача від @BotFather (окремий бот, не той, що для заявок)
//   REMINDER_SECRET      — будь-який довгий випадковий рядок (захищає адреси бота)
//   UPSTASH_REDIS_REST_URL, UPSTASH_REDIS_REST_TOKEN — база Upstash Redis
//     (або KV_REST_API_URL / KV_REST_API_TOKEN, якщо базу підключено через Vercel Marketplace)
//   ALLOWED_CHAT_IDS     — необов'язково: твій chat id, щоб ботом не користувався ніхто інший
//   BOT_TZ               — необов'язково, за замовчуванням Europe/Kyiv

const crypto = require('crypto');

const TZ = process.env.BOT_TZ || 'Europe/Kyiv';
const ALLOWED = (process.env.ALLOWED_CHAT_IDS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

// ---------- Redis (Upstash REST, без бібліотек) ----------
async function redis(...command) {
  const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
  if (!url || !token) throw new Error('Redis is not configured');
  const r = await fetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(command),
  });
  const data = await r.json();
  if (data.error) throw new Error(data.error);
  return data.result;
}

// ---------- Telegram ----------
async function tg(method, payload) {
  const r = await fetch(`https://api.telegram.org/bot${process.env.REMINDER_BOT_TOKEN}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return r.json();
}

const send = (chatId, text, keyboard) =>
  tg('sendMessage', {
    chat_id: chatId, text, parse_mode: 'HTML', disable_web_page_preview: true,
    ...(keyboard ? { reply_markup: { inline_keyboard: keyboard } } : {}),
  });

const edit = (chatId, messageId, text, keyboard) =>
  tg('editMessageText', {
    chat_id: chatId, message_id: messageId, text, parse_mode: 'HTML', disable_web_page_preview: true,
    reply_markup: { inline_keyboard: keyboard || [] },
  });

const escapeHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// ---------- Час у потрібному часовому поясі ----------
// Повертає «настінний» час у TZ як поля року/місяця/…
function wall(ms) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: TZ, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(ms));
  const p = Object.fromEntries(parts.map((x) => [x.type, Number(x.value)]));
  return { y: p.year, mo: p.month, d: p.day, h: p.hour, mi: p.minute, s: p.second };
}

// Перетворює «настінний» час у TZ на мітку часу UTC (мс)
function fromWall(y, mo, d, h, mi) {
  const asUtc = Date.UTC(y, mo - 1, d, h, mi);
  let ts = asUtc;
  for (let i = 0; i < 2; i++) {
    const w = wall(ts);
    const offset = Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi) - ts;
    ts = asUtc - offset;
  }
  return ts;
}

function fmt(ms) {
  const w = wall(ms);
  const z = (n) => String(n).padStart(2, '0');
  return `${z(w.d)}.${z(w.mo)}.${w.y} ${z(w.h)}:${z(w.mi)}`;
}

// «сьогодні о 18:00», «завтра о 9:00», «у пʼятницю о 10:30», «12 грудня о 8:00»
const MONTHS_GEN = ['січня', 'лютого', 'березня', 'квітня', 'травня', 'червня', 'липня', 'серпня', 'вересня', 'жовтня', 'листопада', 'грудня'];
const WD_AT = ['у неділю', 'у понеділок', 'у вівторок', 'у середу', 'у четвер', 'у пʼятницю', 'у суботу'];
function when(ms, nowMs = Date.now()) {
  const w = wall(ms), n = wall(nowMs);
  const time = `${w.h}:${String(w.mi).padStart(2, '0')}`;
  const days = Math.round((Date.UTC(w.y, w.mo - 1, w.d) - Date.UTC(n.y, n.mo - 1, n.d)) / 86400e3);
  let day;
  if (days === 0) day = 'сьогодні';
  else if (days === 1) day = 'завтра';
  else if (days === 2) day = 'післязавтра';
  else if (days === -1) day = 'вчора';
  else if (days > 2 && days < 7) day = WD_AT[new Date(Date.UTC(w.y, w.mo - 1, w.d)).getUTCDay()];
  else day = `${w.d} ${MONTHS_GEN[w.mo - 1]}${w.y !== n.y ? ` ${w.y}` : ''}`;
  return `${day} о ${time}`;
}

// ---------- Розбір «коли + що» ----------
// Розуміє звичайні фрази: «сьогодні в 12:50 купити банан», «нагадай завтра о 9 подзвонити»,
// «в п'ятницю о 18:00 спортзал», «25.12 о 10 привітати Олю», «через 30 хв духовка», «о 7 вечора вигуляти пса».
const B = '(?<![\\p{L}\\d])';
const E = '(?![\\p{L}\\d])';
const PREP = '(?:(?:в|у|о|об|на|до)\\s+)?';
const PART = '(?:\\s+(ранку|вечора|дня|ночі|вечером))?';
const rx = (src) => new RegExp(src, 'iu');

const WEEKDAYS = [
  ['неділ', 0], ['понеділ', 1], ['вівтор', 2], ['серед', 3], ['четвер', 4], ['п[\'’ʼ]?ятниц', 5], ['субот', 6],
];

function unitMs(word) {
  const w = word.toLowerCase();
  if (w.startsWith('хв')) return 60e3;
  if (w.startsWith('год')) return 3600e3;
  if (w.startsWith('дн') || w === 'день' || w === 'добу') return 86400e3;
  if (w.startsWith('тиж')) return 7 * 86400e3;
  return 0;
}

function validDate(y, mo, d, h, mi) {
  if (h > 23 || mi > 59 || mo < 1 || mo > 12 || d < 1) return false;
  return d <= new Date(Date.UTC(y, mo, 0)).getUTCDate();
}

function adjustHour(h, part) {
  if (!part) return h;
  part = part.toLowerCase();
  if ((part.startsWith('веч') || part === 'дня') && h < 12) return h + 12;
  if (part === 'ночі' && h === 12) return 0;
  return h;
}

function cleanText(s) {
  return s
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(нагад\p{L}*|нагадування)[\s,:]*(мені\s+)?/iu, '')
    // ввічлива обгортка: «прохання», «будь ласка», «треба», «можеш», «добре?»
    .replace(/(?<![\p{L}])(?:будь\s+ласка|будьласка|пліз|добре\s*\?|ок\s*\?)(?![\p{L}])/giu, ' ')
    .replace(/^(?:(?:прохання|просьба|треба|потрібно|необхідно|не\s+забудь(?:те)?|якщо\s+(?:ти\s+)?(?:можеш|зможеш)|(?:ти\s+)?можеш|зможеш)[\s,:]+)+/iu, '')
    .replace(/^(?:(?:в|у|о|об|на|що|про|щоб)\s+)+/iu, '')
    .replace(/^[\s,.:;—–-]+|[\s,;—–-]+$/gu, '')
    .trim()
    .replace(/^\p{Ll}/u, (c) => c.toUpperCase());
}

// Повертає { due, text }, { error } або null (час не знайдено)
function parse(input, nowMs) {
  let rest = ` ${input.trim()} `;
  const now = wall(nowMs);
  const take = (re) => {
    const m = rest.match(re);
    if (m) rest = rest.slice(0, m.index) + ' ' + rest.slice(m.index + m[0].length);
    return m;
  };

  // «через 30 хв», «через годину», «через 2 дні»
  const rel = take(rx(`${B}через\\s+(?:(\\d+)\\s*)?(хв\\p{L}*|хвилин\\p{L}*|год\\p{L}*|дн\\p{L}*|день|добу|тиж\\p{L}*)${E}\\.?`));
  if (rel) {
    const unit = unitMs(rel[2]);
    if (unit) {
      take(rx(`${B}сьогодні${E}`));
      return { due: nowMs + Number(rel[1] || 1) * unit, text: cleanText(rest) };
    }
  }

  let y = now.y, mo = now.mo, d = now.d;
  let dayGiven = false, yearGiven = false, weekday = null;

  const day = take(rx(`${B}${PREP}(сьогодні|завтра|післязавтра)${E}`));
  if (day) {
    const shift = { сьогодні: 0, завтра: 1, післязавтра: 2 }[day[1].toLowerCase()];
    const t = new Date(Date.UTC(now.y, now.mo - 1, now.d + shift));
    y = t.getUTCFullYear(); mo = t.getUTCMonth() + 1; d = t.getUTCDate();
    dayGiven = true;
  }

  if (!dayGiven) {
    for (const [stem, num] of WEEKDAYS) {
      if (take(rx(`${B}${PREP}${stem}\\p{L}*${E}`))) { weekday = num; dayGiven = true; break; }
    }
  }

  // Час «12:50» (можна «о 7:30 вечора»)
  let h = null, mi = 0;
  const tm = take(rx(`${B}${PREP}(\\d{1,2}):(\\d{2})${E}${PART}`));
  if (tm) { h = adjustHour(+tm[1], tm[3]); mi = +tm[2]; }

  // «в 12 50» / «12 50 купити …» — час через пробіл, як зручно писати з телефону
  if (h === null) {
    const re = rx(`(?:^\\s*|${B}(?:в|у|о|об|на)\\s+|\\s)(\\d{1,2})\\s+(\\d{2})(?:\\s*$|${E}${PART}(?=\\s*$))`);
    const m = rest.match(re);
    if (m && +m[1] <= 23 && +m[2] <= 59) { take(re); h = adjustHour(+m[1], m[3]); mi = +m[2]; }
    else {
      const re2 = rx(`(?:^\\s*|${B}(?:в|у|о|об|на)\\s+)(\\d{1,2})\\s+(\\d{2})${E}${PART}`);
      const m2 = rest.match(re2);
      if (m2 && +m2[1] <= 23 && +m2[2] <= 59) { take(re2); h = adjustHour(+m2[1], m2[3]); mi = +m2[2]; }
    }
  }

  // «о 11.30» — це точно час, а не дата
  if (h === null) {
    const o = take(rx(`${B}(?:о|об)\\s+(\\d{1,2})\\.(\\d{2})${E}${PART}`));
    if (o) { h = adjustHour(+o[1], o[3]); mi = +o[2]; }
  }

  // Дата «25.12» або «25.12.2027» (місяць 1–12, тож «11.30» датою не вважається)
  if (!dayGiven) {
    const dt = take(rx(`${B}${PREP}(\\d{1,2})\\.(0?[1-9]|1[0-2])(?:\\.(\\d{2,4}))?${E}`));
    if (dt) {
      d = +dt[1]; mo = +dt[2]; dayGiven = true;
      if (dt[3]) { y = Number(dt[3]) + (dt[3].length === 2 ? 2000 : 0); yearGiven = true; }
    }
  }

  // Час «12.50» (з крапкою) або «о 9» / «о 7 вечора»
  if (h === null) {
    const dotted = take(rx(`${B}${PREP}(\\d{1,2})\\.(\\d{2})${E}${PART}`));
    if (dotted) { h = adjustHour(+dotted[1], dotted[3]); mi = +dotted[2]; }
  }
  if (h === null) {
    const hourOnly = take(rx(`${B}(?:о|об|в|у|на)\\s+(\\d{1,2})(?:\\s*год\\p{L}*)?${E}${PART}`));
    if (hourOnly) h = adjustHour(+hourOnly[1], hourOnly[2]);
  }
  if (h === null) {
    // «9 ранку», «7 вечора» без прийменника
    const bare = take(rx(`${B}(\\d{1,2})\\s+(ранку|вечора|дня|ночі)${E}`));
    if (bare) h = adjustHour(+bare[1], bare[2]);
  }

  if (h === null && !dayGiven) return null;
  const timeGiven = h !== null;
  if (!timeGiven) h = 9; // лише день без часу — нагадаю о 9:00

  if (weekday !== null) {
    let add = (weekday - new Date(Date.UTC(now.y, now.mo - 1, now.d)).getUTCDay() + 7) % 7;
    if (add === 0 && fromWall(now.y, now.mo, now.d, h, mi) <= nowMs) add = 7;
    const t = new Date(Date.UTC(now.y, now.mo - 1, now.d + add));
    y = t.getUTCFullYear(); mo = t.getUTCMonth() + 1; d = t.getUTCDate();
  }

  if (!validDate(y, mo, d, h, mi)) return { error: 'date' };
  let due = fromWall(y, mo, d, h, mi);

  if (due <= nowMs) {
    if (!dayGiven) {
      // лише час, і він уже минув — значить завтра
      const t = new Date(Date.UTC(now.y, now.mo - 1, now.d + 1));
      due = fromWall(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate(), h, mi);
    } else if (!yearGiven && !day && weekday === null) {
      // дата без року вже минула — значить наступного року
      if (!validDate(y + 1, mo, d, h, mi)) return { error: 'date' };
      due = fromWall(y + 1, mo, d, h, mi);
    }
  }

  return { due, text: cleanText(rest) };
}

// ---------- Регулярні нагадування ----------
const REPEATS = ['daily', 'weekdays', 'weekly', 'monthly', 'yearly'];
const WD_SHORT = ['нд', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
const WD_ACC = { неділ: 'неділю', понеділ: 'понеділок', вівтор: 'вівторок', серед: 'середу', четвер: 'четвер', пятниц: 'пʼятницю', субот: 'суботу' };

const weekdayOf = (ms) => { const w = wall(ms); return new Date(Date.UTC(w.y, w.mo - 1, w.d)).getUTCDay(); };
const daysIn = (y, mo) => new Date(Date.UTC(y, mo, 0)).getUTCDate();

function addDays(ms, n) {
  const w = wall(ms);
  const t = new Date(Date.UTC(w.y, w.mo - 1, w.d + n));
  return fromWall(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate(), w.h, w.mi);
}

function step(ms, r) {
  const w = wall(ms);
  switch (r.repeat) {
    case 'daily': return addDays(ms, 1);
    case 'weekdays': { let t = addDays(ms, 1); while ([0, 6].includes(weekdayOf(t))) t = addDays(t, 1); return t; }
    case 'weekly': return addDays(ms, 7);
    case 'monthly': {
      const y = w.mo === 12 ? w.y + 1 : w.y, mo = w.mo === 12 ? 1 : w.mo + 1;
      return fromWall(y, mo, Math.min(r.rd || w.d, daysIn(y, mo)), w.h, w.mi);
    }
    case 'yearly': return fromWall(w.y + 1, w.mo, Math.min(r.rd || w.d, daysIn(w.y + 1, w.mo)), w.h, w.mi);
    default: return null;
  }
}

// Наступний раз після nowMs
function nextDue(r, nowMs) {
  let due = r.due;
  for (let i = 0; i < 1000 && due <= nowMs; i++) due = step(due, r);
  return due;
}

function repeatLabel(r) {
  if (!r || !r.repeat) return '';
  if (r.repeat === 'daily') return 'щодня';
  if (r.repeat === 'weekdays') return 'по буднях';
  if (r.repeat === 'weekly') return `щотижня (${WD_SHORT[weekdayOf(r.due)]})`;
  if (r.repeat === 'monthly') return `щомісяця, ${r.rd || wall(r.due).d} числа`;
  if (r.repeat === 'yearly') return 'щороку';
  return '';
}

// Розбирає фразу з можливим повтором. Повертає { due, text, repeat, rd }, { error } або null
function parseFull(input, nowMs) {
  let text = ` ${input.trim()} `;
  let repeat = null, rd = null, evening = false;
  const cut = (re) => { const m = text.match(re); if (m) text = text.slice(0, m.index) + ' ' + text.slice(m.index + m[0].length); return m; };

  if (cut(rx(`${B}(?:щодня|щоденно|(?:кожн(?:ий|ого)|кожен)\\s+д(?:ень|ня))${E}`))) repeat = 'daily';
  else if (cut(rx(`${B}щоранку${E}`))) repeat = 'daily';
  else if (cut(rx(`${B}щовечора${E}`))) { repeat = 'daily'; evening = true; }
  else if (cut(rx(`${B}(?:по\\s+буднях|(?:в|у)\\s+будні(?:\\s+дні)?|щобудня|по\\s+робочих(?:\\s+днях)?|кожного\\s+буднього\\s+дня)${E}`))) repeat = 'weekdays';

  if (!repeat) {
    const m = cut(rx(`${B}(?:що|(?:кожн(?:ий|ого|у|е|ої)|кожен)\\s+)(понеділ|вівтор|серед|четвер|п['’ʼ]?ятниц|субот|неділ)\\p{L}*${E}`));
    if (m) { repeat = 'weekly'; text = ` в ${WD_ACC[m[1].toLowerCase().replace(/['’ʼ]/g, '')]} ${text}`; }
  }
  if (!repeat && cut(rx(`${B}(?:щотижня|щотижнево|(?:кожн(?:ий|ого)|кожен)\\s+тиж(?:ня|день))${E}`))) repeat = 'weekly';
  if (!repeat && cut(rx(`${B}(?:щороку|щорічно|(?:кожн(?:ий|ого)|кожен)\\s+р(?:оку|ік))${E}`))) repeat = 'yearly';

  // «кожного 5 числа», «щомісяця 5 числа», «щомісяця»
  const monthWord = rx(`${B}(?:щомісяця|щомісячно|(?:кожн(?:ий|ого)|кожен)\\s+місяц(?:я|ь))${E}`);
  if (!repeat && text.match(monthWord)) { cut(monthWord); repeat = 'monthly'; }
  const dayNum = cut(rx(`${B}(?:кожного\\s+)?(\\d{1,2})(?:-?(?:го|е))?\\s+числа${E}`));
  if (dayNum) { repeat = 'monthly'; rd = Math.min(31, Math.max(1, +dayNum[1])); }

  // «ввечері», «зранку», «в обід» без точного часу → 19:00 / 9:00 / 13:00
  if (!/\d/.test(text)) {
    const part = cut(rx(`${B}(?:(ввечері|увечері|вечером|вечірком|ввечорі)|(зранку|вранці|утром|зрання)|(в\\s*обід|по\\s*обіді|днем)|(вночі|на\\s+ніч))${E}`));
    if (part) text = ` о ${part[1] ? 19 : part[2] ? 9 : part[3] ? 13 : 23}:00 ${text}`;
  }
  let result = parse(text, nowMs);
  if (!repeat) return result;
  if (!result) result = parse(`о 9 ${text}`, nowMs); // повтор без часу — о 9:00
  if (!result || result.error) return result || null;

  let due = result.due;
  const w = wall(due);
  if (evening && w.h < 12) due = fromWall(w.y, w.mo, w.d, w.h + 12, w.mi);
  if (repeat === 'monthly') {
    const n = wall(nowMs);
    const day = rd || w.d;
    due = fromWall(n.y, n.mo, Math.min(day, daysIn(n.y, n.mo)), wall(due).h, wall(due).mi);
    if (due <= nowMs) due = step(due, { repeat, rd: day });
    rd = day;
  }
  if (repeat === 'weekdays') while ([0, 6].includes(weekdayOf(due))) due = addDays(due, 1);
  if (repeat === 'yearly') rd = wall(due).d;
  if (due <= nowMs) due = nextDue({ due, repeat, rd }, nowMs);
  return { due, text: result.text, repeat, rd };
}

// Перетворює відповідь ШІ на нагадування з перевірками. Повертає { due, text, repeat, rd } або null
function fromAi(item, nowMs) {
  const { y, mo, d, h, mi } = item.local;
  if (!validDate(y, mo, d, h, mi)) return null;
  let due = fromWall(y, mo, d, h, mi);
  const repeat = item.repeat || null;
  let rd = null;
  if (repeat === 'monthly') rd = Math.min(31, Math.max(1, item.day_of_month || d));
  if (repeat === 'yearly') rd = d;
  if (repeat === 'weekdays') while ([0, 6].includes(weekdayOf(due))) due = addDays(due, 1);
  if (repeat && due <= nowMs) due = nextDue({ due, repeat, rd }, nowMs);
  if (due <= nowMs) return null;
  return { due, text: item.text, repeat, rd };
}

// ---------- Збереження ----------
// rem:due  — відсортований набір: id → час спрацювання
// rem:<id> — JSON нагадування
// rem:chat:<chatId> — набір id нагадувань цього чату
// due = null — завдання без часу (у списку, але не надсилається)
// Лічильник змін: застосунок дешево перевіряє його й оновлюється, щойно щось змінилось
const bump = (chatId) => redis('INCR', `rem:ver:${chatId}`);
const getVer = async (chatId) => Number(await redis('GET', `rem:ver:${chatId}`)) || 0;

async function addReminder(chatId, due, text, who, repeat = null, rd = null, extra = {}) {
  const id = await redis('INCR', 'rem:seq');
  const data = { chatId, due: due || null, text, who, at: Date.now(), ...(due && repeat ? { repeat, rd } : {}), ...extra };
  await redis('SET', `rem:${id}`, JSON.stringify(data));
  await redis('SADD', `rem:chat:${chatId}`, id);
  if (due) await redis('ZADD', 'rem:due', due, id);
  await bump(chatId);
  return id;
}

async function listReminders(chatId) {
  const ids = (await redis('SMEMBERS', `rem:chat:${chatId}`)) || [];
  if (!ids.length) return [];
  const values = await redis('MGET', ...ids.map((id) => `rem:${id}`));
  return ids
    .map((id, i) => values[i] && { id: Number(id), ...JSON.parse(values[i]) })
    .filter(Boolean)
    .sort((a, b) => (a.due || Infinity) - (b.due || Infinity) || a.id - b.id);
}

async function getReminder(id) {
  const raw = await redis('GET', `rem:${id}`);
  return raw ? { id: Number(id), ...JSON.parse(raw) } : null;
}

async function updateReminder(r) {
  const { id, ...data } = r;
  if (!data.repeat) delete data.off; // вимкнути можна лише регулярне
  await redis('SET', `rem:${id}`, JSON.stringify(data)); // SET без EX знімає термін зберігання
  await redis('SADD', `rem:chat:${data.chatId}`, id);
  if (data.due && !data.off) await redis('ZADD', 'rem:due', data.due, id);
  else await redis('ZREM', 'rem:due', id);
  await bump(data.chatId);
}

// Час «завтра о h:00» у часовому поясі бота
function tomorrowAt(h, nowMs = Date.now()) {
  const w = wall(nowMs);
  const t = new Date(Date.UTC(w.y, w.mo - 1, w.d + 1));
  return fromWall(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate(), h, 0);
}

// Час «сьогодні о h:00» (якщо вже минув — завтра)
function todayAt(h, nowMs = Date.now()) {
  const w = wall(nowMs);
  const t = fromWall(w.y, w.mo, w.d, h, 0);
  return t > nowMs ? t : tomorrowAt(h, nowMs);
}

const firedButtons = (id) => [
  [
    { text: '✅ Готово', callback_data: `done:${id}` },
    { text: '+10 хв', callback_data: `snz:${id}:10` },
    { text: '+1 год', callback_data: `snz:${id}:60` },
  ],
  [
    { text: 'Завтра 9:00', callback_data: `snz:${id}:tm` },
    { text: '✏️ Інший час', callback_data: `edit:${id}` },
  ],
];

// Очікування нового тексту/часу після кнопки «Змінити» (діє 15 хвилин)
const setPendingEdit = (chatId, id) => redis('SET', `rem:edit:${chatId}`, id, 'EX', 900);
const getPendingEdit = (chatId) => redis('GET', `rem:edit:${chatId}`);
const clearPendingEdit = (chatId) => redis('DEL', `rem:edit:${chatId}`);

// Усі нагадування всіх користувачів, від найближчого
async function listAll() {
  const ids = (await redis('ZRANGE', 'rem:due', 0, -1)) || [];
  if (!ids.length) return [];
  const values = await redis('MGET', ...ids.map((id) => `rem:${id}`));
  return ids.map((id, i) => values[i] && { id: Number(id), ...JSON.parse(values[i]) }).filter(Boolean);
}

async function removeReminder(id, chatId) {
  const raw = await redis('GET', `rem:${id}`);
  if (!raw || (chatId !== undefined && JSON.parse(raw).chatId !== chatId)) return false;
  const { chatId: owner } = JSON.parse(raw);
  await redis('ZREM', 'rem:due', id);
  await redis('SREM', `rem:chat:${owner}`, id);
  await redis('ZREM', `rem:done:${owner}`, id);
  await redis('DEL', `rem:${id}`);
  await bump(owner);
  return true;
}

// ---------- Виконані (зберігаються 30 днів) ----------
const DONE_KEEP = 30 * 86400;

async function completeReminder(r, nowMs = Date.now()) {
  const { id, ...data } = r;
  await redis('ZREM', 'rem:due', id);
  await redis('SREM', `rem:chat:${data.chatId}`, id);
  await redis('SET', `rem:${id}`, JSON.stringify({ ...data, done: nowMs }), 'EX', DONE_KEEP);
  await redis('ZADD', `rem:done:${data.chatId}`, nowMs, id);
  await redis('ZREMRANGEBYSCORE', `rem:done:${data.chatId}`, 0, nowMs - DONE_KEEP * 1000);
  await bump(data.chatId);
}

async function listDone(chatId, limit = 50) {
  const ids = (await redis('ZREVRANGE', `rem:done:${chatId}`, 0, limit - 1)) || [];
  if (!ids.length) return [];
  const values = await redis('MGET', ...ids.map((id) => `rem:${id}`));
  return ids
    .map((id, i) => values[i] && { id: Number(id), ...JSON.parse(values[i]) })
    .filter((r) => r && r.done);
}

// Повертає виконане назад у список. Якщо його час уже минув — стає завданням без часу.
async function reopenReminder(id, chatId, nowMs = Date.now()) {
  const r = await getReminder(id);
  if (!r || r.chatId !== chatId) return null;
  const { done, ...rest } = r;
  if (rest.due && rest.due <= nowMs && !rest.repeat) rest.due = null;
  await redis('ZREM', `rem:done:${chatId}`, id);
  await updateReminder(rest);
  return rest;
}

// Вмикає або вимикає регулярне нагадування. Увімкнене знову нагадає в найближчий час за розкладом.
async function setRegularOff(r, off, nowMs = Date.now()) {
  if (!r.repeat) return r;
  const upd = { ...r, off: !!off };
  if (!off) { delete upd.off; if (upd.due <= nowMs) upd.due = nextDue(upd, nowMs); }
  await updateReminder(upd);
  return upd;
}

// Надсилає всі нагадування, час яких настав
async function fireDue(nowMs) {
  const ids = (await redis('ZRANGEBYSCORE', 'rem:due', 0, nowMs)) || [];
  let sent = 0;
  for (const id of ids) {
    // ZREM повертає 1 лише одному з паралельних запусків, тож дублів не буде
    if ((await redis('ZREM', 'rem:due', id)) !== 1) continue;
    const raw = await redis('GET', `rem:${id}`);
    if (!raw) continue;
    const rem = { id, ...JSON.parse(raw) };
    if (rem.off) continue; // регулярне вимкнене — не нагадуємо
    const { chatId, text } = rem;
    let note = '';
    if (rem.repeat) {
      const next = nextDue(rem, nowMs);
      await redis('SET', `rem:${id}`, JSON.stringify({ ...JSON.parse(raw), due: next }));
      await redis('ZADD', 'rem:due', next, id);
      note = `\n\n🔁 ${repeatLabel(rem)} · наступне ${when(next, nowMs)}`;
    }
    const left = (rem.items || []).filter((x) => !x.d).map((x) => `⬜️ ${escapeHtml(x.t)}`).join('\n');
    const r = await send(chatId, `⏰ <b>${escapeHtml(text)}</b>${left ? '\n' + left : ''}${note}`, firedButtons(id));
    if (rem.repeat) { await bump(chatId); sent++; continue; }
    if (!r.ok && r.error_code !== 403 && r.error_code !== 400) {
      // Тимчасова помилка Telegram: спробуємо наступної хвилини
      await redis('ZADD', 'rem:due', nowMs + 60e3, id);
      continue;
    }
    await redis('SREM', `rem:chat:${chatId}`, id);
    if (r.ok) {
      // Тримаємо ще 7 днів, щоб кнопки «Відкласти» працювали
      await redis('EXPIRE', `rem:${id}`, 7 * 86400);
    } else {
      await redis('DEL', `rem:${id}`);
    }
    await bump(chatId);
    sent++;
  }
  return sent;
}

// Перевіряє підпис даних, які Telegram передає міні-застосунку. Повертає користувача або null.
function verifyInitData(initData, maxAgeSec = 7 * 86400) {
  if (!initData || typeof initData !== 'string') return null;
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash) return null;
  params.delete('hash');
  const check = [...params.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(process.env.REMINDER_BOT_TOKEN || '').digest();
  const expected = crypto.createHmac('sha256', secret).update(check).digest('hex');
  if (expected.length !== hash.length || !crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(hash))) return null;
  if (Date.now() / 1000 - Number(params.get('auth_date') || 0) > maxAgeSec) return null;
  try { return JSON.parse(params.get('user')); } catch (e) { return null; }
}

const isAdmin = (chatId) => String(chatId) === String(process.env.ADMIN_CHAT_ID || '').trim();
const isAllowed = (chatId) => !ALLOWED.length || ALLOWED.includes(String(chatId));

module.exports = { setRegularOff, nextDue, bump, getVer, when, redis, tomorrowAt, todayAt, parse, parseFull, fromAi, repeatLabel, REPEATS, wall, fmt, send, edit, tg, getReminder, updateReminder, setPendingEdit, getPendingEdit, clearPendingEdit, escapeHtml, addReminder, listReminders, listAll, removeReminder, completeReminder, listDone, reopenReminder, fireDue, isAllowed, isAdmin, verifyInitData };
