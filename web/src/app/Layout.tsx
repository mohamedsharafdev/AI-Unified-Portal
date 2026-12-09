import {
  ActionIcon,
  AppShell,
  Avatar,
  Badge,
  Box,
  Burger,
  Button,
  Group,
  Menu,
  NavLink,
  ScrollArea,
  Text,
  TextInput,
  UnstyledButton,
  VisuallyHidden,
} from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import {
  IconArchive,
  IconChecklist,
  IconFileDescription,
  IconHome,
  IconInbox,
  IconListCheck,
  IconLayoutDashboard,
  IconLogout,
  IconRosetteDiscountCheck,
  IconSearch,
  IconUserShare,
} from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { type FormEvent, type ReactNode, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Outlet, useLocation, useNavigate } from 'react-router';
import type { Counters } from '../api/types';
import { formatNumber } from './format';
import { logoUrl, useBranding, usePortalName } from './branding';
import classes from './Layout.module.css';
import { useSession } from './session';

interface NavItem {
  to: string;
  label: string;
  icon: ReactNode;
  count?: keyof Counters;
  /** Highlight the count: something waits for the user. */
  attention?: boolean;
}

/**
 * Portal shell: header (menu button on phones, product name, search, language,
 * account) and the navigation. Reports and Dashboard are not in the menu until
 * their phase delivers them, so there are no dead links.
 */
