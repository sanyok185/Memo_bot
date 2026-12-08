// ШІ-помічник (Google Gemini): розбирає вільний текст на нагадування.
// Змінні середовища у Vercel:
//   GEMINI_API_KEY — ключ з aistudio.google.com (безкоштовний)
//   GEMINI_MODEL   — необов'язково, за замовчуванням gemini-flash-lite-latest
// Якщо ключа немає або Gemini не відповів — повертає null, і бот розбирає текст сам.

const TIMEOUT_MS = 7000;
const WEEKDAYS = ['неділя', 'понеділок', 'вівторок', 'середа', 'четвер', 'пʼятниця', 'субота'];

const SCHEMA = {
  type: 'OBJECT',
  properties: {
    reminders: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          text: { type: 'STRING', description: 'Що нагадати: коротко, без слів про час і без «нагадай мені».' },
          datetime: { type: 'STRING', description: 'Місцевий час першого спрацювання у форматі YYYY-MM-DDTHH:MM.' },
          repeat: { type: 'STRING', enum: ['none', 'daily', 'weekdays', 'weekly', 'monthly', 'yearly'] },
          day_of_month: { type: 'INTEGER', nullable: true, description: 'Лише для monthly: число місяця.' },
        },
        required: ['text', 'datetime', 'repeat'],
      },
    },
    tasks: {
      type: 'ARRAY',
      description: 'Справи без конкретного часу.',
      items: {
        type: 'OBJECT',
        properties: {
          text: { type: 'STRING', description: 'Що зробити: коротко, у формі дії («Забрати посилку», «Купити»).' },
          items: { type: 'ARRAY', items: { type: 'STRING' }, description: 'Пункти списку (наприклад, що саме купити). Порожньо, якщо пункт один.' },
        },
        required: ['text'],
      },
    },
    notes: {
      type: 'ARRAY',
      items: { type: 'STRING' },
      description: 'Думки, ідеї, нотатки — не справи і не нагадування.',
    },
    clarify: {
      type: 'STRING',
      nullable: true,
      description: 'Коротке уточнювальне питання українською, якщо це схоже на нагадування, але незрозуміло що або коли.',
    },
  },
  required: ['reminders', 'tasks'],
};

function instructions(nowWall) {
  const z = (n) => String(n).padStart(2, '0');
  const weekday = WEEKDAYS[new Date(Date.UTC(nowWall.y, nowWall.mo - 1, nowWall.d)).getUTCDay()];
  return `Ти розбираєш повідомлення для бота-нагадувача. Користувач пише українською (іноді з помилками, суржиком чи без розділових знаків).
Зараз: ${nowWall.y}-${z(nowWall.mo)}-${z(nowWall.d)} ${z(nowWall.h)}:${z(nowWall.mi)}, ${weekday}. Усі часи — місцеві.

Поверни всі нагадування з повідомлення (їх може бути кілька).
Правила часу:
- вказано лише день без часу → 09:00; «зранку/вранці/утром» → 09:00, «в обід/по обіді/днем» → 13:00, «ввечері/увечері/вечером/вечірком» → 19:00, «вночі/на ніч» → 23:00
  (якщо цей час сьогодні вже минув — завтра);
- вказано лише час, і він сьогодні вже минув → завтра;
- «о 7 вечора» → 19:00; «через 2 години» → рахуй від поточного часу;
- день тижня без «наступного» → найближчий такий день у майбутньому.
Повтори: «щодня/щоранку/щовечора» → daily, «по буднях» → weekdays, «щопонеділка/кожної пʼятниці/щотижня» → weekly, «кожного 5 числа/щомісяця» → monthly (+ day_of_month), «щороку» → yearly, інакше none.
Текст: коротко, з великої літери, мовою користувача: ДІЯ + ЩО + для КОГО (інфінітив). Імена тих, кого справа стосується, ЗАЛИШАЙ («Скласти Ніні іграшки»). Прибирай:
- слова про дату/час («ввечері», «завтра»), «нагадай мені»;
- ввічливість і обгортку: «прохання», «будь ласка», «треба», «потрібно», «можеш», «не забудь», «добре?», «якщо зможеш»;
- лише звертання до самого виконавця на початку («Настя, …», «Сашко, …»);
- пояснення причин («бо …», «тому що …»).
Приклади: «вечером прохання скласти Ніні іграшки» → reminder 19:00 «Скласти Ніні іграшки»;
«Настя, якщо можеш в обід зайди в аптеку, добре?» → reminder 13:00 «Зайти в аптеку».
Не вигадуй того, чого немає.
Справи без часу («треба купити молоко», «забереш посилку?») клади в tasks, а не в reminders.
Якщо повідомлення переслане від іншої людини — це прохання до користувача: перетвори його на дію від першої особи
(«Забереш посилку в поштоматі?» → «Забрати посилку в поштоматі», «купи хліб і молоко» → «Купити хліб і молоко»).
Якщо це список (покупки, речі, кілька дрібних дій однієї справи) — ОДНЕ завдання: text = загальна дія («Купити»), items = окремі пункти
з усіма уточненнями, з великої літери («Купити яйця, сирок в паучі, пюре. Маркер тонкий чорний» → text «Купити», items [«Яйця», «Сирок в паучі», «Пюре», «Маркер тонкий чорний»]).
Якщо пункт лише один — items порожній, а все в text («Яйця купити треба бо Ніна снідала омлет» → «Купити яйця»).
Зовсім різні справи (купити хліб і забрати дитину) — окремі завдання. Якщо є час — це reminders.
Якщо це думка, ідея чи нотатка для себе, а не справа («ідея: зробити бота для…», «прикольно було б…», «цікава думка: …») — notes = [текст майже дослівно,
лише прибери службові слова «ідея:», «нотатка:» і виправ явні помилки]; reminders = [], tasks = [].
Якщо це не справа і не нотатка (привітання, питання до бота, просто розмова) — усе порожнє і clarify = null.
Якщо неясно, що саме треба зробити — clarify = коротке питання.`;
}

