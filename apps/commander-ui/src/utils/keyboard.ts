/**
 * Checks whether a keyboard event is currently inside an IME composition session,
 * including Safari/WebKit's keyCode 229 fallback on Enter confirmation.
 */
export function isImeComposing(event: {
  keyCode?: number;
  nativeEvent?: { isComposing?: boolean; keyCode?: number };
}): boolean {
  return Boolean(
    event.nativeEvent?.isComposing ||
      event.keyCode === 229 ||
      event.nativeEvent?.keyCode === 229
  );
}

/**
 * Returns true when an Enter key press should submit/confirm (ignoring Shift+Enter and IME composition).
 */
export function isEnterSubmit(
  event: {
    key: string;
    shiftKey?: boolean;
    keyCode?: number;
    nativeEvent?: { isComposing?: boolean; keyCode?: number };
  },
  allowShift = false
): boolean {
  if (event.key !== "Enter") return false;
  if (!allowShift && event.shiftKey) return false;
  return !isImeComposing(event);
}