export function Layout() {
  const { t } = useTranslation();
  const { branding, slug } = useBranding();
  const portalName = usePortalName();
  const { api, me, language, setLanguage, auth } = useSession();
  const [opened, { toggle, close }] = useDisclosure(false);
  const location = useLocation();
  const navigate = useNavigate();
  const [q, setQ] = useState('');

  useEffect(close, [location.pathname, close]);

  const counters = useQuery({
    queryKey: ['counters'],
    queryFn: () => api.get<Counters>('/tasks/counters'),
    refetchInterval: 60_000,
  });
  const c = counters.data;

  const nav: NavItem[] = [
    {
      to: '/tasks/inbox',
      label: t('nav.inbox'),
      icon: <IconInbox size={18} stroke={1.6} />,
      count: 'inbox',
      attention: true,
    },
    {
      to: '/tasks/todo',
      label: t('nav.todo'),
      icon: <IconListCheck size={18} stroke={1.6} />,
      count: 'todo',
      attention: true,
    },
    {
      to: '/tasks/open',
      label: t('nav.myRequests'),
      icon: <IconChecklist size={18} stroke={1.6} />,
      count: 'open',
    },
    {
      to: '/tasks/draft',
      label: t('nav.draft'),
      icon: <IconFileDescription size={18} stroke={1.6} />,
      count: 'draft',
    },
    {
      to: '/tasks/completed',
      label: t('nav.completed'),
      icon: <IconRosetteDiscountCheck size={18} stroke={1.6} />,
      count: 'completed',
    },
    {
      to: '/tasks/archived',
      label: t('nav.archived'),
      icon: <IconArchive size={18} stroke={1.6} />,
    },
  ];

  const onSearch = (e: FormEvent) => {
    e.preventDefault();
    const text = q.trim();
    if (text) navigate(`/search?q=${encodeURIComponent(text)}`);
  };

  const isActive = (to: string) => location.pathname === to || (to !== '/' && location.pathname.startsWith(`${to}/`));

  return (
    <AppShell
      header={{ height: 'var(--app-header-height)' }}
      navbar={{
        width: 'var(--app-navbar-width)',
        breakpoint: 'md',
        collapsed: { mobile: !opened },
      }}
      padding={0}
      classNames={{
        main: classes.main,
        header: classes.header,
        navbar: classes.navbar,
      }}
    >
      <a href="#main" className={classes.skip}>
        {t('app.skipToContent')}
      </a>
      <AppShell.Header>
        <Group h="100%" px="md" gap="sm" wrap="nowrap">
          <Burger opened={opened} onClick={toggle} hiddenFrom="md" size="sm" aria-label={opened ? t('nav.closeMenu') : t('nav.openMenu')} />
          <UnstyledButton component={Link} to="/" className={classes.brand} aria-label={portalName}>
            {branding?.logoVersion && slug ? (
              <img src={logoUrl(slug, branding.logoVersion)} height={32} alt="" className={classes.tenantLogo} />
            ) : (
              <img src="/brand-mark.png" width={32} height={32} alt="" className={classes.brandMark} />
            )}
            <Text fw={600} size="md" visibleFrom="xs" lineClamp={1}>
              {portalName}
            </Text>
          </UnstyledButton>
          <Box component="form" role="search" onSubmit={onSearch} className={classes.search} visibleFrom="sm">
            <TextInput
              size="sm"
              value={q}
              onChange={(e) => setQ(e.currentTarget.value)}
              placeholder={t('header.searchPlaceholder')}
              aria-label={t('header.search')}
              leftSection={<IconSearch size={16} />}
              radius="xl"
              type="search"
            />
          </Box>
          <Group gap="xs" ms="auto" wrap="nowrap">
            <ActionIcon component={Link} to="/search" variant="subtle" color="sand.7" size="lg" hiddenFrom="sm" aria-label={t('header.search')}>
              <IconSearch size={20} />
            </ActionIcon>
            {/* Visible name in the other language (so its readers find it); the hidden hint keeps the accessible name containing the visible text. */}
            <Button variant="subtle" color="sand.8" size="compact-sm" onClick={() => void setLanguage(language === 'ar' ? 'en' : 'ar')}>
              <span lang={language === 'ar' ? 'en' : 'ar'}>{t('header.language')}</span>
              <VisuallyHidden> ({t('header.languageLabel')})</VisuallyHidden>
            </Button>
            <Menu position="bottom-end" width={240} shadow="md">
              <Menu.Target>
                <UnstyledButton className={classes.account}>
                  <Avatar size={32} radius="xl" color="brand" name={me.displayName} aria-hidden />
                  <VisuallyHidden>{t('header.account')}</VisuallyHidden>
                </UnstyledButton>
              </Menu.Target>
              <Menu.Dropdown>
                <Box px="sm" py="xs">
                  <Text fw={500} size="sm" truncate>
                    {me.displayName}
                  </Text>
                  <Text size="xs" c="var(--app-text-muted)" truncate>
                    {me.email}
                  </Text>
                </Box>
                <Menu.Divider />
                <Menu.Item component={Link} to="/delegation" leftSection={<IconUserShare size={16} />}>
                  {t('nav.delegation')}
                </Menu.Item>
                <Menu.Item leftSection={<IconLogout size={16} />} onClick={() => void auth.signOut()}>
                  {t('auth.signOut')}
                </Menu.Item>
              </Menu.Dropdown>
            </Menu>
          </Group>
        </Group>
      </AppShell.Header>

      <AppShell.Navbar p="sm" aria-label={t('nav.main')}>
        <ScrollArea type="never">
          <NavLink
            component={Link}
            to="/"
            label={t('nav.home')}
            leftSection={<IconHome size={18} stroke={1.6} />}
            active={location.pathname === '/'}
            className={classes.link}
          />
          <Text size="xs" fw={600} c="var(--app-text-muted)" tt="uppercase" lts={0.5} px="sm" mt="md" mb={4} id="nav-my-tasks">
            {t('nav.myTasks')}
          </Text>
          <Box component="ul" aria-labelledby="nav-my-tasks" className={classes.list}>
            {nav.map((n) => {
              const count = n.count && c ? c[n.count] : 0;
              return (
                <li key={n.to}>
                  <NavLink
                    component={Link}
                    to={n.to}
                    label={n.label}
                    leftSection={n.icon}
                    active={isActive(n.to)}
                    className={classes.link}
                    rightSection={
                      count > 0 ? (
                        <Badge size="sm" variant={n.attention ? 'filled' : 'light'} color={n.attention ? 'brand' : 'sand'} circle={count < 10}>
                          {formatNumber(count, language)}
                        </Badge>
                      ) : undefined
                    }
                  />
                </li>
              );
            })}
          </Box>
          <NavLink
            component={Link}
            to="/delegation"
            label={t('nav.delegation')}
            leftSection={<IconUserShare size={18} stroke={1.6} />}
            active={isActive('/delegation')}
            className={classes.link}
            mt="md"
          />
          {me.roles.some((r) => r.startsWith('studio.')) && (
            <NavLink
              component={Link}
              to="/studio"
              label={t('nav.studio')}
              description={t('nav.studioHint')}
              leftSection={<IconLayoutDashboard size={18} stroke={1.6} />}
              active={isActive('/studio')}
              className={classes.link}
            />
          )}
        </ScrollArea>
      </AppShell.Navbar>

      <AppShell.Main id="main" tabIndex={-1}>
        <Box className={classes.content}>
          <Outlet />
        </Box>
      </AppShell.Main>
    </AppShell>
  );
}
