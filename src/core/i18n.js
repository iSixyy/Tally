'use strict';
// The language of the app. The English text is the key; src/i18n/<language>.js has the
// translations, and what is missing there shows in English. The main process requires this
// file and the page loads it with a script tag, so both speak the same way.
//
// The language can change while Tally is open, so tr() must run when the text is shown, never
// while a file loads. A text in a table that is made at load goes in a getter, or in mark()
// and through tr() on its way to the screen.
/* exported I18N, tr, trn, mark */

const I18N = (() => {
  // english: how the language is called when Claude or a local model is told which one to write in.
  const LANGUAGES = { en: { name: 'English', english: 'English', locale: 'en-US' }, es: { name: 'Español', english: 'Spanish', locale: 'es-ES' } };
  const dictionaries = {};
  let language = 'en';
  let messages = {};

  // {name} takes its value from `values`. "Open##state" is just "Open" on screen: the note
  // after ## tells two uses of one word apart, for languages that need two words.
  function tr(text, values) {
    const found = messages[text] || String(text).replace(/##.*$/, '');
    return values ? found.replace(/\{(\w+)\}/g, (all, k) => (k in values ? String(values[k]) : all)) : found;
  }

  // One or several: trn(3, '{n} chat', '{n} chats') -> "3 chats".
  const trn = (n, one, other, values) => tr(Number(n) === 1 ? one : other, { n: number(n), ...values });

  // For a text that is translated later. It only tells the tests that it needs a translation.
  const mark = (text) => text;

  // The name of a limit. Readings are saved with the English one, so it is translated when shown.
  function limit(label) {
    const weekly = /^Weekly · (.+)$/.exec(label || '');
    return messages[label] || (weekly ? tr('Weekly · {name}', { name: weekly[1] }) : label || '');
  }

  // "1,234.5" in English, "1.234,5" in Spanish. digits: decimals to keep, always shown.
  function number(n, digits = 0) {
    return Number(n).toLocaleString(LANGUAGES[language].locale, { minimumFractionDigits: digits, maximumFractionDigits: digits });
  }

  // "88.5K", "1.2M", "1.23B". A Spanish billion is a thousand times bigger, so there millions go on.
  function compact(n) {
    if (n >= 999.5e6 && language === 'en') return number(n / 1e9, 2) + 'B';
    if (n >= 999.5e3) return number(n / 1e6, n >= 1e8 ? 0 : 1) + 'M';
    if (n >= 1e3) return number(n / 1e3, n >= 1e5 ? 0 : 1) + 'K';
    return String(Math.round(n));
  }

  // Shorter, for sentences: "17K", "1.2M".
  function about(n) {
    if (n >= 999.5e3) return number(n / 1e6, 1) + 'M';
    return n >= 1e3 ? number(n / 1e3) + 'K' : String(Math.round(n));
  }

  // US dollars: "$0.55", "0,55 $". unit goes after the number: "$1.2K", "1,2K $".
  function money(n, digits = 2, unit = '') {
    const text = number(Math.abs(n), digits) + unit;
    return (n < 0 ? '-' : '') + (language === 'es' ? `${text}\u00a0$` : `$${text}`);
  }

  const date = (when, options) => new Date(when).toLocaleString(LANGUAGES[language].locale, options);
  const time = (when) => date(when, { hour: 'numeric', minute: '2-digit' });
  const hour = (when) => (language === 'en' ? date(when, { hour: 'numeric' }) : time(when)); // "3 PM", "15:00"
  const dayTime = (when) => date(when, { weekday: 'short', hour: 'numeric', minute: '2-digit' });
  // The day of a "2026-12-28" key. Noon, so that no time zone moves it to another day.
  const day = (key, options = { weekday: 'long', month: 'short', day: 'numeric' }) => date(key + 'T12:00:00', options);

  // "a, b and c"
  const list = (items) => new Intl.ListFormat(LANGUAGES[language].locale, { type: 'conjunction' }).format(items.map(String));

  const has = (lang) => Object.hasOwn(LANGUAGES, lang);

  // The language for a choice in Settings; "system" takes the first one of Windows' list that
  // Tally has (preferred: "es-ES", "en-US"…, in order).
  function pick(choice, preferred = []) {
    if (has(choice)) return choice;
    return preferred.map((code) => String(code).split('-')[0].toLowerCase()).find(has) || 'en';
  }

  // src/i18n/<language>.js adds its texts in the page; the main process adds them itself.
  function add(lang, dictionary) { dictionaries[lang] = dictionary; }

  function use(lang) {
    language = has(lang) ? lang : 'en';
    messages = dictionaries[language] || {};
  }

  return {
    LANGUAGES, tr, trn, mark, limit, number, compact, about, money, date, time, hour, dayTime, day, list, pick, add, use,
    get language() { return language; },
    get locale() { return LANGUAGES[language].locale; },
  };
})();
const { tr, trn, mark } = I18N;

if (typeof module !== 'undefined') module.exports = I18N;