// Повертає { reminders: [{ text, local: {y,mo,d,h,mi}, repeat, day_of_month }], tasks: [{ text, items: [string] }], clarify } або null
async function aiParse(message, nowWall, forwardedFrom = null) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) return null;
  const model = process.env.GEMINI_MODEL || 'gemini-flash-lite-latest';

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST',
      signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: instructions(nowWall) }] },
        contents: [{ role: 'user', parts: [{ text: forwardedFrom ? `Переслане повідомлення від «${forwardedFrom}»:\n${String(message).slice(0, 2000)}` : String(message).slice(0, 2000) }] }],
        generationConfig: { temperature: 0, responseMimeType: 'application/json', responseSchema: SCHEMA },
      }),
    });
    const data = await r.json().catch(() => null);
    if (!r.ok || !data) {
      console.error('Gemini error', r.status, data && data.error && data.error.message);
      return null;
    }
    const text = data.candidates && data.candidates[0] && data.candidates[0].content
      && (data.candidates[0].content.parts || []).map((p) => p.text || '').join('');
    if (!text) return null;
    const out = JSON.parse(text);
    const reminders = (Array.isArray(out.reminders) ? out.reminders : [])
      .map((x) => {
        const m = String(x.datetime || '').match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/);
        if (!m || !String(x.text || '').trim()) return null;
        return {
          text: String(x.text).trim().slice(0, 1000),
          local: { y: +m[1], mo: +m[2], d: +m[3], h: +m[4], mi: +m[5] },
          repeat: ['daily', 'weekdays', 'weekly', 'monthly', 'yearly'].includes(x.repeat) ? x.repeat : null,
          day_of_month: Number.isInteger(x.day_of_month) ? x.day_of_month : null,
        };
      })
      .filter(Boolean)
      .slice(0, 10);
    const tasks = (Array.isArray(out.tasks) ? out.tasks : [])
      .map((t) => {
        const items = (Array.isArray(t && t.items) ? t.items : []).map((x) => String(x || '').trim().slice(0, 200)).filter(Boolean).slice(0, 25);
        const text = String((t && t.text) || '').trim().slice(0, 1000) || (items.length ? 'Список' : '');
        return text ? { text, items: items.length > 1 ? items : [] , one: items.length === 1 ? items[0] : null } : null;
      })
      .filter(Boolean)
      .map((t) => (t.one ? { text: `${t.text} ${t.one.replace(/^\p{Lu}/u, (c) => c.toLowerCase())}`, items: [] } : { text: t.text, items: t.items }))
      .slice(0, 10);
    const notes = (Array.isArray(out.notes) ? out.notes : []).map((n) => String(n || '').trim().slice(0, 4000)).filter(Boolean).slice(0, 5);
    return { reminders, tasks, notes, clarify: out.clarify ? String(out.clarify).slice(0, 300) : null };
  } catch (e) {
    console.error('Gemini failed', e.name === 'AbortError' ? 'timeout' : e.message);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// Розшифровує голосове (base64) у текст. Повертає рядок, '' якщо мови немає, або null при помилці.
async function aiTranscribe(base64, mimeType) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) return null;
  const model = process.env.GEMINI_MODEL || 'gemini-flash-lite-latest';
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 20000);
  try {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST',
      signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        contents: [{
          role: 'user',
          parts: [
            { inlineData: { mimeType, data: base64 } },
            { text: 'Розшифруй це голосове повідомлення дослівно, мовою оригіналу (зазвичай українська). Поверни лише текст, без лапок і коментарів. Якщо мови не чути — поверни порожній рядок.' },
          ],
        }],
        generationConfig: { temperature: 0 },
      }),
    });
    const data = await r.json().catch(() => null);
    if (!r.ok || !data) {
      console.error('Gemini audio error', r.status, data && data.error && data.error.message);
      return null;
    }
    const c = data.candidates && data.candidates[0];
    if (!c || !c.content) return '';
    return (c.content.parts || []).map((p) => p.text || '').join('').trim().replace(/^["«]|["»]$/g, '').slice(0, 2000);
  } catch (e) {
    console.error('Gemini audio failed', e.name === 'AbortError' ? 'timeout' : e.message);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { aiParse, aiTranscribe };
