import { createContext, type MouseEvent, useContext } from 'react';

/** Set by a page that can show a request beside its lists (the home page): one click there opens the quick view. */
export const QuickOpenContext = createContext<((id: string, full?: boolean) => void) | null>(null);

/** onClick for a link to a request: one click opens the quick view where there is one, a double click the full page. */
export function useQuickOpen() {
  const open = useContext(QuickOpenContext);
  return (id: string) => (e: MouseEvent) => {
    if (!open || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    open(id, e.detail >= 2);
  };
}
