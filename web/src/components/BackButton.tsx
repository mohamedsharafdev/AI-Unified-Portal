import { UnstyledButton } from '@mantine/core';
import { IconChevronLeft, IconChevronRight } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import classes from './PageHeader.module.css';

/**
 * The back rule: every screen below a top-level page has one back button, in the same
 * place (top start, above the title), naming where it goes. The chevron points the way
 * the reader reads (left in English, right in Arabic).
 */
export function BackButton({ to, label }: { to: string; label: string }) {
  const { i18n } = useTranslation();
  const Chevron = i18n.dir() === 'rtl' ? IconChevronRight : IconChevronLeft;
  return (
    <UnstyledButton component={Link} to={to} className={classes.back}>
      <Chevron size={16} stroke={2} aria-hidden />
      <span className={classes.backText}>{label}</span>
    </UnstyledButton>
  );
}
