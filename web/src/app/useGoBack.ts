import { useCallback } from 'react';
import { useNavigate } from 'react-router';

/**
 * After an action on an item (a decision, sending, completing), the person lands on their
 * Self portal at once: what is left to do is there. Lists refresh behind it.
 */
export function useGoBack(home = '/tasks/inbox'): () => void {
  const navigate = useNavigate();
  return useCallback(() => void navigate(home, { replace: true }), [navigate, home]);
}
