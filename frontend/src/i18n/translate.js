// translate.js: look up a message outside React (the API client has no hooks). Reads the language
// the person chose (same storage key as LocaleProvider), then English, then the key itself.
import messages from "../../../shared/i18n/messages.json";

const STORAGE_KEY = "jjcr.locale.v1";

export function translate(key, values = {}) {
  let locale = "en";
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved && messages[saved]) locale = saved;
  } catch {
    // storage blocked: English
  }
  const template = messages[locale]?.[key] ?? messages.en[key] ?? key;
  return template.replace(/\{(\w+)\}/g, (placeholder, name) => (Object.hasOwn(values, name) ? String(values[name]) : placeholder));
}
