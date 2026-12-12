export type ExtraPhraseLocale = "de" | "es" | "tr" | "ro" | "sk" | "sr";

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
};

export const EXTRA_PHRASES: Record<ExtraPhraseLocale, Record<string, string>> = {
  de: {},
  es: {},
  tr: {},
  ro: {},
  sk: {},
  sr: {},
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
