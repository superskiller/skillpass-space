import React, { createContext, useCallback, useContext, useEffect, useState } from "react";
import { api } from "../api/client";
import type { CustomLocale } from "../types/api";
import { EXTRA_PHRASES, type ExtraPhraseLocale } from "./extraPhrases";
import {
  BUILTIN_LANGUAGE_META,
  BUILTIN_LOCALES,
  bcp47ForLang,
  isBuiltinLocale,
  type TranslationKey,
} from "./locales";

export interface LanguageOption {
  code: string;
  name: string;
  englishName?: string;
  region?: string;
  builtin: boolean;
}

interface I18nContextValue {
  lang: string;
  isHu: boolean;
  bcp47: string;
  setLang: (code: string) => void;
  languages: LanguageOption[];
  customLocales: CustomLocale[];
  t: (key: TranslationKey) => string;
  tr: (hu: string, en: string) => string;
  saveCustomLocale: (code: string, name: string, strings: Record<string, string>) => Promise<void>;
  deleteCustomLocale: (code: string) => Promise<void>;
  reloadCustomLocales: () => Promise<void>;
}

const I18nContext = createContext<I18nContextValue | null>(null);

function isExtraPhraseLocale(code: string): code is ExtraPhraseLocale {
  return Object.prototype.hasOwnProperty.call(EXTRA_PHRASES, code);
}

/**
 * Pure translation helper usable outside React hooks (workers, WebRTC, codecs).
 * Reads active locale or resolves `hu` vs `en` (+ built-in `de`/`es`/`tr`/`ro`/`sk`/`sr` phrase table).
 */
export function getActiveUiLang(): string {
  try {
    if (typeof localStorage !== "undefined") {
      return localStorage.getItem("filepass2-lang") || "hu";
    }
  } catch {
    // ignore in restricted worker/test contexts
  }
  return "hu";
}

export function translatePair(
  lang: string,
  hu: string,
  en: string,
  customStrings?: Record<string, string>
): string {
  if (lang === "hu") return hu;
  if (customStrings) {
    if (customStrings[en]) return customStrings[en];
    if (customStrings[hu]) return customStrings[hu];
  }
  if (isExtraPhraseLocale(lang)) {
    const localized = EXTRA_PHRASES[lang][en];
    if (localized) return localized;
  }
  return en;
}

export const I18nProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [lang, setLangState] = useState<string>(() => getActiveUiLang());
  const [customLocales, setCustomLocales] = useState<CustomLocale[]>([]);

  const reloadCustomLocales = useCallback(async () => {
    try {
      const list = await api.listLocales();
      setCustomLocales(list);
    } catch {
      // daemon may not be ready on initial render
    }
  }, []);

  useEffect(() => {
    reloadCustomLocales();
  }, [reloadCustomLocales]);

  const setLang = useCallback((code: string) => {
    setLangState(code);
    try {
      localStorage.setItem("filepass2-lang", code);
    } catch {
      // ignore
    }
  }, []);

  const saveCustomLocale = useCallback(
    async (code: string, name: string, strings: Record<string, string>) => {
      const saved = await api.upsertLocale(code, { name, strings });
      setCustomLocales((prev) => {
        const idx = prev.findIndex((l) => l.code === saved.code);
        if (idx >= 0) {
          const next = [...prev];
          next[idx] = saved;
          return next;
        }
        return [...prev, saved].sort((a, b) => a.code.localeCompare(b.code));
      });
    },
    []
  );

  const deleteCustomLocale = useCallback(
    async (code: string) => {
      await api.deleteLocale(code);
      setCustomLocales((prev) => prev.filter((l) => l.code !== code));
      if (lang === code) setLang("hu");
    },
    [lang, setLang]
  );

  const builtinLanguages: LanguageOption[] = BUILTIN_LANGUAGE_META.map((m) => ({
    code: m.code,
    name: m.name,
    englishName: m.englishName,
    region: m.region,
    builtin: true,
  }));
  const languages: LanguageOption[] = [
    ...builtinLanguages,
    ...customLocales
      .filter((l) => !isBuiltinLocale(l.code))
      .map((l) => ({ code: l.code, name: l.name, builtin: false })),
  ];

  const bcp47 = bcp47ForLang(lang);
  const isHu = lang === "hu";

  useEffect(() => {
    if (typeof document !== "undefined") {
      document.documentElement.lang = bcp47;
    }
  }, [bcp47]);

  const t = useCallback(
    (key: TranslationKey): string => {
      const custom = customLocales.find((l) => l.code === lang);
      if (custom && custom.strings[key]) {
        return custom.strings[key];
      }
      if (isBuiltinLocale(lang)) {
        return BUILTIN_LOCALES[lang][key];
      }
      return BUILTIN_LOCALES.en[key] ?? BUILTIN_LOCALES.hu[key];
    },
    [customLocales, lang]
  );

  const tr = useCallback(
    (hu: string, en: string): string => {
      const custom = customLocales.find((l) => l.code === lang);
      return translatePair(lang, hu, en, custom?.strings);
    },
    [customLocales, lang]
  );

  return (
    <I18nContext.Provider
      value={{
        lang,
        isHu,
        bcp47,
        setLang,
        languages,
        customLocales,
        t,
        tr,
        saveCustomLocale,
        deleteCustomLocale,
        reloadCustomLocales,
      }}
    >
      {children}
    </I18nContext.Provider>
  );
};

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) throw new Error("useI18n must be used inside I18nProvider");
  return ctx;
}
