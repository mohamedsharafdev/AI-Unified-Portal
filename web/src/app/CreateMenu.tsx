import { ActionIcon, Button, Menu, Text, Tooltip } from '@mantine/core';
import { IconChevronDown, IconFilePlus, IconInbox, IconLayoutGrid, IconPlus, IconUserShare } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { PopularService } from '../api/types';
import { useStartMemo } from '../features/cts/NewMemoButton';
import { serviceIcon } from '../features/home/serviceIcon';
import classes from './CreateMenu.module.css';
import { useSession } from './session';

const MEMO_CODE = 'internal-memo';

/**
 * "New" in the top bar: one click writes a memo, the arrow opens every way to start something
 * (a memo, any service, the services you use most) and handing your approvals to someone.
 * Phones get the same menu behind a single + button.
 */
export function CreateMenu({ compact = false }: { compact?: boolean }) {
  const { t } = useTranslation();
  const { api, language, me } = useSession();
  const clerk = me.roles.includes('cts.registrar') || me.roles.includes('cts.admin');
  const memo = useStartMemo();
  // Shares its cache with the services rail, so opening the menu costs no request.
  const popular = useQuery({ queryKey: ['catalog', 'popular', language], queryFn: () => api.get<PopularService[]>('/catalog/services/popular') });
  const often = [...(popular.data ?? [])]
    .filter((s) => s.code !== MEMO_CODE)
    .sort((a, b) => b.mine - a.mine || b.recent - a.recent)
    .slice(0, 4);

  const items = (
    <Menu.Dropdown className={classes.dropdown}>
      <Menu.Item leftSection={<IconFilePlus size={18} stroke={1.7} />} onClick={() => void memo.start()} disabled={memo.busy}>
        <Text size="sm" fw={600}>
          {t('create.memo')}
        </Text>
        <Text size="xs" c="dimmed">
          {t('create.memoHint')}
        </Text>
      </Menu.Item>
      {clerk && (
        <Menu.Item component={Link} to="/memos/incoming" leftSection={<IconInbox size={18} stroke={1.7} />}>
          <Text size="sm" fw={600}>
            {t('create.incoming')}
          </Text>
          <Text size="xs" c="dimmed">
            {t('create.incomingHint')}
          </Text>
        </Menu.Item>
      )}
      <Menu.Item component={Link} to="/services" leftSection={<IconLayoutGrid size={18} stroke={1.7} />}>
        <Text size="sm" fw={600}>
          {t('create.service')}
        </Text>
        <Text size="xs" c="dimmed">
          {t('create.serviceHint')}
        </Text>
      </Menu.Item>
      {often.length > 0 && (
        <>
          <Menu.Divider />
          <Menu.Label>{t('create.often')}</Menu.Label>
          {often.map((s) => (
            <Menu.Item
              key={s.code}
              component={Link}
              to={`/services/${s.code}`}
              leftSection={<span className={classes.svcIcon}>{serviceIcon(`${s.code} ${s.category} ${(s.keywords ?? []).join(' ')}`)}</span>}
            >
              <bdi>{s.name}</bdi>
            </Menu.Item>
          ))}
        </>
      )}
      <Menu.Divider />
      <Menu.Item component={Link} to="/delegation" leftSection={<IconUserShare size={18} stroke={1.7} />}>
        {t('create.delegate')}
      </Menu.Item>
    </Menu.Dropdown>
  );

  const menuProps = {
    position: 'bottom-end' as const,
    width: 300,
    shadow: 'md',
    radius: 'md',
    offset: 8,
    withinPortal: true,
    trapFocus: false,
    withInitialFocusPlaceholder: false,
  };

  if (compact)
    return (
      <Menu {...menuProps}>
        <Menu.Target>
          <Tooltip label={t('create.button')}>
            <ActionIcon size={38} radius="xl" aria-label={t('create.button')} loading={memo.busy}>
              <IconPlus size={20} />
            </ActionIcon>
          </Tooltip>
        </Menu.Target>
        {items}
      </Menu>
    );

  return (
    <div className={classes.split}>
      <Button leftSection={<IconFilePlus size={17} />} radius="md" className={classes.main} loading={memo.busy} onClick={() => void memo.start()}>
        {t('cts.newMemoShort')}
      </Button>
      <Menu {...menuProps}>
        <Menu.Target>
          <Button className={classes.more} radius="md" aria-label={t('create.more')} px={0}>
            <IconChevronDown size={17} stroke={2} />
          </Button>
        </Menu.Target>
        {items}
      </Menu>
    </div>
  );
}
