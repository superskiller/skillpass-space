import React, { createContext, useCallback, useContext, useEffect, useState } from "react";
import { api } from "../api/client";
import type { CustomLocale } from "../types/api";
import {
  BUILTIN_LANGUAGE_META,
  bcp47ForLang,
  ensureExtraPhrasesLoaded,
  isBuiltinLocale,
  isExtraPhraseLocale,
  isExtraPhrasesLoaded,
  isRtlLocale,
  translateKey,
  translatePair,
  translateTemplate,
  type TemplateParams,
  type TranslationKey,
} from "./core";

export { translatePair, translateTemplate, type TemplateParams };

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
  trf: (huTpl: string, enTpl: string, params: TemplateParams) => string;
  saveCustomLocale: (code: string, name: string, strings: Record<string, string>) => Promise<void>;
  deleteCustomLocale: (code: string) => Promise<void>;
  reloadCustomLocales: () => Promise<void>;
}

const I18nContext = createContext<I18nContextValue | null>(null);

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

export const I18nProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [lang, setLangState] = useState<string>(() => getActiveUiLang());
  const [customLocales, setCustomLocales] = useState<CustomLocale[]>([]);
  const [phraseRev, setPhraseRev] = useState(0);

  useEffect(() => {
    if (!isExtraPhraseLocale(lang) || isExtraPhrasesLoaded(lang)) return;
    let active = true;
    void ensureExtraPhrasesLoaded(lang).then((loaded) => {
      if (active && loaded) {
        setPhraseRev((v) => v + 1);
      }
    });
    return () => {
      active = false;
    };
  }, [lang]);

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
    if (isExtraPhraseLocale(code) && !isExtraPhrasesLoaded(code)) {
      void ensureExtraPhrasesLoaded(code).then((loaded) => {
        if (loaded) setPhraseRev((v) => v + 1);
      });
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
      document.documentElement.dir = isRtlLocale(lang) ? "rtl" : "ltr";
    }
  }, [bcp47, lang]);

  const t = useCallback(
    (key: TranslationKey): string => {
      const custom = customLocales.find((l) => l.code === lang);
      return translateKey(lang, key, custom?.strings);
    },
    [customLocales, lang]
  );

  const tr = useCallback(
    (hu: string, en: string): string => {
      void phraseRev;
      const custom = customLocales.find((l) => l.code === lang);
      return translatePair(lang, hu, en, custom?.strings);
    },
    [customLocales, lang, phraseRev]
  );

  const trf = useCallback(
    (huTpl: string, enTpl: string, params: TemplateParams): string => {
      void phraseRev;
      const custom = customLocales.find((l) => l.code === lang);
      return translateTemplate(lang, huTpl, enTpl, params, custom?.strings);
    },
    [customLocales, lang, phraseRev]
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
        trf,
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
