import { useQueries, useQueryClient } from '@tanstack/react-query';
import { useSession } from '../../app/session';
import { uploadFile, useAttachments } from '../service/AttachmentField';

/**
 * A memo's attachments, kept on the server (scanned, then visible to everyone who can open the memo).
 * The clean ones are fetched as files so the page can preview them and attach them to an email.
 */
export function useMemoFiles(memoId: string) {
  const { api } = useSession();
  const qc = useQueryClient();
  const list = useAttachments(memoId);
  const clean = (list.data ?? []).filter((a) => a.status === 'clean');
  const loaded = useQueries({
    queries: clean.map((a) => ({
      queryKey: ['attachments', 'file', a.id],
      staleTime: Infinity,
      gcTime: 10 * 60_000,
      queryFn: async () => {
        const { url } = await api.get<{ url: string }>(`/attachments/${a.id}/link`);
        const r = await fetch(url);
        if (!r.ok) throw new Error(`file ${r.status}`);
        return new File([await r.blob()], a.fileName, { type: a.contentType });
      },
    })),
  });
  const files = loaded.map((q) => q.data).filter((f): f is File => !!f);
  const scanning = (list.data ?? []).filter((a) => a.status === 'scanning' || a.status === 'awaiting_upload').length;
  const add = async (picked: File[]) => {
    try {
      for (const f of picked) await uploadFile(api, f, memoId);
    } finally {
      await qc.invalidateQueries({ queryKey: ['attachments', memoId] });
    }
  };
  return { files, scanning, add };
}
