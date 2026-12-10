import {
  IconApps,
  IconBeach,
  IconBriefcase,
  IconCash,
  IconDeviceLaptop,
  IconFileCertificate,
  IconId,
  IconKey,
  IconShoppingCart,
  IconTool,
  IconUsers,
  type Icon,
} from '@tabler/icons-react';
import { createElement, type ReactElement } from 'react';

/** A picture for a service, from words in its key, category and keywords (English and Arabic); a neutral one otherwise. */
const RULES: [RegExp, Icon][] = [
  [/leave|vacation|إجاز|اجاز/i, IconBeach],
  [/job|promot|grade|transfer|وظيف|ترقي/i, IconBriefcase],
  [/laptop|equipment|device|hardware|جهاز|أجهز/i, IconDeviceLaptop],
  [/access|account|password|صلاحي|حساب/i, IconKey],
  [/card|badge|بطاق|كروت/i, IconId],
  [/purchas|quot|procure|buy|مشتري|عرض سعر|شراء/i, IconShoppingCart],
  [/salary|finance|pay|expense|مالي|راتب|مصروف/i, IconCash],
  [/certificate|letter|شهاد|خطاب/i, IconFileCertificate],
  [/repair|maint|facility|صيان|مرافق/i, IconTool],
  [/hr|people|staff|employee|موظف|الموارد/i, IconUsers],
];

export function serviceIcon(words: string, size = 22): ReactElement {
  const icon = RULES.find(([re]) => re.test(words))?.[1] ?? IconApps;
  return createElement(icon, { size, stroke: 1.7 });
}
