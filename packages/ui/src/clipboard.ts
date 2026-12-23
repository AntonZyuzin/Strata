/**
 * Copies text from a click handler. WKWebView on a custom scheme may refuse the
 * async Clipboard API, and a page over plain HTTP from another machine has none
 * (11 §8.1): the old `execCommand` path is the fallback; the caller shows the
 * text for manual copy when both fail.
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // The copy needs the focus for a moment: a window whose `Esc` and `Tab` it
    // hears has to have it back.
    const had = document.activeElement;
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    try {
      return document.execCommand('copy');
    } catch {
      return false;
    } finally {
      area.remove();
      if (had instanceof HTMLElement) had.focus({ preventScroll: true });
    }
  }
}
