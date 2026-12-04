// Спільний код бота-нагадувача (файли з «_» Vercel не відкриває як адреси).
// Змінні середовища у Vercel:
//   REMINDER_BOT_TOKEN   — токен бота-нагадувача від @BotFather (окремий бот, не той, що для заявок)
//   REMINDER_SECRET      — будь-який довгий випадковий рядок (захищає адреси бота)
//   UPSTASH_REDIS_REST_URL, UPSTASH_REDIS_REST_TOKEN — база Upstash Redis
//     (або KV_REST_API_URL / KV_REST_API_TOKEN, якщо базу підключено через Vercel Marketplace)
//   ALLOWED_CHAT_IDS     — необов'язково: твій chat id, щоб ботом не користувався ніхто інший
//   BOT_TZ               — необов'язково, за замовчуванням Europe/Kyiv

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

const send = (chatId, text) =>
  tg('sendMessage', { chat_id: chatId, text, parse_mode: 'HTML', disable_web_page_preview: true });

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

// ---------- Розбір «коли + що» ----------
const UNITS = {
  хв: 60e3, хвилин: 60e3, хвилину: 60e3, хвилини: 60e3,
  год: 3600e3, годин: 3600e3, годину: 3600e3, години: 3600e3,
  дн: 86400e3, день: 86400e3, дні: 86400e3, днів: 86400e3,
};

function validDate(y, mo, d, h, mi) {
  if (h > 23 || mi > 59 || mo < 1 || mo > 12 || d < 1) return false;
  return d <= new Date(Date.UTC(y, mo, 0)).getUTCDate();
}

// Повертає { due, text }, { error } або null (формат не розпізнано)
function parse(input, nowMs) {
  const text = input.trim();
  const now = wall(nowMs);
  let m;

  if ((m = text.match(/^через\s+(\d+)?\s*([а-яіїє]+)\.?\s+([\s\S]+)$/i))) {
    const unit = UNITS[m[2].toLowerCase()];
    if (unit) return { due: nowMs + Number(m[1] || 1) * unit, text: m[3].trim() };
  }

  if ((m = text.match(/^(сьогодні|завтра|післязавтра)\s+(\d{1,2})[:.](\d{2})\s+([\s\S]+)$/i))) {
    const shift = { сьогодні: 0, завтра: 1, післязавтра: 2 }[m[1].toLowerCase()];
    const day = new Date(Date.UTC(now.y, now.mo - 1, now.d + shift));
    const h = +m[2], mi = +m[3];
    if (!validDate(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), h, mi)) return { error: 'date' };
    return { due: fromWall(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), h, mi), text: m[4].trim() };
  }

  if ((m = text.match(/^(\d{1,2})\.(\d{1,2})(?:\.(\d{2,4}))?\s+(\d{1,2})[:.](\d{2})\s+([\s\S]+)$/))) {
    const [, d, mo, y, h, mi, what] = m;
    let year = y ? Number(y) + (y.length === 2 ? 2000 : 0) : now.y;
    if (!validDate(year, +mo, +d, +h, +mi)) return { error: 'date' };
    let due = fromWall(year, +mo, +d, +h, +mi);
    if (!y && due <= nowMs) {
      year += 1;
      if (!validDate(year, +mo, +d, +h, +mi)) return { error: 'date' };
      due = fromWall(year, +mo, +d, +h, +mi);
    }
    return { due, text: what.trim() };
  }

  if ((m = text.match(/^(\d{1,2})[:.](\d{2})\s+([\s\S]+)$/))) {
    const h = +m[1], mi = +m[2];
    if (h > 23 || mi > 59) return { error: 'date' };
    let due = fromWall(now.y, now.mo, now.d, h, mi);
    if (due <= nowMs) {
      const t = new Date(Date.UTC(now.y, now.mo - 1, now.d + 1));
      due = fromWall(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate(), h, mi);
    }
    return { due, text: m[3].trim() };
  }

  return null;
}

// ---------- Збереження ----------
// rem:due  — відсортований набір: id → час спрацювання
// rem:<id> — JSON нагадування
// rem:chat:<chatId> — набір id нагадувань цього чату
async function addReminder(chatId, due, text) {
  const id = await redis('INCR', 'rem:seq');
  await redis('SET', `rem:${id}`, JSON.stringify({ chatId, due, text }));
  await redis('SADD', `rem:chat:${chatId}`, id);
  await redis('ZADD', 'rem:due', due, id);
  return id;
}

async function listReminders(chatId) {
  const ids = (await redis('SMEMBERS', `rem:chat:${chatId}`)) || [];
  if (!ids.length) return [];
  const values = await redis('MGET', ...ids.map((id) => `rem:${id}`));
  return ids
    .map((id, i) => values[i] && { id: Number(id), ...JSON.parse(values[i]) })
    .filter(Boolean)
    .sort((a, b) => a.due - b.due);
}

async function removeReminder(id, chatId) {
  const raw = await redis('GET', `rem:${id}`);
  if (!raw || (chatId !== undefined && JSON.parse(raw).chatId !== chatId)) return false;
  const { chatId: owner } = JSON.parse(raw);
  await redis('ZREM', 'rem:due', id);
  await redis('SREM', `rem:chat:${owner}`, id);
  await redis('DEL', `rem:${id}`);
  return true;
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
    const { chatId, text } = JSON.parse(raw);
    const r = await send(chatId, `⏰ ${escapeHtml(text)}`);
    if (!r.ok && r.error_code !== 403 && r.error_code !== 400) {
      // Тимчасова помилка Telegram: спробуємо наступної хвилини
      await redis('ZADD', 'rem:due', nowMs + 60e3, id);
      continue;
    }
    await redis('SREM', `rem:chat:${chatId}`, id);
    await redis('DEL', `rem:${id}`);
    sent++;
  }
  return sent;
}

const isAllowed = (chatId) => !ALLOWED.length || ALLOWED.includes(String(chatId));

module.exports = { parse, fmt, send, tg, escapeHtml, addReminder, listReminders, removeReminder, fireDue, isAllowed };
