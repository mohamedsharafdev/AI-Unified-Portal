import { useCallback } from 'react';
import { useNavigate } from 'react-router';

/**
 * After an action on an item (a decision, sending, completing), the person goes back to where
 * they came from: the page before in this tab, else their inbox (opened from a link or a new tab).
 */
export function useGoBack(fallback = '/tasks/inbox'): () => void {
  const navigate = useNavigate();
  return useCallback(() => {
    // The router numbers its own entries in history.state.idx: above 0, the page before is the portal's.
    const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0;
    if (idx > 0) void navigate(-1);
    else void navigate(fallback, { replace: true });
  }, [navigate, fallback]);
}
