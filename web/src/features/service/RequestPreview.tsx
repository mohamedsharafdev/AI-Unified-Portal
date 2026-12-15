import { Card, Group, Text, ThemeIcon } from '@mantine/core';
import { IconEye } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import type { AttachmentView, FormSchema } from '../../api/types';
import { useSession } from '../../app/session';
import { Answers } from '../request/RequestPage';
import { AttachmentViewer } from './AttachmentViewer';
import classes from './RequestPreview.module.css';
import type { FormValues } from './SmartForm';

/**
 * Beside the form while a request is being filled in: the request as its approvers will read it,
 * kept in step with every answer. A file opened from the form (or from here) takes this place,
 * with arrows to the request's other files; closing it brings the preview back.
 */
export function RequestPreview({
  title,
  form,
  data,
  taskId,
  viewing,
  viewList,
  onMove,
  onClose,
}: {
  title: string;
  form: FormSchema;
  /** The answers as they would be sent (fields the form's rules hide are left out). */
  data: FormValues;
  taskId: string | null;
  viewing: AttachmentView | null;
  viewList: AttachmentView[];
  onMove: (f: AttachmentView) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { me } = useSession();
  const answered = form.fields.filter((f) => hasValue(data[f.key]));
  return (
    <aside className={classes.panel} aria-label={t('service.preview.title')}>
      {viewing ? (
        <AttachmentViewer file={viewing} files={viewList} onMove={onMove} onClose={onClose} fill />
      ) : (
        <Card className={classes.card} padding={0}>
          <Group gap="sm" wrap="nowrap" className={classes.head}>
            <ThemeIcon variant="light" color="brand" radius="md" size={34} aria-hidden>
              <IconEye size={18} />
            </ThemeIcon>
            <div>
              <Text fw={700}>{t('service.preview.title')}</Text>
              <Text size="xs" c="var(--app-text-muted)">
                {t('service.preview.hint')}
              </Text>
            </div>
          </Group>
          <div className={classes.body}>
            <Text size="xs" c="var(--app-text-muted)" fw={600}>
              {t('service.preview.from', { name: me.displayName })}
            </Text>
            <Text fw={700} size="lg" className={classes.title}>
              <bdi>{title}</bdi>
            </Text>
            {answered.length > 0 ? (
              <Answers taskId={taskId ?? ''} fields={answered} data={data} nameOf={() => ''} />
            ) : (
              <Text size="sm" c="var(--app-text-muted)" className={classes.empty}>
                {t('service.preview.empty')}
              </Text>
            )}
          </div>
        </Card>
      )}
    </aside>
  );
}

const hasValue = (v: unknown) => v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && v.length === 0);
