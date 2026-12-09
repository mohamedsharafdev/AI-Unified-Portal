import { useEffect } from 'react';

/** Single-line inputs where Enter means "done with this field". */
const TEXT_TYPES = new Set(['text', 'search', 'email', 'number', 'tel', 'url', 'password', 'date', 'time', 'datetime-local', 'month']);

/** A filled (primary) button that can be pressed now. */
const PRIMARY = '.mantine-Button-root:not([data-variant]), .mantine-Button-root[data-variant="filled"]';

function usable(b: HTMLButtonElement): boolean {
  return !b.disabled && !b.hasAttribute('data-disabled') && !b.hasAttribute('data-loading') && b.dataset.enter !== 'skip' && b.offsetParent !== null;
}

/**
 * Enter in a text field presses the primary button of the card, dialog or page section around it,
 * as a form would. The nearest area with exactly one primary button wins; where two primary
 * buttons compete (approve or reject, say) Enter does nothing, so it never picks one for you.
 * Real forms, text areas and open dropdowns keep their own Enter.
 */
export function EnterToSubmit() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || e.defaultPrevented || e.isComposing || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return;
      const input = e.target;
      if (!(input instanceof HTMLInputElement) || !TEXT_TYPES.has(input.type) || input.readOnly) return;
      if (input.form) return; // a real form submits itself
      if (input.getAttribute('role') === 'combobox' || input.hasAttribute('aria-haspopup') || input.getAttribute('aria-expanded') === 'true') return;
      for (let area = input.parentElement; area && area !== document.body; area = area.parentElement) {
        const buttons = [...area.querySelectorAll<HTMLButtonElement>(PRIMARY)].filter(usable);
        if (buttons.length === 0) continue;
        if (buttons.length === 1) {
          e.preventDefault();
          buttons[0]!.click();
        }
        return;
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  return null;
}
