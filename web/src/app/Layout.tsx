import {
  ActionIcon,
  Avatar,
  Box,
  Burger,
  Button,
  Divider,
  Drawer,
  Group,
  Kbd,
  Popover,
  SegmentedControl,
  Text,
  TextInput,
  Tooltip,
  UnstyledButton,
  useMantineColorScheme,
  VisuallyHidden,
} from '@mantine/core';
import { useHotkeys, useMediaQuery } from '@mantine/hooks';
import {
  IconArchive,
  IconChartBar,
  IconFileDescription,
  IconLogout,
  IconPencil,
  IconPlus,
  IconRosetteDiscountCheck,
  IconSearch,
  IconSettings,
  IconSignature,
  IconUserShare,
} from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Outlet, useLocation, useNavigate } from 'react-router';
import type { Counters } from '../api/types';
import { NotificationsMenu } from '../components/NotificationsMenu';
import { logoUrl, useBranding, usePortalName } from './branding';
import { formatNumber } from './format';
import classes from './Layout.module.css';
import { useSession } from './session';

interface TopLink {
  to: string;
  label: string;
  count?: number;
  /** Also active on these paths (a request opened from the inbox belongs to the inbox). */
  match?: string[];
}

/**
 * Masar frame: one top bar, no side menu. Home, Inbox and Services on the left; search
 * (Ctrl+K), New request, the admin tools (Studio, Reports, Settings: only for those who
 * may use them), notifications and the profile menu (language, light or dark, the
 * request lists, delegation, sign out) on the right. On phones the links move into a
 * drawer opened by the menu button.
 */
