import {
  ackRecordPassInAppInsert,
  setRecordPassInAppEditable,
} from "../api/client";
import { smartJoinInsertedText } from "./recordpassHelpers";

interface TrackedTarget {
  el: HTMLTextAreaElement | HTMLInputElement | HTMLElement;
  isContentEditable: boolean;
  selectionStart: number;
  selectionEnd: number;
  contextHint: string;
  updatedAtMs: number;
}

const TEXT_INPUT_TYPES = new Set([
  "",
  "text",
  "search",
  "email",
  "url",
  "tel",
]);

function isEditableElement(el: EventTarget | null): el is HTMLTextAreaElement | HTMLInputElement | HTMLElement {
  if (!(el instanceof HTMLElement)) return false;
  if (el.tagName === "TEXTAREA") {
    const ta = el as HTMLTextAreaElement;
    return !ta.disabled && !ta.readOnly;
  }
  if (el.tagName === "INPUT") {
    const inp = el as HTMLInputElement;
    return !inp.disabled && !inp.readOnly && TEXT_INPUT_TYPES.has((inp.type || "").toLowerCase());
  }
  return el.isContentEditable;
}

function readContextHint(el: HTMLElement): string {
  let raw = "";
  if (el.tagName === "TEXTAREA" || el.tagName === "INPUT") {
    raw = (el as HTMLTextAreaElement | HTMLInputElement).value || "";
  } else {
    raw = el.textContent || "";
  }
  const compact = raw.replace(/\s+/g, " ").trim();
  return compact.length > 120 ? compact.slice(-120) : compact;
}

function insertIntoTextControl(
  el: HTMLTextAreaElement | HTMLInputElement,
  start: number,
  end: number,
  rawInsert: string
): boolean {
  const val = el.value ?? "";
  const s = Math.max(0, Math.min(val.length, start));
  const e = Math.max(s, Math.min(val.length, end));
  const before = val.slice(0, s);
  const after = val.slice(e);
  const textToInsert = smartJoinInsertedText(before, rawInsert);
  const nextVal = `${before}${textToInsert}${after}`;
  const proto =
    el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const nativeSetter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  if (nativeSetter) {
    nativeSetter.call(el, nextVal);
  } else {
    el.value = nextVal;
  }
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
  const nextCaret = before.length + textToInsert.length;
  try {
    el.focus({ preventScroll: false });
    el.setSelectionRange(nextCaret, nextCaret);
  } catch {
    // ignore focus/selection errors on detached controls
  }
  return true;
}

/**
 * Installs a global tracker in the `main` window that remembers the last focused
 * `<textarea>`, text-like `<input>`, or `[contenteditable]` control and its caret position.
 * This ensures Orb / hotkey dictation can seamlessly continue typing inside NotesPass
 * (and any other SkillPass Space module) even after focus briefly moved to the floating pill.
 */
export function installRecordPassInAppTargetTracker(): () => void {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return () => {};
  }

  let target: TrackedTarget | null = null;
  let lastSyncedActive = false;
  let lastSyncedHint = "";
  let unlistenInsert: (() => void) | null = null;
  let disposed = false;

  const syncToNative = () => {
    const connected = Boolean(target && target.el.isConnected);
    const active = connected;
    const hint = connected && target ? target.contextHint : "";
    if (active !== lastSyncedActive || hint !== lastSyncedHint) {
      lastSyncedActive = active;
      lastSyncedHint = hint;
      void setRecordPassInAppEditable(active, hint);
    }
  };

  const captureFromEl = (el: HTMLElement) => {
    if (!isEditableElement(el)) return;
    const isCE = el.isContentEditable && el.tagName !== "TEXTAREA" && el.tagName !== "INPUT";
    let start = 0;
    let end = 0;
    if (!isCE) {
      const ctrl = el as HTMLTextAreaElement | HTMLInputElement;
      start = ctrl.selectionStart ?? ctrl.value.length;
      end = ctrl.selectionEnd ?? start;
    }
    target = {
      el,
      isContentEditable: isCE,
      selectionStart: start,
      selectionEnd: end,
      contextHint: readContextHint(el),
      updatedAtMs: Date.now(),
    };
    syncToNative();
  };

  const onFocusIn = (ev: FocusEvent) => {
    if (isEditableElement(ev.target)) {
      captureFromEl(ev.target);
    }
  };

  const onInteraction = (ev: Event) => {
    if (isEditableElement(ev.target)) {
      captureFromEl(ev.target);
    } else if (target && !target.el.isConnected) {
      target = null;
      syncToNative();
    }
  };

  const observer = new MutationObserver(() => {
    if (target && !target.el.isConnected) {
      target = null;
      syncToNative();
    }
  });
  if (document.body) {
    observer.observe(document.body, { childList: true, subtree: true });
  }

  document.addEventListener("focusin", onFocusIn, true);
  document.addEventListener("keyup", onInteraction, true);
  document.addEventListener("mouseup", onInteraction, true);
  document.addEventListener("select", onInteraction, true);
  document.addEventListener("input", onInteraction, true);

  if (window.__TAURI_INTERNALS__) {
    import("@tauri-apps/api/event")
      .then(({ listen }) =>
        listen<{ request_id: string; text: string }>("recordpass-insert-text", (ev) => {
          const reqId = ev.payload?.request_id || "";
          const rawText = ev.payload?.text || "";
          let inserted = false;
          try {
            const activeEl = document.activeElement;
            if (isEditableElement(activeEl)) {
              captureFromEl(activeEl);
            }
            if (target && target.el.isConnected && rawText) {
              if (target.isContentEditable) {
                target.el.focus();
                inserted = document.execCommand("insertText", false, rawText);
              } else {
                const ctrl = target.el as HTMLTextAreaElement | HTMLInputElement;
                inserted = insertIntoTextControl(
                  ctrl,
                  target.selectionStart,
                  target.selectionEnd,
                  rawText
                );
                if (inserted) {
                  captureFromEl(ctrl);
                }
              }
            }
          } catch {
            inserted = false;
          }
          if (reqId) {
            void ackRecordPassInAppInsert(reqId, inserted);
          }
        })
      )
      .then((fn) => {
        if (disposed) {
          fn();
        } else {
          unlistenInsert = fn;
        }
      })
      .catch(() => {
        // ignore in web mode / non-main windows
      });
  }

  return () => {
    disposed = true;
    unlistenInsert?.();
    observer.disconnect();
    document.removeEventListener("focusin", onFocusIn, true);
    document.removeEventListener("keyup", onInteraction, true);
    document.removeEventListener("mouseup", onInteraction, true);
    document.removeEventListener("select", onInteraction, true);
    document.removeEventListener("input", onInteraction, true);
    void setRecordPassInAppEditable(false, "");
  };
}
