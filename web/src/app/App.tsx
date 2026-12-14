import { DirectionProvider, MantineProvider } from '@mantine/core';
import { Notifications } from '@mantine/notifications';
import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { createBrowserRouter, Navigate, RouterProvider } from 'react-router';
import { ApiError } from '../api/client';
import { dirOf, initialLanguage } from '../i18n/i18n';
import { cssVariablesResolver, themeFor } from '../theme/theme';
import { accentOf, type Branding, BrandingContext, DocumentTitle } from './branding';
import { Bootstrap } from './Bootstrap';
import { Layout } from './Layout';
import { EnterToSubmit } from '../components/EnterToSubmit';
import { NotFound } from './NotFound';
import { RouteError } from './RouteError';

// Screens off the first-load path are loaded when opened (first-load JS budget: 300 KB compressed).
const ServicePage = lazy(() =>
  import('../features/service/ServicePage').then((m) => ({
    default: m.ServicePage,
  })),
);
const DraftPage = lazy(() =>
  import('../features/service/ServicePage').then((m) => ({
    default: m.DraftPage,
  })),
);
// The inbox carries the request view (preview pane), so it loads on first visit to it, not with the portal.
// Lists load on first visit to them, keeping the first screen light.
const NewRequestPage = lazy(() => import('../features/home/NewRequestPage').then((m) => ({ default: m.NewRequestPage })));
const TaskListPage = lazy(() => import('../features/lists/TaskListPage').then((m) => ({ default: m.TaskListPage })));
const MyActionsPage = lazy(() => import('../features/lists/MyActionsPage').then((m) => ({ default: m.MyActionsPage })));
const InboxPage = lazy(() => import('../features/inbox/InboxPage').then((m) => ({ default: m.InboxPage })));
const RequestPage = lazy(() =>
  import('../features/request/RequestPage').then((m) => ({
    default: m.RequestPage,
  })),
);
const MemoPage = lazy(() => import('../features/cts/MemoPage').then((m) => ({ default: m.MemoPage })));
const IncomingPage = lazy(() => import('../features/cts/IncomingPage').then((m) => ({ default: m.IncomingPage })));
const VerifyPage = lazy(() => import('../features/cts/VerifyPage').then((m) => ({ default: m.VerifyPage })));
// The public check behind a memo's QR code: no sign-in.
const verifyCode = /^\/verify\/([A-Za-z0-9_-]{1,64})\/?$/.exec(window.location.pathname)?.[1];
const DelegationPage = lazy(() =>
  import('../features/delegation/DelegationPage').then((m) => ({
    default: m.DelegationPage,
  })),
);
const SearchPage = lazy(() =>
  import('../features/search/SearchPage').then((m) => ({
    default: m.SearchPage,
  })),
);

// The Studio: its own chunks, loaded only by people who design services.
const studio = <K extends string>(load: () => Promise<Record<K, React.ComponentType>>, name: K) =>
  lazy(() => import('../studio/modules').then(load).then((m) => ({ default: m[name] })));
