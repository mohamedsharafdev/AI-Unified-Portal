import { useTranslation } from 'react-i18next';
import classes from './PriorityBars.module.css';

/** Priority as one to three bars: three red for high, two gold for medium, one blue otherwise. */
export function PriorityBars({ p }: { p: number }) {
  const { t } = useTranslation();
  const level = p <= 1 ? 3 : p === 2 ? 2 : 1;
  return (
    <span
      className={classes.bars}
      data-level={level}
      title={t(`inbox.priority.${p}`, { defaultValue: String(p) })}
      role="img"
      aria-label={t(`inbox.priority.${p}`, { defaultValue: String(p) })}
    >
      <b />
      <b />
      <b />
    </span>
  );
}
