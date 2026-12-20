import { getLanguage } from "./i18n";

export function formatDate(isoString: string, lang = getLanguage()): string {
  const date = new Date(isoString);
  const locale = lang === "zh" ? "zh-CN" : lang === "ar" ? "ar-SA" : lang === "en" ? "en-US" : lang;
  return date.toLocaleString(locale, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function truncate(text: string, max: number): string {
  return text.length > max ? `${text.substring(0, max)}...` : text;
}
