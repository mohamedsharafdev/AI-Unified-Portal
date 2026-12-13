import { Button, Center, Stack, Text } from '@mantine/core';
import { IconDownload, IconFile } from '@tabler/icons-react';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import classes from './MemoPage.module.css';
import { PdfPages } from './MemoPreview';

/** An attachment in the preview: PDF pages, an image, or (for other files) its name and a download. */
export function AttachmentView({ file, fit, zoom = 1 }: { file: File; fit: 'width' | 'page'; zoom?: number }) {
  const { t } = useTranslation();
  const pdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
  const image = file.type.startsWith('image/');
  const [data, setData] = useState<ArrayBuffer>();
  const url = useMemo(() => URL.createObjectURL(file), [file]);
  useEffect(() => () => URL.revokeObjectURL(url), [url]);
  useEffect(() => {
    if (pdf) void file.arrayBuffer().then(setData);
  }, [file, pdf]);
  if (pdf) return <PdfPages data={data} loading={!data} fit={fit} zoom={zoom} />;
  if (image && url)
    return (
      <div className={classes.canvas} data-fit={fit} style={{ '--zoom': zoom } as React.CSSProperties} tabIndex={0} role="region" aria-label={file.name}>
        <div className={classes.pages}>
          <img src={url} alt={file.name} className={classes.page} />
        </div>
      </div>
    );
  return (
    <div className={classes.canvas} data-fit={fit}>
      <Center className={classes.stageNote}>
        <Stack align="center" gap="xs">
          <IconFile size={40} stroke={1.3} aria-hidden />
          <Text fw={600}>
            <bdi>{file.name}</bdi>
          </Text>
          <Text size="sm" c="dimmed">
            {t('cts.attach.noPreview')}
          </Text>
          {url && (
            <Button component="a" href={url} download={file.name} variant="default" leftSection={<IconDownload size={15} />}>
              {t('cts.word.download')}
            </Button>
          )}
        </Stack>
      </Center>
    </div>
  );
}
