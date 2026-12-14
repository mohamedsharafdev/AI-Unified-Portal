import { Combobox, Kbd, Loader, Text, TextInput, UnstyledButton, useCombobox } from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import { IconFileText, IconLayoutGrid, IconSearch, IconSparkles, IconUser } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { type ReactNode, type Ref, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import type { AiStatus, SearchResult } from '../../api/types';
import { formatNumber } from '../../app/format';
import { useSession } from '../../app/session';
import { StateBadge } from '../../components/StateBadge';
import { useCtsSummaries } from '../inbox/CtsDirectionChips';
import classes from './QuickSearch.module.css';

type Kind = 'all' | 'requests' | 'services' | 'people';

/** Marks where the typed text appears (case and Arabic forms as typed). */
export function Highlight({ text, q }: { text: string; q: string }): ReactNode {
  const needle = q.trim().toLowerCase();
  const i = needle ? text.toLowerCase().indexOf(needle) : -1;
  if (i < 0) return text;
  return (
    <>
      {text.slice(0, i)}
      <mark className={classes.mark}>{text.slice(i, i + needle.length)}</mark>
      {text.slice(i + needle.length)}
    </>
  );
}

/**
 * The top-bar search: results while typing (requests, services, people), grouped and
 * filterable, keyboard friendly (arrows, Enter, Esc). Enter on the text itself opens the
 * full results page. Only what the user may see comes back (the API applies the rules).
 */
export function QuickSearch({ inputRef }: { inputRef?: Ref<HTMLInputElement> }) {
  const { t } = useTranslation();
  const { api, language } = useSession();
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const [kind, setKind] = useState<Kind>('all');
  const [debounced] = useDebouncedValue(q.trim(), 200);
  const combobox = useCombobox({ onDropdownClose: () => combobox.resetSelectedOption() });

  const result = useQuery({
    queryKey: ['search', 'quick', debounced, language],
    queryFn: () => api.get<SearchResult>('/search', { q: debounced, limit: 6 }),
    enabled: debounced.length >= 2,
    staleTime: 15_000,
  });
  const ai = useQuery({ queryKey: ['ai', 'status'], queryFn: () => api.get<AiStatus>('/ai/status'), staleTime: 300_000 });
  // With AI on, the box is "search or ask": its button sends what you typed to the AI answer.
  const aiOn = !!ai.data?.ready;
  const d = debounced.length >= 2 ? result.data : undefined;
  const tasks = d?.tasks.items ?? [];
  const memoRefs = useCtsSummaries(tasks.filter((r) => r.sysClassName.startsWith('cts')).map((r) => r.id));
  const services = d?.services ?? [];
  const people = d?.people ?? [];
  const total = tasks.length + services.length + people.length;
  const show = (k: Kind) => kind === 'all' || kind === k;

  const go = (to: string) => {
    combobox.closeDropdown();
    setQ('');
    navigate(to);
  };
  const all = () => {
    const text = q.trim();
    if (text) go(`/search?q=${encodeURIComponent(text)}`);
  };
  const ask = () => {
    const text = q.trim();
    if (text) go(`/search?q=${encodeURIComponent(text)}&ai=1`);
  };

  const chip = (k: Kind, label: string, n: number) => (
    <UnstyledButton
      key={k}
      className={classes.chip}
      data-on={kind === k || undefined}
      aria-pressed={kind === k}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => setKind(k)}
    >
      {label} · {formatNumber(n, language)}
    </UnstyledButton>
  );

  return (
    <Combobox store={combobox} onOptionSubmit={(v) => go(v)} position="bottom" offset={8} radius="lg" shadow="xl" width="target" withinPortal>
      <Combobox.Target>
        <TextInput
          ref={inputRef}
          size="md"
          value={q}
          onChange={(e) => {
            setQ(e.currentTarget.value);
            combobox.openDropdown();
            combobox.resetSelectedOption();
          }}
          onFocus={() => q.trim().length >= 2 && combobox.openDropdown()}
          onBlur={() => combobox.closeDropdown()}
          onKeyDown={(e) => {
            // Enter with nothing highlighted: the full results page.
            if (e.key === 'Enter' && combobox.getSelectedOptionIndex() < 0) {
              e.preventDefault();
              all();
            }
          }}
          placeholder={aiOn ? t('header.searchOrAsk') : t('header.searchPlaceholder')}
          aria-label={t('header.search')}
          leftSection={<IconSearch size={19} />}
          leftSectionWidth={44}
          rightSection={
            aiOn ? (
              <UnstyledButton
                className={classes.askBtn}
                onMouseDown={(e) => e.preventDefault()}
                onClick={(e) => {
                  if (q.trim()) ask();
                  else e.currentTarget.closest('.mantine-InputWrapper-root')?.querySelector('input')?.focus();
                }}
                title={t('search.askHint')}
              >
                <IconSparkles size={15} aria-hidden />
                {t('search.askMasar')}
              </UnstyledButton>
            ) : result.isFetching ? (
              <Loader size={16} />
            ) : (
              <Kbd size="xs">Ctrl K</Kbd>
            )
          }
          rightSectionWidth={aiOn ? 132 : 64}
          rightSectionPointerEvents={aiOn ? 'all' : 'none'}
          radius="md"
          type="search"
          maxLength={200}
        />
      </Combobox.Target>
      <Combobox.Dropdown hidden={debounced.length < 2} className={classes.panel}>
        {d && total > 0 && (
          <div className={classes.chips} role="group" aria-label={t('search.filterLabel')}>
            {chip('all', t('search.all'), total)}
            {tasks.length > 0 && chip('requests', t('search.requests'), tasks.length)}
            {services.length > 0 && chip('services', t('search.services'), services.length)}
            {people.length > 0 && chip('people', t('search.people'), people.length)}
          </div>
        )}
        <Combobox.Options mah={420} style={{ overflowY: 'auto' }}>
          {!d && <Combobox.Empty>{t('search.searching')}</Combobox.Empty>}
          {d && total === 0 && <Combobox.Empty>{t('search.none', { q: debounced })}</Combobox.Empty>}
          {d?.match === 'close' && tasks.length > 0 && (
            <Text size="xs" c="var(--app-text-muted)" px="sm" pt={6}>
              {t('search.close', { q: debounced })}
            </Text>
          )}
          {show('requests') && tasks.length > 0 && (
            <Combobox.Group label={t('search.requests')}>
              {tasks.map((r) => (
                <Combobox.Option key={r.id} value={r.state === 'draft' ? `/drafts/${r.id}` : `/requests/${r.id}`} className={classes.row}>
                  <IconFileText size={18} className={classes.icon} aria-hidden />
                  <span className={classes.body}>
                    <span className={classes.num}>
                      {memoRefs[r.id]?.referenceNo && (
                        <>
                          <span data-ltr-number>
                            <Highlight text={memoRefs[r.id]!.referenceNo!} q={debounced} />
                          </span>
                          {' · '}
                        </>
                      )}
                      <Highlight text={r.number ?? t('lists.unnumbered')} q={debounced} />
                    </span>
                    <span className={classes.title}>
                      <Highlight text={r.shortDescription} q={debounced} />
                    </span>
                  </span>
                  <StateBadge state={r.state} />
                </Combobox.Option>
              ))}
            </Combobox.Group>
          )}
          {show('services') && services.length > 0 && (
            <Combobox.Group label={t('search.services')}>
              {services.map((s) => (
                <Combobox.Option key={s.code} value={`/services/${encodeURIComponent(s.code)}`} className={classes.row}>
                  <IconLayoutGrid size={18} className={classes.icon} aria-hidden />
                  <span className={classes.body}>
                    <span className={classes.title}>
                      <Highlight text={s.name} q={debounced} />
                    </span>
                    <span className={classes.sub}>{s.category}</span>
                  </span>
                </Combobox.Option>
              ))}
            </Combobox.Group>
          )}
          {show('people') && people.length > 0 && (
            <Combobox.Group label={t('search.people')}>
              {people.map((p) => (
                <Combobox.Option key={p.id} value={`/search?q=${encodeURIComponent(p.displayName)}`} className={classes.row}>
                  <IconUser size={18} className={classes.icon} aria-hidden />
                  <span className={classes.body}>
                    <span className={classes.title}>
                      <Highlight text={p.displayName} q={debounced} />
                    </span>
                    <span className={classes.sub}>{t('search.requestsBy', { name: p.displayName })}</span>
                  </span>
                </Combobox.Option>
              ))}
            </Combobox.Group>
          )}
        </Combobox.Options>
        {d && (
          <Combobox.Footer className={classes.foot}>
            <span>{t('search.keys')}</span>
            <span className={classes.footActions}>
              {ai.data?.ready && (
                <UnstyledButton className={classes.askAi} onMouseDown={(e) => e.preventDefault()} onClick={ask}>
                  <IconSparkles size={14} aria-hidden />
                  {t('search.askAi')}
                </UnstyledButton>
              )}
              <UnstyledButton className={classes.seeAll} onMouseDown={(e) => e.preventDefault()} onClick={all}>
                {t('search.seeAll')}
              </UnstyledButton>
            </span>
          </Combobox.Footer>
        )}
      </Combobox.Dropdown>
    </Combobox>
  );
}
