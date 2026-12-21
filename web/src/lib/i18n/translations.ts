import { en } from "./en";
import { de } from "./de";
import { zh } from "./zh";
import { ar } from "./ar";
import { tr } from "./tr";
import { nl } from "./nl";
import { fr } from "./fr";

export const translations = { en, de, zh, ar, tr, nl, fr } as const;
export type Lang = keyof typeof translations;
export type TranslationKey = keyof typeof translations.en;
