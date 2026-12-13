import { Center, Loader, Text } from '@mantine/core';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSession } from '../../app/session';
import classes from './MemoPage.module.css';

/**
 * The memo as it will be sent: the server fills the details into the Word file, adds the
 * approvals so far, and makes a PDF with the same engine as the final document; the pages are
 * drawn here with pdf.js, so nothing depends on the browser's own PDF viewer.
 */
export function MemoPreview({ id, stamp, version, fit, zoom = 1 }: { id: string; stamp: string; version?: number; fit: 'width' | 'page'; zoom?: number }) {
  const { api } = useSession();
  const pdf = useQuery({
    queryKey: ['cts', 'preview', id, stamp, version ?? 'current'],
    queryFn: async () => (await api.file(`/cts/letters/${id}/preview${version ? `?version=${version}` : ''}`)).blob.arrayBuffer(),
    staleTime: Infinity,
    retry: 1,
    // While a change is being filled in, the last pages stay on screen (no blank, no jump).
    placeholderData: keepPreviousData,
  });
  return <PdfPages data={pdf.data} loading={pdf.isLoading} updating={pdf.isPlaceholderData} error={pdf.isError && !pdf.data} fit={fit} zoom={zoom} />;
}

/** PDF pages drawn with pdf.js in the preview's scrollable region (the memo, or a PDF attachment). */
export function PdfPages({
  data,
  loading,
  updating,
  error,
  fit,
  zoom = 1,
}: {
  data?: ArrayBuffer;
  loading?: boolean;
  /** New pages are on their way; the ones shown stay until they are drawn. */
  updating?: boolean;
  error?: boolean;
  fit: 'width' | 'page';
  zoom?: number;
}) {
  const { t } = useTranslation();
  const host = useRef<HTMLDivElement>(null);
  const [pages, setPages] = useState(0);
  useEffect(() => {
    const el = host.current;
    if (!el || !data) return;
    let cancelled = false;
    void (async () => {
      const pdfjs = await import('pdfjs-dist');
      pdfjs.GlobalWorkerOptions.workerSrc = '/ocr/pdf.worker.min.mjs';
      const doc = await pdfjs.getDocument({ data: new Uint8Array(data.slice(0)) }).promise;
      if (cancelled) return;
      const canvases: HTMLCanvasElement[] = [];
      for (let n = 1; n <= doc.numPages; n++) {
        const page = await doc.getPage(n);
        const viewport = page.getViewport({ scale: 2 });
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(viewport.width);
        canvas.height = Math.round(viewport.height);
        canvas.className = classes.page!;
        canvas.setAttribute('role', 'img');
        canvas.setAttribute('aria-label', t('cts.preview.pageOf', { n, total: doc.numPages }));
        await page.render({ canvas, viewport }).promise;
        canvases.push(canvas);
      }
      if (cancelled) return;
      el.replaceChildren(...canvases);
      setPages(doc.numPages);
    })();
    return () => {
      cancelled = true;
    };
  }, [data, t]);

  return (
    // A scrollable region: reachable from the keyboard so the pages can be scrolled without a mouse.
    <div
      className={classes.canvas}
      data-fit={fit}
      style={{ '--zoom': zoom } as React.CSSProperties}
      tabIndex={0}
      role="region"
      aria-label={t('cts.preview.label')}
    >
      {loading && !data && (
        <Center className={classes.stageNote}>
          <Loader size="sm" />
        </Center>
      )}
      {error && (
        <Center className={classes.stageNote}>
          <Text c="dimmed" size="sm">
            {t('cts.preview.unavailable')}
          </Text>
        </Center>
      )}
      {/* No height of its own: showing it never moves the pages. */}
      <div className={classes.updatingRow} role="status">
        {updating && (
          <span className={classes.updating}>
            <Loader size={12} color="currentColor" />
            {t('cts.preview.updating')}
          </span>
        )}
      </div>
      <div ref={host} className={classes.pages} />
      {pages > 0 && <span className={classes.pageCount}>{t('cts.preview.pages', { count: pages })}</span>}
    </div>
  );
}