const StudioHome = studio(() => import('../studio/StudioHome'), 'StudioHome');
const ScenariosPage = studio(() => import('../studio/ScenariosPage'), 'ScenariosPage');
const StudioAppPage = studio(() => import('../studio/AppPage'), 'AppPage');
const StudioServicePage = studio(() => import('../studio/ServiceAdminPage'), 'ServiceAdminPage');
const StudioChangePage = studio(() => import('../studio/ChangePage'), 'ChangePage');
const FormDesignerPage = studio(() => import('../studio/FormDesigner'), 'FormDesignerPage');
const WorkflowDesignerPage = studio(() => import('../studio/WorkflowDesigner'), 'WorkflowDesignerPage');
const TemplatePage = studio(() => import('../studio/documents/TemplatePage'), 'TemplatePage');
const ServiceEditorPage = studio(() => import('../studio/ServiceEditor'), 'ServiceEditorPage');
const ServiceDesignPage = studio(() => import('../studio/ServiceDesign'), 'ServiceDesignPage');
const StudioRolesPage = studio(() => import('../studio/GovernancePages'), 'RolesPage');
const StudioAuditPage = studio(() => import('../studio/GovernancePages'), 'AuditPage');
const PeoplePage = studio(() => import('../studio/admin/PeoplePage'), 'PeoplePage');
const PersonPage = studio(() => import('../studio/admin/PersonPage'), 'PersonPage');
const DepartmentsPage = studio(() => import('../studio/admin/DepartmentsPage'), 'DepartmentsPage');
const GroupsPage = studio(() => import('../studio/admin/GroupsPage'), 'GroupsPage');
const GroupPage = studio(() => import('../studio/admin/GroupsPage'), 'GroupPage');
const NotificationsPage = studio(() => import('../studio/admin/NotificationsPage'), 'NotificationsPage');
const NotificationEditorPage = studio(() => import('../studio/admin/NotificationsPage'), 'NotificationEditorPage');
const DashboardPage = studio(() => import('../studio/admin/InsightsPages'), 'DashboardPage');
const ReportPage = studio(() => import('../studio/admin/InsightsPages'), 'ReportPage');
const SettingsPage = studio(() => import('../studio/admin/SettingsPage'), 'SettingsPage');
const MemoTemplatesPage = studio(() => import('../studio/admin/MemoTemplatesPage'), 'MemoTemplatesPage');
const PartiesPage = studio(() => import('../studio/admin/PartiesPage'), 'PartiesPage');
const ProfileFieldsPage = studio(() => import('../studio/admin/ProfileFieldsPage'), 'ProfileFieldsPage');

// One loading boundary for every screen sits around the page in the Layout: navigations run as
// transitions, so the screen you are on stays until the next one is ready (no blank flash).
const page = (el: React.ReactNode) => el;

/** The everyday screens, fetched in the background once the portal is idle, so opening them is instant. */
const everyday = [
  () => import('../features/inbox/InboxPage'),
  () => import('../features/request/RequestPage'),
  () => import('../features/service/ServicePage'),
  () => import('../features/search/SearchPage'),
  () => import('../features/delegation/DelegationPage'),
];
function usePrefetchScreens() {
  useEffect(() => {
    const run = () => everyday.forEach((load) => void load().catch(() => undefined));
    if ('requestIdleCallback' in window) {
      const id = window.requestIdleCallback(run, { timeout: 4000 });
      return () => window.cancelIdleCallback(id);
    }
    const id = setTimeout(run, 1500);
    return () => clearTimeout(id);
  }, []);
}

