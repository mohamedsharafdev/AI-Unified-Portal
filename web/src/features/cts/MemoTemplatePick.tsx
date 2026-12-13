import { Select } from '@mantine/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { notify } from '../../app/notify';
import { useSession } from '../../app/session';
import { errorMessage } from '../../components/QueryState';

interface Choice {
  current: string | null;
  templates: { id: string; name: string; nameAr: string | null; isDefault: boolean }[];
}

/**
 * The letterhead a draft memo is written on, among the templates open to its department. Shown
 * only when there is a choice; it can change until someone writes in the memo in Word.
 */
export function MemoTemplatePick({ memoId, editable }: { memoId: string; editable: boolean }) {
  const { t, i18n } = useTranslation();
  const { api } = useSession();
  const qc = useQueryClient();
  const key = ['cts', 'memo', memoId, 'templates'];
  const q = useQuery({ queryKey: key, queryFn: () => api.get<Choice>(`/cts/letters/${memoId}/templates`) });
  const [busy, setBusy] = useState(false);
  if (!q.data || q.data.templates.length < 2) return null;
  const pick = async (id: string | null) => {
    if (!id || id === q.data.current) return;
    setBusy(true);
    try {
      qc.setQueryData(key, await api.put<Choice>(`/cts/letters/${memoId}/template`, { templateId: id }));
      await qc.invalidateQueries({ queryKey: ['cts', 'memo', memoId] });
      await qc.invalidateQueries({ queryKey: ['cts', 'preview', memoId] });
      notify(t('cts.template.changed'), 'green');
    } catch (e) {
      notify(errorMessage(e, t), 'red');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Select
      label={t('cts.template.label')}
      description={t('cts.template.hint')}
      value={q.data.current}
      onChange={(v) => void pick(v)}
      disabled={!editable || busy}
      allowDeselect={false}
      data={q.data.templates.map((x) => ({
        value: x.id,
        label: `${(i18n.language === 'ar' && x.nameAr) || x.name}${x.isDefault ? ` · ${t('cts.template.default')}` : ''}`,
      }))}
    />
  );
}
