import {
  EXTRA_PHRASES,
  ensureExtraPhrasesLoaded,
  isExtraPhraseLocale,
  isExtraPhrasesLoaded,
  preloadAllExtraPhrases,
  type ExtraPhraseLocale,
} from "./extraPhrases";
import {
  BUILTIN_LANGUAGE_META,
  BUILTIN_LOCALES,
  bcp47ForLang,
  isBuiltinLocale,
  isRtlLocale,
  type BuiltinLocaleCode,
  type TranslationKey,
} from "./locales";

export {
  BUILTIN_LANGUAGE_META,
  BUILTIN_LOCALES,
  bcp47ForLang,
  ensureExtraPhrasesLoaded,
  EXTRA_PHRASES,
  isBuiltinLocale,
  isExtraPhraseLocale,
  isExtraPhrasesLoaded,
  isRtlLocale,
  preloadAllExtraPhrases,
  type BuiltinLocaleCode,
  type ExtraPhraseLocale,
  type TranslationKey,
};

export type TemplateParams =
  | Record<string, string | number | boolean | null | undefined>
  | ReadonlyArray<string | number | boolean | null | undefined>;

/**
 * Pure bilingual + 6-extra-locale translator usable outside React hooks (workers, WebRTC, codecs, tests).
 */
export function translatePair(
  lang: string,
  hu: string,
  en: string,
  customStrings?: Record<string, string>
): string {
  if (customStrings) {
    if (customStrings[en]) return customStrings[en];
    if (customStrings[hu]) return customStrings[hu];
  }
  if (lang === "hu") return hu;
  if (isExtraPhraseLocale(lang)) {
    const localized = EXTRA_PHRASES[lang][en];
    if (localized) return localized;
  }
  return en;
}

/**
 * Translates a parameterized template pair (`{0}`, `{1}`, `{name}`) and substitutes placeholders safely.
 */
export function translateTemplate(
  lang: string,
  huTpl: string,
  enTpl: string,
  params: TemplateParams,
  customStrings?: Record<string, string>
): string {
  const resolved = translatePair(lang, huTpl, enTpl, customStrings);
  const isArr = Array.isArray(params);
  return resolved.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, key) => {
    if (isArr) {
      const idx = Number(key);
      if (Number.isInteger(idx) && idx >= 0 && idx < params.length) {
        const val = params[idx];
        return val === null || val === undefined ? "" : String(val);
      }
      return match;
    }
    if (Object.prototype.hasOwnProperty.call(params, key)) {
      const val = (params as Record<string, string | number | boolean | null | undefined>)[key];
      return val === null || val === undefined ? "" : String(val);
    }
    return match;
  });
}

/**
 * Resolves a translation key across custom overrides and built-in locales.
 */
export function translateKey(
  lang: string,
  key: TranslationKey,
  customStrings?: Record<string, string>
): string {
  if (customStrings && customStrings[key]) {
    return customStrings[key];
  }
  if (isBuiltinLocale(lang)) {
    return BUILTIN_LOCALES[lang][key];
  }
  return BUILTIN_LOCALES.en[key] ?? BUILTIN_LOCALES.hu[key];
}
