import {
  ActionIcon,
  Box,
  Button,
  Divider,
  Group,
  Popover,
  SegmentedControl,
  Skeleton,
  Stack,
  Text,
  Tooltip,
  UnstyledButton,
  useMantineColorScheme,
  VisuallyHidden,
} from '@mantine/core';
import { useHotkeys, useMediaQuery } from '@mantine/hooks';
import {
  IconFilePlus,
  IconArchive,
  IconChartBar,
  IconFileDescription,
  IconInbox,
  IconLogout,
  IconLayoutGrid,
  IconHistory,
  IconRosetteDiscountCheck,
  IconSearch,
  IconSettings,
  IconTopologyStar3,
  IconUserShare,
} from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { type ReactNode, Suspense, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Outlet, useLocation, useNavigate } from 'react-router';
import type { Counters } from '../api/types';
import { NotificationsMenu } from '../components/NotificationsMenu';
import { QuickSearch } from '../features/search/QuickSearch';
import { logoUrl, useBranding, usePortalName } from './branding';
import { formatNumber } from './format';
import { PersonAvatar } from '../components/PersonAvatar';
import classes from './Layout.module.css';
import { type TextSize, useTextSize } from './textSize';
import { ServicesRail } from './ServicesRail';
import { useSession } from './session';
import { useGreeting } from './greeting';

interface RailLink {
  to: string;
  label: string;
  icon: typeof IconInbox;
  count?: number;
  /** Also active on these paths (a request opened from the self portal belongs to it). */
  match?: string[];
  /** Overrides the path rule (Studio owns /studio/* except Reports and Settings). */
  active?: boolean;
}

/**
 * Masar frame: a fixed icon rail on the reading-start side (left in English, right in
 * Arabic) and a top bar. The rail holds the profile (language, appearance, settings,
 * archive, delegation, sign out), Self portal with what waits for you, Drafts, Completed,
 * then the tools the user may use (Reports, Studio). The top bar keeps the brand, search
 * and Service Portal, the main action, plus notifications. Tablets show the rail's icons
 * only; phones move it to a bottom bar.
 */
