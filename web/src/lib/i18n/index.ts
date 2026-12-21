import type { Lang, TranslationKey } from "./translations";
import { en } from "./en";

const loaders = {
  en: async () => en,
  de: async () => (await import("./de")).de,
  zh: async () => (await import("./zh")).zh,
  ar: async () => (await import("./ar")).ar,
  tr: async () => (await import("./tr")).tr,
  nl: async () => (await import("./nl")).nl,
  fr: async () => (await import("./fr")).fr,
} satisfies Record<Lang, () => Promise<Record<TranslationKey, string>>>;
const LANGS = Object.keys(loaders) as Lang[];
const translations: Partial<Record<Lang, Record<string, string>>> = { en };
export type TranslateFn = (
  key: TranslationKey | string,
  params?: Record<string, string | number>
) => string;

function readLang(): Lang {
  if (typeof window === "undefined") return "en";
  let stored;
  try {
    stored = localStorage.getItem("opencode-mem-lang");
  } catch {
    return "en";
  }
  if (stored && Object.hasOwn(loaders, stored)) return stored as Lang;
  return "en";
}

let currentLang: Lang = "en";
let requested: Lang = currentLang;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

function applyLang(lang: Lang) {
  currentLang = lang;
  if (typeof document !== "undefined") {
    try {
      localStorage.setItem("opencode-mem-lang", lang);
    } catch {
      /* Storage may be disabled. */
    }
    document.documentElement.dir = lang === "ar" ? "rtl" : "ltr";
    document.documentElement.lang = lang;
  }
  emit();
}

export function subscribeLanguage(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getLanguage(): Lang {
  return currentLang;
}

export async function setLanguage(lang: Lang): Promise<Lang> {
  requested = lang;
  try {
    translations[lang] ??= await loaders[lang]();
  } catch (error) {
    console.warn("Could not load language", lang, error);
    if (requested === lang) requested = currentLang;
    return currentLang;
  }
  if (requested === lang) applyLang(lang);
  return currentLang;
}

export function initLanguage() {
  return setLanguage(readLang());
}

export function cycleLanguage() {
  return setLanguage(LANGS[(LANGS.indexOf(requested) + 1) % LANGS.length] ?? "en");
}

export function t(
  key: TranslationKey | string,
  params: Record<string, string | number> = {},
  lang: Lang = getLanguage()
): string {
  let text = translations[lang]?.[key] || (en as Record<string, string>)[key] || key;

  for (const [k, v] of Object.entries(params)) {
    text = text.replace(new RegExp(`\\{${k}\\}`, "g"), String(v));
  }
  return text;
}
