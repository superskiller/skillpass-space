export type ExtraPhraseLocale =
  | "de"
  | "es"
  | "tr"
  | "ro"
  | "sk"
  | "sr"
  | "he"
  | "ar"
  | "fr"
  | "ru"
  | "uk"
  | "pl"
  | "cs"
  | "el"
  | "pt"
  | "zh"
  | "hi"
  | "bn"
  | "ja"
  | "ko"
  | "it"
  | "vi"
  | "nl"
  | "da"
  | "no"
  | "sv"
  | "bg"
  | "hr";

const EXTRA_PHRASE_LOADERS: Record<
  ExtraPhraseLocale,
  () => Promise<{ default: Record<string, string> }>
> = {
  de: () => import("./phrases/de.json"),
  es: () => import("./phrases/es.json"),
  tr: () => import("./phrases/tr.json"),
  ro: () => import("./phrases/ro.json"),
  sk: () => import("./phrases/sk.json"),
  sr: () => import("./phrases/sr.json"),
  he: () => import("./phrases/he.json"),
  ar: () => import("./phrases/ar.json"),
  fr: () => import("./phrases/fr.json"),
  ru: () => import("./phrases/ru.json"),
  uk: () => import("./phrases/uk.json"),
  pl: () => import("./phrases/pl.json"),
  cs: () => import("./phrases/cs.json"),
  el: () => import("./phrases/el.json"),
  pt: () => import("./phrases/pt.json"),
  zh: () => import("./phrases/zh.json"),
  hi: () => import("./phrases/hi.json"),
  bn: () => import("./phrases/bn.json"),
  ja: () => import("./phrases/ja.json"),
  ko: () => import("./phrases/ko.json"),
  it: () => import("./phrases/it.json"),
  vi: () => import("./phrases/vi.json"),
  nl: () => import("./phrases/nl.json"),
  da: () => import("./phrases/da.json"),
  no: () => import("./phrases/no.json"),
  sv: () => import("./phrases/sv.json"),
  bg: () => import("./phrases/bg.json"),
  hr: () => import("./phrases/hr.json"),
};

export const EXTRA_PHRASES: Record<ExtraPhraseLocale, Record<string, string>> = {
  de: {},
  es: {},
  tr: {},
  ro: {},
  sk: {},
  sr: {},
  he: {},
  ar: {},
  fr: {},
  ru: {},
  uk: {},
  pl: {},
  cs: {},
  el: {},
  pt: {},
  zh: {},
  hi: {},
  bn: {},
  ja: {},
  ko: {},
  it: {},
  vi: {},
  nl: {},
  da: {},
  no: {},
  sv: {},
  bg: {},
  hr: {},
};

const loadedLocales = new Set<ExtraPhraseLocale>();
const inflightLocales = new Map<ExtraPhraseLocale, Promise<boolean>>();

export function isExtraPhraseLocale(code: string): code is ExtraPhraseLocale {
  return Object.prototype.hasOwnProperty.call(EXTRA_PHRASE_LOADERS, code);
}

export function isExtraPhrasesLoaded(code: string): boolean {
  return isExtraPhraseLocale(code) && loadedLocales.has(code);
}

export async function ensureExtraPhrasesLoaded(code: string): Promise<boolean> {
  if (!isExtraPhraseLocale(code)) return false;
  if (loadedLocales.has(code)) return true;
  const pending = inflightLocales.get(code);
  if (pending) return pending;
  const p = EXTRA_PHRASE_LOADERS[code]()
    .then((mod) => {
      EXTRA_PHRASES[code] = mod.default ?? (mod as unknown as Record<string, string>);
      loadedLocales.add(code);
      inflightLocales.delete(code);
      return true;
    })
    .catch(() => {
      inflightLocales.delete(code);
      return false;
    });
  inflightLocales.set(code, p);
  return p;
}

export async function preloadAllExtraPhrases(): Promise<void> {
  await Promise.all(
    (Object.keys(EXTRA_PHRASE_LOADERS) as ExtraPhraseLocale[]).map(ensureExtraPhrasesLoaded)
  );
}
