import { createElement, type ReactElement } from 'react';
import { IconApps, IconBeach, IconCpu, IconDeviceLaptop, IconKey, IconReceipt, IconUsers, type Icon } from '@tabler/icons-react';

/** Icon per known service, then per category; services from the catalog fall back to a neutral icon. */
const BY_CODE: Record<string, Icon> = {
  'it-equipment': IconDeviceLaptop,
  leave: IconBeach,
  'system-access': IconKey,
};
const BY_CATEGORY: Record<string, Icon> = { IT: IconCpu, HR: IconUsers, Finance: IconReceipt };

/** Accent colour per category, from the brand palette (cycled for unknown categories). */
const ACCENTS = ['brand', 'lagoon', 'gold'] as const;

export function serviceIcon(code: string, category: string, size = 26): ReactElement {
  return createElement(BY_CODE[code] ?? BY_CATEGORY[category] ?? IconApps, { size, stroke: 1.6 });
}

export function categoryAccent(category: string, categories: string[]): (typeof ACCENTS)[number] {
  const i = Math.max(0, categories.indexOf(category));
  return ACCENTS[i % ACCENTS.length]!;
}
