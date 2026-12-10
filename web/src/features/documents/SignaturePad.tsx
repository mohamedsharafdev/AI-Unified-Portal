import { Button, Group } from '@mantine/core';
import { IconEraser } from '@tabler/icons-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import classes from './Documents.module.css';

const INK = '#1b2f6b';

/**
 * Draw a signature with a finger, pen or mouse. Saves a PNG with a transparent background,
 * trimmed to the ink, at twice the screen size so it prints sharply.
 */
export function SignaturePad({ onSave, busy, label }: { onSave: (png: Blob) => void; busy?: boolean; label: string }) {
  const { t } = useTranslation();
  const canvas = useRef<HTMLCanvasElement>(null);
  const last = useRef<{ x: number; y: number } | null>(null);
  const [empty, setEmpty] = useState(true);

  const ctx = () => canvas.current?.getContext('2d') ?? null;

  const size = useCallback(() => {
    const c = canvas.current;
    if (!c) return;
    const r = c.getBoundingClientRect();
    const scale = 2;
    c.width = Math.round(r.width * scale);
    c.height = Math.round(r.height * scale);
    const g = c.getContext('2d');
    if (!g) return;
    g.setTransform(scale, 0, 0, scale, 0, 0);
    g.lineCap = 'round';
    g.lineJoin = 'round';
    g.strokeStyle = INK;
    g.lineWidth = 2.4;
    setEmpty(true);
  }, []);

  useEffect(() => {
    size();
  }, [size]);

  const point = (e: React.PointerEvent) => {
    const r = canvas.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  const down = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    last.current = point(e);
    const g = ctx();
    if (!g) return;
    g.beginPath();
    g.arc(last.current.x, last.current.y, 1.1, 0, Math.PI * 2);
    g.fillStyle = INK;
    g.fill();
    setEmpty(false);
  };

  const move = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!last.current) return;
    const g = ctx();
    if (!g) return;
    const p = point(e);
    const mid = { x: (last.current.x + p.x) / 2, y: (last.current.y + p.y) / 2 };
    // Thinner when moving fast, like a pen.
    const speed = Math.hypot(p.x - last.current.x, p.y - last.current.y);
    g.lineWidth = Math.max(1.4, 3 - speed / 18);
    g.beginPath();
    g.moveTo(last.current.x, last.current.y);
    g.quadraticCurveTo(last.current.x, last.current.y, mid.x, mid.y);
    g.lineTo(p.x, p.y);
    g.stroke();
    last.current = p;
  };

  const up = () => {
    last.current = null;
  };

  const save = () => {
    const c = canvas.current;
    const g = ctx();
    if (!c || !g) return;
    const { width: w, height: h } = c;
    const px = g.getImageData(0, 0, w, h).data;
    let x0 = w;
    let y0 = h;
    let x1 = 0;
    let y1 = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (px[(y * w + x) * 4 + 3]! > 8) {
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
        }
      }
    }
    if (x1 <= x0 || y1 <= y0) return;
    const pad = 12;
    const out = document.createElement('canvas');
    out.width = x1 - x0 + pad * 2;
    out.height = y1 - y0 + pad * 2;
    out.getContext('2d')!.drawImage(c, x0 - pad, y0 - pad, out.width, out.height, 0, 0, out.width, out.height);
    out.toBlob((b) => b && onSave(b), 'image/png');
  };

  return (
    <div>
      <div className={classes.padFrame}>
        <canvas
          ref={canvas}
          className={classes.pad}
          aria-label={label}
          role="img"
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={up}
          onPointerLeave={up}
        />
        <span className={classes.padLine} aria-hidden />
        {empty && <span className={classes.padHint}>{t('documents.signature.drawHere')}</span>}
      </div>
      <Group justify="space-between" mt="sm">
        <Button variant="subtle" color="gray" leftSection={<IconEraser size={16} />} onClick={size} disabled={empty}>
          {t('documents.signature.clear')}
        </Button>
        <Button onClick={save} disabled={empty} loading={busy}>
          {t('documents.signature.useThis')}
        </Button>
      </Group>
    </div>
  );
}
