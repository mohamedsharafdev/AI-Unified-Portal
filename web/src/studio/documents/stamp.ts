/**
 * Draws a round department stamp from its names (PNG, transparent): the English name along the
 * top of the ring, the Arabic name in the middle (drawn straight so its letters join), and the
 * organisation's name along the bottom. Made in the browser; nothing is sent anywhere until saved.
 */
export async function makeStamp(opts: { nameEn: string; nameAr: string; org: string; color?: string }): Promise<Blob> {
  const size = 600;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const g = c.getContext('2d')!;
  await document.fonts?.ready;
  const ink = opts.color ?? '#1b4f9c';
  const cx = size / 2;
  const cy = size / 2;
  g.strokeStyle = ink;
  g.fillStyle = ink;
  g.globalAlpha = 0.92;

  const ring = (r: number, w: number) => {
    g.lineWidth = w;
    g.beginPath();
    g.arc(cx, cy, r, 0, Math.PI * 2);
    g.stroke();
  };
  ring(288, 10);
  ring(268, 3);
  ring(188, 3);

  const latin = '600 34px "IBM Plex Sans", "Segoe UI", Arial, sans-serif';
  const arcText = (text: string, radius: number, top: boolean) => {
    g.font = latin;
    const chars = [...text];
    const widths = chars.map((ch) => g.measureText(ch).width + 3);
    const total = widths.reduce((a, b) => a + b, 0);
    // Fit within ~160 degrees of the ring.
    const maxAngle = (Math.PI * 160) / 180;
    const angle = Math.min(total / radius, maxAngle);
    const scale = angle / (total / radius);
    let a = top ? -Math.PI / 2 - angle / 2 : Math.PI / 2 + angle / 2;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    chars.forEach((ch, i) => {
      const step = (widths[i]! * scale) / radius;
      a += top ? step / 2 : -step / 2;
      g.save();
      g.translate(cx + radius * Math.cos(a), cy + radius * Math.sin(a));
      g.rotate(top ? a + Math.PI / 2 : a - Math.PI / 2);
      if (scale < 1) g.scale(scale, 1);
      g.fillText(ch, 0, 0);
      g.restore();
      a += top ? step / 2 : -step / 2;
    });
  };
  arcText(opts.nameEn.toUpperCase(), 228, true);
  if (opts.org) arcText(opts.org.toUpperCase(), 228, false);

  // Two small stars between the texts.
  const star = (x: number, y: number, r: number) => {
    g.beginPath();
    for (let i = 0; i < 10; i++) {
      const rr = i % 2 ? r * 0.45 : r;
      const an = -Math.PI / 2 + (i * Math.PI) / 5;
      g.lineTo(x + rr * Math.cos(an), y + rr * Math.sin(an));
    }
    g.closePath();
    g.fill();
  };
  star(cx - 228, cy, 12);
  star(cx + 228, cy, 12);

  // The Arabic name in the middle, on up to two lines, as large as fits.
  const words = (opts.nameAr || opts.nameEn).trim().split(/\s+/);
  const maxW = 300;
  let fontSize = 64;
  const font = (s: number) => `700 ${s}px "IBM Plex Sans Arabic", "Segoe UI", Tahoma, sans-serif`;
  let lines: string[] = [words.join(' ')];
  g.direction = 'rtl';
  for (; fontSize >= 30; fontSize -= 2) {
    g.font = font(fontSize);
    if (g.measureText(lines[0]!).width <= maxW) break;
    if (words.length > 1) {
      // Best split into two balanced lines.
      let best: string[] = lines;
      let bestW = Infinity;
      for (let i = 1; i < words.length; i++) {
        const two = [words.slice(0, i).join(' '), words.slice(i).join(' ')];
        const w = Math.max(...two.map((l) => g.measureText(l).width));
        if (w < bestW) {
          bestW = w;
          best = two;
        }
      }
      if (bestW <= maxW) {
        lines = best;
        break;
      }
    }
  }
  g.font = font(fontSize);
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  const lh = fontSize * 1.25;
  lines.forEach((l, i) => g.fillText(l, cx, cy + (i - (lines.length - 1) / 2) * lh));
  g.lineWidth = 3;
  const half = (lines.length * lh) / 2 + 14;
  for (const y of [cy - half, cy + half]) {
    g.beginPath();
    g.moveTo(cx - 110, y);
    g.lineTo(cx + 110, y);
    g.stroke();
  }

  return new Promise((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error('stamp'))), 'image/png'));
}
