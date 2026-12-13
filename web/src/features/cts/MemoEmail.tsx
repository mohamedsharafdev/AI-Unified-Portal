import { Badge, Button, Group, Modal, Radio, Stack, TagsInput, Text, Textarea, TextInput } from '@mantine/core';
import { IconFileTypePdf, IconMail, IconPaperclip, IconSend } from '@tabler/icons-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatNumber } from '../../app/format';
import { notify } from '../../app/notify';
import classes from './MemoEmail.module.css';
import { RecipientPicker } from './RecipientPicker';
import type { Target } from './types';

const size = (n: number, lng: string) =>
  n < 1024 * 1024 ? `${formatNumber(Math.max(1, Math.round(n / 1024)), lng)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;

/**
 * The signed memo by email: to departments (their mailbox from the Studio) and any other address,
 * as the final PDF alone or with its attachments.
 */
export function MemoEmail({
  opened,
  onClose,
  referenceNo,
  subject,
  sender,
  files,
}: {
  opened: boolean;
  onClose: () => void;
  referenceNo: string;
  subject: string;
  sender: string;
  files: File[];
}) {
  const { t, i18n } = useTranslation();
  const lng = i18n.language;
  const [units, setUnits] = useState<Target[]>([]);
  const [emails, setEmails] = useState<string[]>([]);
  const [title, setTitle] = useState(`${referenceNo} · ${subject}`);
  const [body, setBody] = useState(t('cts.email.bodyDefault', { ref: referenceNo, subject, name: sender }));
  const [what, setWhat] = useState<'memo' | 'all'>('all');
  const pdfName = `${referenceNo.replace(/\//g, '-')}.pdf`;
  const total = files.reduce((n, f) => n + f.size, 0);
  const ready = units.length + emails.length > 0;
  return (
    <Modal
      opened={opened}
      onClose={onClose}
      centered
      radius="lg"
      size="min(720px, 96vw)"
      title={
        <Group gap={8}>
          <IconMail size={20} aria-hidden />
          <Text fw={700}>{t('cts.email.title')}</Text>
        </Group>
      }
    >
      <Stack gap="md">
        <RecipientPicker label={t('cts.email.departments')} value={units} onChange={setUnits} placeholder={t('cts.pick.placeholder')} />
        <TagsInput
          label={t('cts.email.others')}
          description={t('cts.email.othersHint')}
          value={emails}
          onChange={(v) => setEmails(v.map((x) => x.trim()).filter((x) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x)))}
          placeholder="name@company.com"
          splitChars={[',', ' ', ';']}
        />
        <TextInput label={t('cts.email.subject')} value={title} onChange={(e) => setTitle(e.currentTarget.value)} />
        <Textarea label={t('cts.email.message')} autosize minRows={3} value={body} onChange={(e) => setBody(e.currentTarget.value)} />

        <Radio.Group label={t('cts.email.what')} value={what} onChange={(v) => setWhat(v as 'memo' | 'all')}>
          <div className={classes.choices}>
            <Radio.Card value="memo" className={classes.choice}>
              <Group gap="sm" wrap="nowrap" align="flex-start">
                <Radio.Indicator />
                <div>
                  <Text fw={600} size="sm">
                    {t('cts.email.memoOnly')}
                  </Text>
                  <Text size="xs" c="var(--app-text-muted)">
                    {t('cts.email.memoOnlyHint')}
                  </Text>
                </div>
              </Group>
            </Radio.Card>
            <Radio.Card value="all" className={classes.choice} disabled={files.length === 0}>
              <Group gap="sm" wrap="nowrap" align="flex-start">
                <Radio.Indicator disabled={files.length === 0} />
                <div>
                  <Text fw={600} size="sm">
                    {t('cts.email.withFiles')}
                  </Text>
                  <Text size="xs" c="var(--app-text-muted)">
                    {t('cts.email.withFilesHint', { count: files.length })}
                  </Text>
                </div>
              </Group>
            </Radio.Card>
          </div>
        </Radio.Group>

        {/* What leaves, exactly. */}
        <div className={classes.outgoing}>
          <Text size="xs" fw={600} c="var(--app-text-muted)" tt="uppercase">
            {t('cts.email.outgoing')}
          </Text>
          <div className={classes.file}>
            <IconFileTypePdf size={18} className={classes.pdf} aria-hidden />
            <Text size="sm" fw={600} className={classes.fileName} dir="ltr">
              {pdfName}
            </Text>
            <Badge size="xs" variant="light" color="green">
              {t('cts.email.signed')}
            </Badge>
          </div>
          {what === 'all' &&
            files.map((f, i) => (
              <div key={i} className={classes.file}>
                <IconPaperclip size={16} aria-hidden />
                <Text size="sm" className={classes.fileName}>
                  <bdi>{f.name}</bdi>
                </Text>
                <span className={classes.size}>{size(f.size, lng)}</span>
              </div>
            ))}
          {what === 'all' && files.length > 0 && (
            <Text size="xs" c="var(--app-text-muted)" ta="end">
              {t('cts.email.total', { size: size(total, lng) })}
            </Text>
          )}
        </div>

        <Group justify="flex-end" gap="sm">
          <Button variant="default" onClick={onClose}>
            {t('app.cancel')}
          </Button>
          <Button
            leftSection={<IconSend size={16} />}
            disabled={!ready}
            onClick={() => {
              notify(t('cts.email.sent', { count: units.length + emails.length }), 'green');
              onClose();
            }}
          >
            {t('cts.email.send')}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
