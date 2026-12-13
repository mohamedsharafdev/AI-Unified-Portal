import { useState } from 'react';

/** Text size, chosen per person and kept on their device: "large" scales every rem-based size by 12.5%. */
export type TextSize = 'normal' | 'large';

const KEY = 'portal.textSize';

function stored(): TextSize {
  try {
    return localStorage.getItem(KEY) === 'large' ? 'large' : 'normal';
  } catch {
    return 'normal';
  }
}

/** Sets the document's text size before the first paint, so a large-text page does not jump. */
export function applyTextSize(size: TextSize = stored()) {
  if (size === 'large') document.documentElement.dataset.textSize = 'large';
  else delete document.documentElement.dataset.textSize;
}

export function useTextSize(): [TextSize, (s: TextSize) => void] {
  const [size, setSize] = useState<TextSize>(stored);
  const set = (s: TextSize) => {
    try {
      localStorage.setItem(KEY, s);
    } catch {
      // Private mode: the choice lasts for this visit only.
    }
    applyTextSize(s);
    setSize(s);
  };
  return [size, set];
}
