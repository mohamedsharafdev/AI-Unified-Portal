import { ActionIcon, Group, Image, Loader, Menu, Modal, Stack, Text, Tooltip } from '@mantine/core';
import {
  IconCopy,
  IconDownload,
  IconFileTypePdf,
  IconFileZip,
  IconFlag,
  IconFlagFilled,
  IconPrinter,
  IconQrcode,
  IconStar,
  IconStarFilled,
  IconX,
} from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../../api/client';
import { notify } from '../../app/notify';
import { useSession } from '../../app/session';
import { errorMessage } from '../../components/QueryState';

type Marks = { follow: boolean; star: boolean };

/**
 * The memo's own tools, at the end of its top bar: follow up (flag) and favourite (star) for
 * oneself, its verification QR code, copy its reference and link, print, download (the memo
 * alone or with every attachment), and close.
 */
export function MemoToolbar({
  memoId,
  referenceNo,
  subject,
  onPrint,
  onPdf,
  onZip,
  onClose,
}: {
  memoId: string;
  referenceNo: string | null;
  subject: string;
  /** Absent while the memo has no printable form (a draft not yet written). */
  onPrint?: () => void;
  onPdf?: () => void;
  onZip?: () => Promise<void>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { api } = useSession();
  const qc = useQueryClient();
  const [qrOpen, setQrOpen] = useState(false);
  const [zipping, setZipping] = useState(false);
  const marks = useQuery({ queryKey: ['marks', memoId], queryFn: () => api.get<Marks>(`/tasks/${memoId}/marks`) });
  const qr = useQuery({
    queryKey: ['cts', 'qr', memoId],
    queryFn: () => api.get<{ url: string; image: string }>(`/cts/letters/${memoId}/qr`),
    enabled: qrOpen,
    retry: false,
  });

  const toggle = async (kind: keyof Marks) => {
    const on = !marks.data?.[kind];
    try {
      const next = on ? await api.put<Marks>(`/tasks/${memoId}/marks/${kind}`, {}) : await api.delete<Marks>(`/tasks/${memoId}/marks/${kind}`);
      qc.setQueryData(['marks', memoId], next);
      notify(t(`cts.toolbar.${kind}${on ? 'On' : 'Off'}`), on ? 'green' : undefined);
    } catch (e) {
      notify(errorMessage(e, t), 'red');
    }
  };

  const copy = async () => {
    const link = `${window.location.origin}/memos/${memoId}`;
    try {
      await navigator.clipboard.writeText([referenceNo, subject, link].filter(Boolean).join('\n'));
      notify(t('cts.toolbar.copied'), 'green');
    } catch {
      notify(t('cts.toolbar.copyFailed'), 'red');
    }
  };

  const tool = (label: string, icon: React.ReactNode, onClick: () => void, active?: boolean) => (
    <Tooltip label={label} withArrow>
      <ActionIcon
        variant={active ? 'light' : 'subtle'}
        color={active ? 'brand' : 'gray'}
        size="lg"
        radius="md"
        aria-label={label}
        aria-pressed={active}
        onClick={onClick}
      >
        {icon}
      </ActionIcon>
    </Tooltip>
  );

  const notSent = qr.error instanceof ApiError && qr.error.code === 'cts_not_sent';

  return (
    <Group gap={4} wrap="nowrap" role="toolbar" aria-label={t('cts.toolbar.label')}>
      {tool(
        marks.data?.follow ? t('cts.toolbar.unfollow') : t('cts.toolbar.follow'),
        marks.data?.follow ? <IconFlagFilled size={18} /> : <IconFlag size={18} />,
        () => void toggle('follow'),
        !!marks.data?.follow,
      )}
      {tool(
        marks.data?.star ? t('cts.toolbar.unstar') : t('cts.toolbar.star'),
        marks.data?.star ? <IconStarFilled size={18} /> : <IconStar size={18} />,
        () => void toggle('star'),
        !!marks.data?.star,
      )}
      {tool(t('cts.toolbar.qr'), <IconQrcode size={18} />, () => setQrOpen(true))}
      {tool(t('cts.toolbar.copy'), <IconCopy size={18} />, () => void copy())}
      {onPrint && tool(t('cts.actions.print'), <IconPrinter size={18} />, onPrint)}
      {onPdf && (
        <Menu position="bottom-end" withinPortal>
          <Menu.Target>
            <Tooltip label={t('cts.toolbar.download')} withArrow>
              <ActionIcon variant="subtle" color="gray" size="lg" radius="md" aria-label={t('cts.toolbar.download')} loading={zipping}>
                <IconDownload size={18} />
              </ActionIcon>
            </Tooltip>
          </Menu.Target>
          <Menu.Dropdown>
            <Menu.Item leftSection={<IconFileTypePdf size={16} />} onClick={onPdf}>
              {t('cts.toolbar.downloadMemo')}
            </Menu.Item>
            {onZip && (
              <Menu.Item
                leftSection={<IconFileZip size={16} />}
                onClick={() => {
                  setZipping(true);
                  void onZip().finally(() => setZipping(false));
                }}
              >
                {t('cts.toolbar.downloadAll')}
              </Menu.Item>
            )}
          </Menu.Dropdown>
        </Menu>
      )}
      <ActionIcon variant="default" size="lg" radius="md" aria-label={t('cts.close')} onClick={onClose} ms={4}>
        <IconX size={18} />
      </ActionIcon>

      <Modal opened={qrOpen} onClose={() => setQrOpen(false)} centered radius="lg" size="sm" title={t('cts.toolbar.qrTitle')}>
        <Stack align="center" gap="sm">
          {qr.isLoading && <Loader />}
          {notSent && (
            <Text size="sm" c="var(--app-text-muted)" ta="center">
              {t('cts.toolbar.qrLater')}
            </Text>
          )}
          {qr.error && !notSent && (
            <Text size="sm" c="red" ta="center">
              {errorMessage(qr.error, t)}
            </Text>
          )}
          {qr.data && (
            <>
              <Image src={qr.data.image} alt={t('cts.toolbar.qrAlt', { reference: referenceNo ?? '' })} w={220} h={220} />
              {referenceNo && (
                <Text fw={600} data-ltr-number>
                  {referenceNo}
                </Text>
              )}
              <Text size="xs" c="var(--app-text-muted)" ta="center">
                {t('cts.toolbar.qrHint')}
              </Text>
            </>
          )}
        </Stack>
      </Modal>
    </Group>
  );
}
