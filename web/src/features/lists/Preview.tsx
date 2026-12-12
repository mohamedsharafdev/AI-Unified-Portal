import { useMediaQuery } from '@mantine/hooks';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useSearchParams } from 'react-router';
import { RequestView } from '../request/RequestPage';
import classes from './TaskListPage.module.css';

/**
 * Quick view for a list of requests: on a wide screen a click opens the request beside the list
 * (kept in the address as ?open=…, so Back closes it); on smaller screens it opens the request page.
 */
export function usePreview() {
  const wide = useMediaQuery('(min-width: 75em)', false, { getInitialValueInEffect: false });
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const openId = params.get('open');
  const set = (id: string | null) =>
    setParams(
      (p) => {
        const next = new URLSearchParams(p);
        if (id) next.set('open', id);
        else next.delete('open');
        return next;
      },
      { replace: !!openId && !!id },
    );
  return {
    openId,
    open: (id: string) => (wide ? set(id) : navigate(`/requests/${id}`)),
    close: () => set(null),
  };
}

export function PreviewLayout({ openId, onClose, children }: { openId: string | null; onClose: () => void; children: ReactNode }) {
  const { t } = useTranslation();
  return (
    <div className={classes.layout} data-pane={openId ? '' : undefined}>
      <div className={classes.listColumn}>{children}</div>
      {openId && (
        <aside className={classes.pane} aria-label={t('inbox.previewLabel')}>
          <RequestView key={openId} id={openId} variant="pane" onClose={onClose} />
        </aside>
      )}
    </div>
  );
}