export function Layout() {
  const { t } = useTranslation();
  const { branding, slug } = useBranding();
  const portalName = usePortalName();
  const { api, me, language, setLanguage, auth } = useSession();
  const { colorScheme, setColorScheme } = useMantineColorScheme();
  const [textSize, setTextSize] = useTextSize();
  const location = useLocation();
  const navigate = useNavigate();
  const [accountOpen, setAccountOpen] = useState(false);
  const phone = useMediaQuery('(max-width: 47.99em)', false, { getInitialValueInEffect: false });
  // Wide screens: no top bar; the page bar (greeting, search, language, bell) sits atop the content.
  const wideBar = useMediaQuery('(min-width: 75em)', false, { getInitialValueInEffect: false });
  const greeting = useGreeting();
  const searchRef = useRef<HTMLInputElement>(null);
  const mainRef = useRef<HTMLDivElement>(null);

  const counters = useQuery({
    queryKey: ['counters'],
    queryFn: () => api.get<Counters>('/tasks/counters'),
    refetchInterval: 60_000,
  });
  const c = counters.data;

  const studio = me.roles.some((r) => r.startsWith('studio.'));
  const admin = me.roles.includes('studio.admin');

  // Waiting for you: decisions in your approval inbox plus work assigned to you.
  const waiting = (c?.inbox ?? 0) + (c?.todo ?? 0);
  // The Self portal (the inbox) has a fixed shortcut to write a memo, next to the search.
  const selfPortal = location.pathname === '/tasks/inbox';
  const inStudio = location.pathname === '/studio' || (location.pathname.startsWith('/studio/') && !/^\/studio\/(dashboard|settings)/.test(location.pathname));
  const rail: RailLink[] = [
    { to: '/tasks/inbox', label: t('nav.inbox'), icon: IconInbox, count: waiting, match: ['/requests/'] },
    { to: '/tasks/draft', label: t('nav.draft'), icon: IconFileDescription, match: ['/drafts/'] },
    { to: '/tasks/completed', label: t('nav.completed'), icon: IconRosetteDiscountCheck },
    // What I approved, rejected or returned; on phones it sits in the profile panel instead.
    ...(phone ? [] : [{ to: '/tasks/actions', label: t('nav.actions'), icon: IconHistory }]),
  ];
  const tools: RailLink[] = [
    ...(admin ? [{ to: '/studio/dashboard', label: t('nav.reports'), icon: IconChartBar }] : []),
    ...(studio ? [{ to: '/studio', label: t('nav.studio'), icon: IconTopologyStar3, active: inStudio }] : []),
  ];
  const isActive = (l: RailLink) =>
    l.active ?? (location.pathname === l.to || location.pathname.startsWith(`${l.to}/`) || !!l.match?.some((m) => location.pathname.startsWith(m)));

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

  const logo =
    branding?.logoVersion && slug ? (
      <img src={logoUrl(slug, branding.logoVersion)} height={phone ? 32 : wideBar ? 64 : 44} alt="" className={classes.tenantLogo} />
    ) : (
      <img src="/brand-mark.png" width={phone ? 32 : wideBar ? 64 : 44} height={phone ? 32 : wideBar ? 64 : 44} alt="" className={classes.brandMark} />
    );

  // The profile panel: what is not on the rail. Studio and Settings join it on phones, where the bottom bar has no room.
  const lists = [
    ...(phone && studio ? [{ to: '/studio', label: t('nav.studio'), icon: <IconTopologyStar3 size={18} stroke={1.6} />, n: undefined }] : []),
    ...(phone && admin ? [{ to: '/studio/settings', label: t('nav.settings'), icon: <IconSettings size={18} stroke={1.6} />, n: undefined }] : []),
    ...(phone ? [{ to: '/tasks/actions', label: t('nav.actions'), icon: <IconHistory size={18} stroke={1.6} />, n: undefined }] : []),
    { to: '/tasks/archived', label: t('nav.archived'), icon: <IconArchive size={18} stroke={1.6} />, n: c?.archived },
    { to: '/delegation', label: t('nav.delegation'), icon: <IconUserShare size={18} stroke={1.6} />, n: undefined },
  ];

  const railItem = (l: RailLink) => {
    const on = isActive(l);
    const Icon = l.icon;
    return (
      <Link key={l.to} to={l.to} className={classes.railItem} data-active={on || undefined} aria-current={on ? 'page' : undefined}>
        <span className={classes.railIcon}>
          <Icon size={22} stroke={on ? 1.9 : 1.6} aria-hidden />
          {!!l.count && <span className={classes.railBadge}>{formatNumber(l.count, language)}</span>}
        </span>
        <span className={classes.railLabel}>{l.label}</span>
        {!!l.count && <VisuallyHidden>{t('nav.waitingCount', { n: l.count })}</VisuallyHidden>}
      </Link>
    );
  };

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

  const textSizeSwitch = (
    <SegmentedControl
      size="xs"
      value={textSize}
      onChange={(v) => setTextSize(v as TextSize)}
      data={[
        { value: 'normal', label: t('header.textNormal') },
        { value: 'large', label: t('header.textLarge') },
      ]}
      aria-label={t('header.textSize')}
    />
  );

  const profilePanel = (
    <Popover.Dropdown p={6} role="dialog" aria-label={t('header.account')}>
      <Group gap="sm" px="sm" py="xs" wrap="nowrap">
        <PersonAvatar userId={me.id} size={38} radius="xl" color="brand" variant="filled" name={me.displayName} aria-hidden />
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
      <Group justify="space-between" px="sm" py={6} wrap="nowrap">
        <Text size="sm">{t('header.textSize')}</Text>
        {textSizeSwitch}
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
  );

  // The account panel opens from the profile item of the rail (the bottom bar on phones).
  const account = (target: ReactNode) => (
    <Popover
      position={phone ? 'top-end' : language === 'ar' ? (wideBar ? 'left-end' : 'left-start') : wideBar ? 'right-end' : 'right-start'}
      width={300}
      shadow="md"
      radius="md"
      offset={phone ? 10 : 14}
      opened={accountOpen}
      onChange={setAccountOpen}
      trapFocus
      returnFocus
      transitionProps={{ transition: 'pop', duration: 0 }}
    >
      <Popover.Target>{target}</Popover.Target>
      {profilePanel}
    </Popover>
  );

  const profileItem = account(
    <UnstyledButton
      className={`${classes.railItem} ${classes.railProfile}`}
      onClick={() => setAccountOpen((o) => !o)}
      aria-expanded={accountOpen}
      aria-haspopup="dialog"
    >
      <span className={classes.railIcon}>
        <PersonAvatar
          userId={me.id}
          size={phone ? 30 : wideBar ? 38 : 44}
          radius="xl"
          color="brand"
          variant="filled"
          name={me.displayName}
          className={classes.railAvatar}
          aria-hidden
        />
      </span>
      <span className={classes.railLabel}>{t('nav.profile')}</span>
    </UnstyledButton>,
  );

  return (
    <div className={classes.shell}>
      <a href="#main" className={classes.skip}>
        {t('app.skipToContent')}
      </a>
      {/* Wide screens: the logo stands above the rail, on the line of the greeting. */}
      {wideBar && (
        <Link to="/tasks/inbox" className={classes.railLogo} aria-label={portalName}>
          {logo}
        </Link>
      )}
      <nav aria-label={t('nav.main')} className={classes.rail}>
        {!wideBar && (
          <>
            {profileItem}
            <span className={classes.railSep} aria-hidden />
          </>
        )}
        {rail.map(railItem)}
        {tools.length > 0 && <span className={classes.railSep} aria-hidden />}
        {tools.filter((l) => !(phone && l.to === '/studio')).map(railItem)}
        {/* Settings sit at the foot of the rail card, apart from the daily lists. */}
        {!phone && (admin || wideBar) && (
          <div className={classes.railFoot}>
            {admin && railItem({ to: '/studio/settings', label: t('nav.settings'), icon: IconSettings })}
            {/* Wide screens: the logo heads the rail, so your account sits at its foot. */}
            {wideBar && profileItem}
          </div>
        )}
      </nav>
      <div className={classes.frame}>
        {!wideBar && (
          <header className={classes.header}>
            <div className={classes.bar}>
              <UnstyledButton component={Link} to="/tasks/inbox" className={classes.brand}>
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

              <Box role="search" className={classes.search} visibleFrom="md">
                <QuickSearch inputRef={searchRef} />
              </Box>

              <Group gap={6} ms="auto" wrap="nowrap" className={classes.right}>
                <ActionIcon component={Link} to="/search" variant="subtle" color="gray" size={38} radius="md" hiddenFrom="md" aria-label={t('header.search')}>
                  <IconSearch size={20} stroke={1.7} />
                </ActionIcon>
                <Button
                  component={Link}
                  to="/services"
                  leftSection={<IconLayoutGrid size={17} stroke={2} />}
                  className={classes.newBtn}
                  visibleFrom="sm"
                  hiddenFrom="lg" /* wide screens have "All services" at the top of the services rail */
                  radius="md"
                >
                  {t('newRequest.button')}
                </Button>
                <Tooltip label={t('newRequest.button')}>
                  <ActionIcon component={Link} to="/services" size={38} radius="xl" hiddenFrom="sm" aria-label={t('newRequest.button')}>
                    <IconLayoutGrid size={20} />
                  </ActionIcon>
                </Tooltip>
                <NotificationsMenu />
              </Group>
            </div>
          </header>
        )}

        <ServicesRail />
        <main id="main" tabIndex={-1} className={classes.main}>
          {wideBar && (
            <div className={classes.pageBar}>
              <div className={classes.pageTitle}>
                <span className={classes.pageHello}>
                  <GreetingText hello={greeting.hello} name={greeting.name} />
                </span>
                <span className={classes.pageDate}>{greeting.today}</span>
              </div>
              <Box role="search" className={classes.pageSearch}>
                <QuickSearch inputRef={searchRef} />
              </Box>
              {selfPortal && (
                <Button component={Link} to="/services/internal-memo" leftSection={<IconFilePlus size={17} />} radius="md" className={classes.memoBtn}>
                  {t('cts.newMemoShort')}
                </Button>
              )}
              <Tooltip label={t('header.languageTitle')}>
                <UnstyledButton
                  className={classes.langBtn}
                  onClick={() => void setLanguage(language === 'ar' ? 'en' : 'ar')}
                  lang={language === 'ar' ? 'en' : 'ar'}
                  aria-label={language === 'ar' ? 'EN · English' : 'ع · العربية'}
                >
                  {language === 'ar' ? 'EN' : 'ع'}
                </UnstyledButton>
              </Tooltip>
              <NotificationsMenu />
            </div>
          )}
          <div ref={mainRef} className={classes.content}>
            <Suspense fallback={<PageLoading />}>
              <Outlet />
            </Suspense>
          </div>
        </main>
      </div>
    </div>
  );
}

/** While a screen's code loads for the first time: the shape of a page, not a spinner. */
function PageLoading() {
  const { t } = useTranslation();
  return (
    <Stack gap="md" py="md" role="status" aria-label={t('app.loading')} aria-busy>
      <Skeleton height={26} width="34%" radius="md" />
      <Skeleton height={14} width="52%" radius="xl" />
      <Skeleton height={180} radius="lg" mt="sm" />
    </Stack>
  );
}

/** "Good evening, Omar": the greeting light, the name bold. */
function GreetingText({ hello, name }: { hello: string; name: string }) {
  const at = name ? hello.lastIndexOf(name) : -1;
  if (at < 0) return <>{hello}</>;
  return (
    <>
      <span className={classes.pageHelloLight}>{hello.slice(0, at)}</span>
      {name}
      {hello.slice(at + name.length)}
    </>
  );
}