// Created after sign-in completes, so it starts from the path the user came back to
// (not the /auth/callback URL the IdP redirected to).
const routes = () =>
  createBrowserRouter([
    {
      element: <Layout />,
      children: [
        {
          errorElement: <RouteError />,
          children: [
            { path: '/', element: <Navigate to="/tasks/inbox" replace /> },
            { path: '/services', element: <NewRequestPage /> },
            { path: '/services/:code', element: page(<ServicePage />) },
            { path: '/drafts/:id', element: page(<DraftPage />) },
            { path: '/requests/:id', element: page(<RequestPage />) },
            { path: '/memos/incoming', element: page(<IncomingPage />) },
            { path: '/memos/:id', element: page(<MemoPage />) },
            { path: '/tasks/inbox', element: page(<InboxPage />) },
            {
              path: '/tasks/todo',
              element: <TaskListPage key="todo" kind="todo" />,
            },
            {
              path: '/tasks/open',
              element: <TaskListPage key="open" kind="open" />,
            },
            {
              path: '/tasks/draft',
              element: <TaskListPage key="draft" kind="draft" />,
            },
            {
              path: '/tasks/completed',
              element: <TaskListPage key="completed" kind="completed" />,
            },
            {
              path: '/tasks/archived',
              element: <TaskListPage key="archived" kind="archived" />,
            },
            { path: '/tasks/actions', element: page(<MyActionsPage />) },
            { path: '/delegation', element: page(<DelegationPage />) },
            { path: '/search', element: page(<SearchPage />) },
            { path: '/studio', element: page(<StudioHome />) },
            { path: '/studio/scenarios', element: page(<ScenariosPage />) },
            { path: '/studio/apps/:app', element: page(<StudioAppPage />) },
            { path: '/studio/apps/:app/services/:code', element: page(<StudioServicePage />) },
            { path: '/studio/apps/:app/services/:code/documents/:id', element: page(<TemplatePage />) },
            { path: '/studio/changes/:id', element: page(<StudioChangePage />) },
            { path: '/studio/changes/:id/form/:versionId', element: page(<FormDesignerPage />) },
            { path: '/studio/changes/:id/approval/:versionId', element: page(<WorkflowDesignerPage />) },
            { path: '/studio/changes/:id/service/:versionId', element: page(<ServiceEditorPage />) },
            { path: '/studio/changes/:id/design/:versionId', element: page(<ServiceDesignPage />) },
            { path: '/studio/roles', element: page(<StudioRolesPage />) },
            { path: '/studio/audit', element: page(<StudioAuditPage />) },
            { path: '/studio/people', element: page(<PeoplePage />) },
            { path: '/studio/people/:id', element: page(<PersonPage />) },
            { path: '/studio/departments', element: page(<DepartmentsPage />) },
            { path: '/studio/groups', element: page(<GroupsPage />) },
            { path: '/studio/groups/:id', element: page(<GroupPage />) },
            { path: '/studio/notifications', element: page(<NotificationsPage />) },
            { path: '/studio/notifications/:id', element: page(<NotificationEditorPage />) },
            { path: '/studio/dashboard', element: page(<DashboardPage />) },
            { path: '/studio/reports/:app', element: page(<ReportPage />) },
            { path: '/studio/settings', element: page(<SettingsPage />) },
            { path: '/studio/memo-templates', element: page(<MemoTemplatesPage />) },
            { path: '/studio/parties', element: page(<PartiesPage />) },
            { path: '/studio/profile-fields', element: page(<ProfileFieldsPage />) },
            { path: '*', element: <NotFound /> },
          ],
        },
      ],
    },
  ]);

function Routes() {
  const [router] = useState(routes);
  usePrefetchScreens();
  return <RouterProvider router={router} />;
}

/** Client errors (4xx) are answers, not outages: never retried. */
const retry = (count: number, error: unknown) => !(error instanceof ApiError && error.status < 500) && count < 2;

export function App() {
  const [client] = useState(
    () =>
      new QueryClient({
        queryCache: new QueryCache(),
        mutationCache: new MutationCache(),
        defaultOptions: {
          queries: { retry, staleTime: 30_000, refetchOnWindowFocus: true },
        },
      }),
  );
  const [brand, setBrand] = useState<{ branding: Branding | null; slug: string | null }>({ branding: null, slug: null });
  const brandingState = useMemo(
    () => ({ ...brand, setBranding: (branding: Branding | null, slug?: string | null) => setBrand((b) => ({ branding, slug: slug ?? b.slug })) }),
    [brand],
  );
  const accent = accentOf(brand.branding);
  const theme = useMemo(() => themeFor(accent), [accent]);
  return (
    <DirectionProvider initialDirection={dirOf(initialLanguage())} detectDirection>
      <BrandingContext.Provider value={brandingState}>
        <MantineProvider theme={theme} cssVariablesResolver={cssVariablesResolver} defaultColorScheme="light">
          <Notifications position="top-center" limit={3} />
          <EnterToSubmit />
          <QueryClientProvider client={client}>
            <DocumentTitle>
              {verifyCode ? (
                <Suspense fallback={null}>
                  <VerifyPage code={verifyCode} />
                </Suspense>
              ) : (
                <Bootstrap>
                  <Routes />
                </Bootstrap>
              )}
            </DocumentTitle>
          </QueryClientProvider>
        </MantineProvider>
      </BrandingContext.Provider>
    </DirectionProvider>
  );
}
