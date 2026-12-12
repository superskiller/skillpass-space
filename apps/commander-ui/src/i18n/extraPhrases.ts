import de from "./phrases/de.json";
import es from "./phrases/es.json";
import ro from "./phrases/ro.json";
import sk from "./phrases/sk.json";
import sr from "./phrases/sr.json";
import tr from "./phrases/tr.json";

export type ExtraPhraseLocale = "de" | "es" | "tr" | "ro" | "sk" | "sr";

export const EXTRA_PHRASES: Record<ExtraPhraseLocale, Record<string, string>> = {
  de,
  es,
  tr,
  ro,
  sk,
  sr,
};

export function isExtraPhraseLocale(code: string): code is ExtraPhraseLocale {
  return Object.prototype.hasOwnProperty.call(EXTRA_PHRASES, code);
}
