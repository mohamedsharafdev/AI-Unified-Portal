import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { intlLocale } from './format';
import { useSession } from './session';

/** "Good evening, Layla" and today's date ("Thursday 10 December"), for the top bar and Self portal. */
export function useGreeting() {
  const { t } = useTranslation();
  const { me, language } = useSession();
  const [now] = useState(() => new Date());
  const hour = now.getHours();
  const dayPart = hour < 12 ? 'morning' : hour < 17 ? 'afternoon' : 'evening';
  const name = me.displayName.split(' ')[0] ?? '';
  return {
    name,
    hello: t('home.hello', { dayPart: t(`home.dayPart.${dayPart}`), name }),
    today: new Intl.DateTimeFormat(intlLocale(language), { weekday: 'long', day: 'numeric', month: 'long' }).format(now),
  };
}
