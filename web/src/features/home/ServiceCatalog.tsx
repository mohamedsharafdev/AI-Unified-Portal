import { Card, Chip, Group, Stack, Text, TextInput, Title, UnstyledButton } from '@mantine/core';
import { IconArrowNarrowRight, IconSearch } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useDeferredValue, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { CatalogItem } from '../../api/types';
import { useSession } from '../../app/session';
import { EmptyState } from '../../components/EmptyState';
import { QueryState } from '../../components/QueryState';
import classes from './ServiceCatalog.module.css';
import { serviceIcon } from './serviceIcon';

/** Folds case, Arabic diacritics and letter variants, so "اجازة" finds "إجازة" and "Leave" finds "leave". */
const fold = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFKD') // splits accents and hamza from their letters (أ → ا + mark)
    .replace(/\p{M}/gu, '') // drops the marks: diacritics, hamza, tashkeel
    .replace(/ـ/g, '') // tatweel
    .replace(/ى/g, 'ي') // alef maksura → ya
    .replace(/ة/g, 'ه'); // ta marbuta → ha

interface CategoryGroup {
  name: string;
  services: CatalogItem[];
}
interface ModuleGroup {
  code: string;
  name: string;
  categories: CategoryGroup[];
}

/** Services grouped by module, then by category; the server already left out what the user may not request. */
function group(items: CatalogItem[], lng: string, other: string): ModuleGroup[] {
  const modules = new Map<string, ModuleGroup>();
  for (const s of items) {
    const code = s.module?.code ?? '';
    const m = modules.get(code) ?? { code, name: s.module?.name ?? other, categories: [] };
    modules.set(code, m);
    let c = m.categories.find((x) => x.name === s.category);
    if (!c) m.categories.push((c = { name: s.category, services: [] }));
    c.services.push(s);
  }
  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, lng);
  return [...modules.values()].sort(byName).map((m) => ({ ...m, categories: m.categories.sort(byName) }));
}

/**
 * Every service the user may request, by module then category, with search (names,
 * descriptions and the words people use for a service, in both languages). On Home and
 * on the Service Portal page.
 */
export function ServiceCatalog({ title, query: outside }: { title?: string; /** The page's own search, when it has one. */ query?: string }) {
  const { t } = useTranslation();
  const { api, language } = useSession();
  const [own, setOwn] = useState('');
  const query = outside ?? own;
  const q = useDeferredValue(query);
  const [area, setArea] = useState<string | null>(null);
  const services = useQuery({
    queryKey: ['catalog', language],
    queryFn: () => api.get<CatalogItem[]>('/catalog/services'),
  });
  const all = useMemo(() => services.data ?? [], [services.data]);
  const shown = useMemo(() => {
    const words = fold(q).split(/\s+/).filter(Boolean);
    const inArea = area ? all.filter((s) => s.category === area) : all;
    if (!words.length) return inArea;
    return inArea.filter((s) => {
      const text = fold([s.name, s.description, s.category, s.module?.name ?? '', ...(s.keywords ?? [])].join(' '));
      return words.every((w) => text.includes(w));
    });
  }, [all, q, area]);
  const areas = useMemo(() => [...new Set(all.map((s) => s.category))].sort((a, b) => a.localeCompare(b, language)), [all, language]);
  const groups = useMemo(() => group(shown, language, t('home.otherServices')), [shown, language, t]);

  return (
    <section aria-labelledby="home-services">
      <Group justify="space-between" align="center" mb="md" gap="sm">
        <Group gap="sm" align="baseline">
          <Title order={2} size="h3" id="home-services">
            {title ?? t('home.services')}
          </Title>
          {all.length > 0 && (
            <Text size="sm" c="var(--app-text-muted)">
              {t('newRequest.services', { count: all.length })}
            </Text>
          )}
        </Group>
        {outside === undefined && all.length > 0 && (
          <TextInput
            type="search"
            value={own}
            onChange={(e) => setOwn(e.currentTarget.value)}
            placeholder={t('home.searchPlaceholder')}
            aria-label={t('home.searchServices')}
            leftSection={<IconSearch size={16} />}
            className={classes.search}
          />
        )}
        {areas.length > 1 && (
          <Chip.Group value={area ?? ''} onChange={(v) => setArea((v as string) || null)}>
            <Group gap={6} className={classes.areas} role="group" aria-label={t('home.areas')}>
              <Chip value="" variant="outline" radius="xl" classNames={{ iconWrapper: classes.chipIcon, label: classes.chipLabel }}>
                {t('newRequest.allAreas')}
              </Chip>
              {areas.map((a) => (
                <Chip key={a} value={a} variant="outline" radius="xl" classNames={{ iconWrapper: classes.chipIcon, label: classes.chipLabel }}>
                  {a}
                </Chip>
              ))}
            </Group>
          </Chip.Group>
        )}
      </Group>
      <QueryState isLoading={services.isLoading} error={services.error} retry={() => void services.refetch()}>
        {all.length === 0 ? (
          <Card className={classes.panel}>
            <EmptyState title={t('home.noServices')} />
          </Card>
        ) : shown.length === 0 ? (
          <Card className={classes.panel}>
            <EmptyState title={t('home.noMatch', { q })} hint={t('home.noMatchHint')} />
          </Card>
        ) : (
          <Stack gap="xl" aria-live="polite">
            {groups.map((m) => (
              <section key={m.code} aria-labelledby={`module-${m.code}`}>
                <Title order={3} size="h4" id={`module-${m.code}`} mb="sm" className={groups.length > 1 ? classes.module : classes.srOnly}>
                  {m.name}
                </Title>
                <div className={classes.categories}>
                  {m.categories.map((c) => (
                    <Card key={c.name} className={classes.category} padding={0} component="section" aria-label={c.name}>
                      <Group justify="space-between" className={classes.categoryHead}>
                        <Text fw={700} className={classes.categoryName}>
                          {c.name}
                        </Text>
                        <Text size="sm" c="var(--app-text-muted)">
                          {c.services.length}
                        </Text>
                      </Group>
                      <ul className={classes.serviceList}>
                        {c.services.map((s) => (
                          <li key={s.code}>
                            <ServiceLink s={s} />
                          </li>
                        ))}
                      </ul>
                    </Card>
                  ))}
                </div>
              </section>
            ))}
          </Stack>
        )}
      </QueryState>
    </section>
  );
}

/** One service: name and what it is for; the whole row starts the request. */
function ServiceLink({ s }: { s: CatalogItem }) {
  return (
    <UnstyledButton component={Link} to={`/services/${encodeURIComponent(s.code)}`} className={classes.service}>
      <span className={classes.serviceIcon} aria-hidden>
        {serviceIcon(`${s.code} ${s.category} ${(s.keywords ?? []).join(' ')}`)}
      </span>
      <span className={classes.serviceText}>
        <Text fw={600} component="span" display="block">
          {s.name}
        </Text>
        {s.description && (
          <Text size="sm" c="var(--app-text-muted)" lineClamp={1} component="span">
            <bdi>{s.description}</bdi>
          </Text>
        )}
      </span>
      <IconArrowNarrowRight size={18} className={classes.arrow} aria-hidden />
    </UnstyledButton>
  );
}