export function Layout() {
  const { t } = useTranslation();
  const { branding, slug } = useBranding();
  const portalName = usePortalName();
  const { api, me, language, setLanguage, auth } = useSession();
  const { colorScheme, setColorScheme } = useMantineColorScheme();
  const location = useLocation();
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  // The phone menu stays open only on the page where it was opened, so moving to another page closes it.
  const [menuOpenOn, setMenuOpenOn] = useState<string | null>(null);
  const [accountOpen, setAccountOpen] = useState(false);
  const opened = menuOpenOn === location.pathname;
  const phone = useMediaQuery('(max-width: 61.99em)', false, { getInitialValueInEffect: false });
  const searchRef = useRef<HTMLInputElement>(null);
  const mainRef = useRef<HTMLDivElement>(null);

  const counters = useQuery({
    queryKey: ['counters'],
    queryFn: () => api.get<Counters>('/tasks/counters'),
    refetchInterval: 60_000,
  });
  const c = counters.data;
  const waiting = (c?.inbox ?? 0) + (c?.todo ?? 0);

  const studio = me.roles.some((r) => r.startsWith('studio.'));
  const admin = me.roles.includes('studio.admin');

  const links: TopLink[] = [
    { to: '/', label: t('nav.home') },
    { to: '/tasks/inbox', label: t('nav.inbox'), count: waiting, match: ['/requests/', '/tasks/todo', '/tasks/open'] },
    { to: '/services', label: t('nav.services'), match: ['/services/', '/drafts/'] },
  ];
  const isActive = (l: TopLink) =>
    l.to === '/'
      ? location.pathname === '/'
      : location.pathname === l.to || location.pathname.startsWith(`${l.to}/`) || !!l.match?.some((m) => location.pathname.startsWith(m));

  // Ctrl+K (or Cmd+K) jumps to search from anywhere; on phones it opens the search page.
  useHotkeys([
    [
      'mod+K',
      () => {
        if (searchRef.current && searchRef.current.offsetParent) searchRef.current.focus();
        else navigate('/search');
      },
    ],
  ]);

  // Each new screen starts at the top and arrives with the same short motion.
  useEffect(() => {
    window.scrollTo({ top: 0 });
    const el = mainRef.current;
    if (!el) return;
    el.classList.remove('app-enter');
    void el.offsetWidth;
    el.classList.add('app-enter');
  }, [location.pathname]);

  const onSearch = (e: FormEvent) => {
    e.preventDefault();
    const text = q.trim();
    if (text) navigate(`/search?q=${encodeURIComponent(text)}`);
  };

  const logo =
    branding?.logoVersion && slug ? (
      <img src={logoUrl(slug, branding.logoVersion)} height={32} alt="" className={classes.tenantLogo} />
    ) : (
      <img src="/brand-mark.png" width={32} height={32} alt="" className={classes.brandMark} />
    );

  const toolIcon = (to: string, label: string, icon: React.ReactNode) => (
    <Tooltip label={label} openDelay={150}>
      <ActionIcon
        component={Link}
        to={to}
        variant="subtle"
        size={38}
        radius="md"
        aria-label={label}
        className={classes.tool}
        data-active={location.pathname === to || location.pathname.startsWith(`${to}/`) || undefined}
      >
        {icon}
      </ActionIcon>
    </Tooltip>
  );

  const lists = [
    { to: '/tasks/draft', label: t('nav.draft'), icon: <IconFileDescription size={18} stroke={1.6} />, n: c?.draft },
    { to: '/tasks/completed', label: t('nav.completed'), icon: <IconRosetteDiscountCheck size={18} stroke={1.6} />, n: c?.completed },
    { to: '/tasks/archived', label: t('nav.archived'), icon: <IconArchive size={18} stroke={1.6} /> },
    { to: '/delegation', label: t('nav.delegation'), icon: <IconUserShare size={18} stroke={1.6} /> },
    { to: '/signature', label: t('nav.signature'), icon: <IconSignature size={18} stroke={1.6} /> },
  ];

  const languageSwitch = (
    <SegmentedControl
      size="xs"
      value={language}
      onChange={(v) => void setLanguage(v as 'en' | 'ar')}
      data={[
        { value: 'en', label: <span lang="en">English</span> },
        { value: 'ar', label: <span lang="ar">العربية</span> },
      ]}
      aria-label={t('header.languageLabel')}
    />
  );
  const themeSwitch = (
    <SegmentedControl
      size="xs"
      value={colorScheme === 'dark' ? 'dark' : 'light'}
      onChange={(v) => setColorScheme(v as 'light' | 'dark')}
      data={[
        { value: 'light', label: t('header.light') },
        { value: 'dark', label: t('header.dark') },
      ]}
      aria-label={t('header.appearance')}
    />
  );

  return (
    <div className={classes.shell}>
      <a href="#main" className={classes.skip}>
        {t('app.skipToContent')}
      </a>
      <header className={classes.header}>
        <div className={classes.bar}>
          <Burger
            opened={opened}
            onClick={() => setMenuOpenOn(opened ? null : location.pathname)}
            hiddenFrom="md"
            size="sm"
            aria-label={opened ? t('nav.closeMenu') : t('nav.openMenu')}
          />
          <UnstyledButton component={Link} to="/" className={classes.brand}>
            {logo}
            <span className={classes.brandText}>
              <Text component="span" fw={600} lineClamp={1} display="block" className={classes.brandName}>
                {portalName}
              </Text>
              <Text component="span" display="block" className={classes.brandHint} visibleFrom="sm">
                {t('nav.portalHint')}
              </Text>
            </span>
          </UnstyledButton>

          <Box component="nav" aria-label={t('nav.main')} className={classes.links} visibleFrom="md">
            {links.map((l) => (
              <Link key={l.to} to={l.to} className={classes.link} data-active={isActive(l) || undefined} aria-current={isActive(l) ? 'page' : undefined}>
                {l.label}
                {!!l.count && (
                  <span className={classes.count} aria-label={t('nav.waitingCount', { n: l.count })}>
                    {formatNumber(l.count, language)}
                  </span>
                )}
              </Link>
            ))}
          </Box>

          <Box component="form" role="search" onSubmit={onSearch} className={classes.search} visibleFrom="lg">
            <TextInput
              ref={searchRef}
              size="sm"
              value={q}
              onChange={(e) => setQ(e.currentTarget.value)}
              placeholder={t('header.searchPlaceholder')}
              aria-label={t('header.search')}
              leftSection={<IconSearch size={16} />}
              rightSection={<Kbd size="xs">Ctrl K</Kbd>}
              rightSectionWidth={64}
              radius="md"
              type="search"
            />
          </Box>

          <Group gap={6} ms="auto" wrap="nowrap" className={classes.right}>
            <ActionIcon component={Link} to="/search" variant="subtle" color="gray" size={38} radius="md" hiddenFrom="lg" aria-label={t('header.search')}>
              <IconSearch size={20} stroke={1.7} />
            </ActionIcon>
            <Button component={Link} to="/services" leftSection={<IconPlus size={17} stroke={2.2} />} className={classes.newBtn} visibleFrom="sm" radius="md">
              {t('newRequest.button')}
            </Button>
            <Tooltip label={t('newRequest.button')}>
              <ActionIcon component={Link} to="/services" size={38} radius="xl" hiddenFrom="sm" aria-label={t('newRequest.button')}>
                <IconPlus size={20} />
              </ActionIcon>
            </Tooltip>
            {studio && (
              <>
                <span className={classes.sep} aria-hidden />
                <Box className={classes.tools} visibleFrom="md">
                  {toolIcon('/studio', t('nav.studio'), <IconPencil size={20} stroke={1.6} />)}
                  {admin && toolIcon('/studio/dashboard', t('nav.reports'), <IconChartBar size={20} stroke={1.6} />)}
                  {admin && toolIcon('/studio/settings', t('nav.settings'), <IconSettings size={20} stroke={1.6} />)}
                </Box>
              </>
            )}
            <NotificationsMenu />
            <Popover
              position="bottom-end"
              width={300}
              shadow="md"
              radius="md"
              opened={accountOpen}
              onChange={setAccountOpen}
              trapFocus
              returnFocus
              transitionProps={{ transition: 'pop-top-right', duration: 160 }}
            >
              <Popover.Target>
                <UnstyledButton className={classes.account} onClick={() => setAccountOpen((o) => !o)} aria-expanded={accountOpen} aria-haspopup="dialog">
                  <Avatar size={36} radius="xl" color="brand" variant="filled" name={me.displayName} aria-hidden />
                  <VisuallyHidden>{t('header.account')}</VisuallyHidden>
                </UnstyledButton>
              </Popover.Target>
              <Popover.Dropdown p={6} role="dialog" aria-label={t('header.account')}>
                <Group gap="sm" px="sm" py="xs" wrap="nowrap">
                  <Avatar size={38} radius="xl" color="brand" variant="filled" name={me.displayName} aria-hidden />
                  <Box miw={0}>
                    <Text fw={600} size="sm" truncate>
                      {me.displayName}
                    </Text>
                    <Text size="xs" c="dimmed" truncate>
                      {me.email}
                    </Text>
                  </Box>
                </Group>
                <Divider my={4} />
                <Group justify="space-between" px="sm" py={6} wrap="nowrap">
                  <Text size="sm">{t('header.languageTitle')}</Text>
                  {languageSwitch}
                </Group>
                <Group justify="space-between" px="sm" py={6} wrap="nowrap">
                  <Text size="sm">{t('header.appearance')}</Text>
                  {themeSwitch}
                </Group>
                <Divider my={4} />
                <nav aria-label={t('nav.lists')} onClick={(e) => (e.target as HTMLElement).closest('a') && setAccountOpen(false)}>
                  {lists.map((l) => (
                    <Link key={l.to} to={l.to} className={classes.accountItem}>
                      <span className={classes.accountIcon}>{l.icon}</span>
                      <span className={classes.accountLabel}>{l.label}</span>
                      {!!l.n && (
                        <Text span size="xs" c="dimmed">
                          {formatNumber(l.n, language)}
                        </Text>
                      )}
                    </Link>
                  ))}
                </nav>
                <Divider my={4} />
                <UnstyledButton className={classes.accountItem} data-danger onClick={() => void auth.signOut()}>
                  <span className={classes.accountIcon}>
                    <IconLogout size={18} />
                  </span>
                  <span className={classes.accountLabel}>{t('auth.signOut')}</span>
                </UnstyledButton>
              </Popover.Dropdown>
            </Popover>
          </Group>
        </div>
      </header>

      <Drawer
        opened={!!phone && opened}
        onClose={() => setMenuOpenOn(null)}
        position={language === 'ar' ? 'right' : 'left'}
        size="xs"
        withCloseButton={false}
        classNames={{ content: classes.drawer, inner: classes.drawerInner, overlay: classes.drawerOverlay }}
        transitionProps={{ duration: 200, timingFunction: 'cubic-bezier(0.2, 0.8, 0.2, 1)' }}
        trapFocus={false}
        lockScroll={false}
      >
        <Box
          component="nav"
          aria-label={t('nav.main')}
          className={classes.drawerNav}
          onClick={(e) => (e.target as HTMLElement).closest('a') && setMenuOpenOn(null)}
        >
          {links.map((l) => (
            <Link key={l.to} to={l.to} className={classes.drawerLink} data-active={isActive(l) || undefined}>
              {l.label}
              {!!l.count && <span className={classes.count}>{formatNumber(l.count, language)}</span>}
            </Link>
          ))}
          <Text size="xs" fw={600} c="dimmed" px="md" mt="md" mb={4}>
            {t('nav.myTasks')}
          </Text>
          {lists.map((l) => (
            <Link key={l.to} to={l.to} className={classes.drawerLink} data-active={location.pathname === l.to || undefined}>
              {l.icon}
              {l.label}
            </Link>
          ))}
          {studio && (
            <>
              <Text size="xs" fw={600} c="dimmed" px="md" mt="md" mb={4}>
                {t('nav.admin')}
              </Text>
              <Link to="/studio" className={classes.drawerLink} data-active={location.pathname === '/studio' || undefined}>
                <IconPencil size={18} stroke={1.6} />
                {t('nav.studio')}
              </Link>
              {admin && (
                <Link to="/studio/dashboard" className={classes.drawerLink}>
                  <IconChartBar size={18} stroke={1.6} />
                  {t('nav.reports')}
                </Link>
              )}
              {admin && (
                <Link to="/studio/settings" className={classes.drawerLink}>
                  <IconSettings size={18} stroke={1.6} />
                  {t('nav.settings')}
                </Link>
              )}
            </>
          )}
          <Box px="md" mt="lg">
            {languageSwitch}
          </Box>
          <Box px="md" mt="sm">
            {themeSwitch}
          </Box>
        </Box>
      </Drawer>

      <main id="main" tabIndex={-1} className={classes.main}>
        <div ref={mainRef} className={classes.content}>
          <Outlet />
        </div>
      </main>
    </div>
  );
}
