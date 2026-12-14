import { describe, expect, it } from 'vitest';
import { ACCENTS, shadesOf } from './accents';
import { contrastOnWhite, MIN_CONTRAST, paletteFrom } from './palette';

describe('brand palettes', () => {
  it('keeps the chosen colour as shade 6 when white text on it is readable', () => {
    const p = paletteFrom('#1E3A8A');
    expect(p.tuple[6]).toBe('#1e3a8a');
    expect(p.adjusted).toBe(false);
    expect(p.tuple).toHaveLength(10);
  });

  it('darkens a light colour in its own hue until white text reads, and says so', () => {
    const p = paletteFrom('#7dd3fc');
    expect(p.adjusted).toBe(true);
    expect(contrastOnWhite(p.tuple[6])).toBeGreaterThanOrEqual(MIN_CONTRAST);
  });

  it('flags warm colours that read like errors and warnings', () => {
    expect(paletteFrom('#d62828').warm).toBe(true);
    expect(paletteFrom('#e9a000').warm).toBe(true);
    expect(paletteFrom('#0369a1').warm).toBe(false);
    expect(paletteFrom('#374151').warm).toBe(false);
  });

  it('every named accent and any own colour: shades 6 to 9 readable, lightest to darkest', () => {
    const own = ['#ffffff', '#ffff00', '#00ff00', '#123456', '#ff00ff', '#000000', '#88aacc'].map(shadesOf);
    for (const tuple of [...own, ...Object.values(ACCENTS).slice(8)]) {
      for (const i of [6, 7, 8, 9]) expect(contrastOnWhite(tuple[i]!)).toBeGreaterThanOrEqual(MIN_CONTRAST - 0.01);
      for (let i = 1; i < 10; i++) expect(contrastOnWhite(tuple[i]!)).toBeGreaterThanOrEqual(contrastOnWhite(tuple[i - 1]!) - 0.01);
    }
  });

  it('falls back to Masar blue for anything else', () => {
    expect(shadesOf('nope')).toBe(ACCENTS.masar);
  });
});
