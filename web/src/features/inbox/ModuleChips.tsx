import { UnstyledButton } from '@mantine/core';
import { useTranslation } from 'react-i18next';
import { formatNumber } from '../../app/format';
import classes from './InboxPage.module.css';
import { MODULES, type ModuleKey, moduleOf } from './quick';

/** How many items each module has, from their task classes. */
export function moduleCounts(sysClassNames: string[]): Record<ModuleKey | 'all', number> {
  const out = { all: sysClassNames.length, case: 0, cts: 0, itsm: 0 };
  for (const c of sysClassNames) out[moduleOf(c)]++;
  return out;
}

/**
 * The quick filter by module (All, Case, CTS, ITSM), always shown with counts, so every list of
 * work reads the same. A module not built yet is greyed and marked "Soon".
 */
export function ModuleChips({ counts, value, onChange }: { counts: Record<ModuleKey | 'all', number>; value: string; onChange: (v: string | null) => void }) {
  const { t, i18n } = useTranslation();
  const n = (x: number) => formatNumber(x, i18n.language);
  return (
    <div className={classes.moduleChips} role="group" aria-label={t('inbox.module.label')}>
      <UnstyledButton className={classes.typeChip} data-on={value === 'all' || undefined} aria-pressed={value === 'all'} onClick={() => onChange(null)}>
        {t('inbox.module.all')}
        <span className={classes.typeCount}>{n(counts.all)}</span>
      </UnstyledButton>
      {MODULES.map((m) => (
        <UnstyledButton
          key={m.key}
          className={classes.typeChip}
          data-on={value === m.key || undefined}
          data-soon={m.soon || undefined}
          aria-pressed={value === m.key}
          disabled={m.soon}
          onClick={() => onChange(m.key)}
        >
          <span className={classes.moduleDot} data-module={m.key} aria-hidden />
          {t(`inbox.module.${m.key}`)}
          <span className={classes.typeCount}>{m.soon ? t('inbox.module.soon') : n(counts[m.key])}</span>
        </UnstyledButton>
      ))}
    </div>
  );
}
