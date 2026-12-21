import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

// Franc also reports individual languages where the UI expects a macrolanguage.
const FALLBACK_MAP: Record<string, string> = {
  cmn: "zh",
  yue: "zh",
  arb: "ar",
  arz: "ar",
  hbs: "sh",
};

type FrancDetect = (text: string, options?: { minLength?: number }) => string;
let francDetect: FrancDetect | undefined;
let names: Intl.DisplayNames | undefined;

export function detectLanguage(text: string): string {
  if (!text?.trim()) return "en";
  francDetect ??= require("franc-min").franc as FrancDetect;
  const detected = francDetect(text, { minLength: 5 });
  if (detected === "und") return "en";
  const language = FALLBACK_MAP[detected] ?? new Intl.Locale(detected).language;
  return language.length === 2 ? language : "en";
}

export function getLanguageName(code: string): string {
  if (!/^[a-z]{2,3}$/i.test(code)) return "English";
  const language = code.toLowerCase();
  if (language === "en" || language === "und") return "English";
  if (language === "zh") return "Chinese";
  if (language === "hbs" || language === "sh") return "Serbo-Croatian";
  names ??= new Intl.DisplayNames("en", { type: "language", fallback: "none" });
  return names.of(language) ?? "English";
}
