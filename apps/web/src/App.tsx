import { Navigate, Router, Route, useIsRouting, useLocation, usePreloadRoute, type RouteSectionProps } from "@solidjs/router";
import {
  ErrorBoundary,
  Match,
  Show,
  Suspense,
  Switch,
  createComputed,
  createEffect,
  createRenderEffect,
  createSignal,
  on,
  lazy,
  createMemo,
  createResource,
  onCleanup,
  onMount,
  untrack,
  type Component,
  type JSX,
} from "solid-js";
import { PageNavigationContext } from "./api/core";
import { getDurableMode } from "./api/durable-mode";
import { prefetchChat } from "./lib/chat-prefetch";
import { adminGatewayFromSearch } from "./lib/gateway-choice";
import { useSectionGateways } from "./lib/section-gateway";
import { connectPromptRequest } from "./components/connect-prompt-state";
import { SessionSearch } from "./components/SessionSearch";
import { TurnNotifier } from "./components/TurnNotifier";
import { LeftNavShell } from "./components/LeftNavShell";
import { EmptyState } from "./components/ui/EmptyState";
import { PageToolbar } from "./components/PageToolbar";
import { SETTINGS_REDIRECT_PATHS, SettingsRedirect } from "./pages/SettingsRedirect";
import { accountTeamsPath } from "./lib/account-teams";
import { ImpersonationBanner } from "./components/ImpersonationBanner";
import {
  capabilitiesReady,
  capabilities,
  capabilitiesFailed,
  configuredPlatformName,
  isExtensionEnabled,
  loadCapabilities,
  reloadCapabilities,
} from "./lib/capabilities";
import {
  toggleSidebarCollapsed,
  toggleZenMode,
  zenMode,
} from "./lib/layout";
import {
  getDefaultExtensionHome,
  getExtensionHome,
  renderExtensionRoutes,
} from "./lib/web-route-registry";
import { knownAgents, loadAgents } from "./lib/agent-list";
import { chatItemTitle, documentTitle } from "./lib/document-title";
import {
  preloadAgents, preloadArchive, preloadDashboards, preloadProject, preloadRoom, preloadSettings, preloadSkills,
} from "./lib/page-preloads";
import { stripBase } from "./lib/path";
import { sectionHome } from "./lib/sections";
import { hasStaffRole, isSuperadmin } from "./lib/roles";
import { ToastHost } from "./lib/toast";
import { releaseCatalogChanged } from "./lib/release-catalog-events";
import { isDesktopWindow } from "./lib/desktop-window";
import { SetupGate } from "./desktop-setup/SetupGate";
import { reportPageError } from "./lib/renderer-errors";
import { useScheduleAlerts } from "./lib/schedule-alerts";
import { DeviceNotSignedIn } from "./components/DeviceNotSignedIn";
import { SignIn } from "./pages/SignIn";
import { clearCached } from "./api/cache";
import { deviceSignedOut } from "./lib/device-sign-in";

type PageComponent = Component & { preload?: () => unknown };

function lazyPage<T>(load: () => Promise<T>, pick: (mod: T) => Component<never>): PageComponent {
  const Page = lazy(async () => ({ default: pick(await load()) as Component }));
  return Object.assign(() => <Page />, { preload: () => Page.preload() });
}

const LazyAuthGuard = lazy(() => import("./auth/AuthGuard"));
const LazyDesktopSetup = lazy(() => import("./desktop-setup/Wizard"));
const LazyLoginPage = lazy(() => import("./pages/Login"));
const LazyConnectToolsPrompt = lazy(async () => ({ default: (await import("./components/ConnectToolsPrompt")).ConnectToolsPrompt }));
const LazyUpdateCard = lazy(async () => ({ default: (await import("./components/UpdateCard")).UpdateCard }));
const LazyExtensionUpdatesList = lazy(async () => ({ default: (await import("./components/ExtensionUpdatesList")).ExtensionUpdatesList }));
const LazySettingsFrame = lazy(async () => ({ default: (await import("./components/SettingsFrame")).SettingsFrame }));
const LazySettingsIndexRoute = lazyPage(() => import("./pages/SettingsRoutes"), (m) => m.SettingsIndexRoute);
const LazyGatewayUpdatesPage = lazyPage(() => import("./pages/GatewayUpdates"), (m) => m.GatewayUpdatesPage);
const LazyServerClisPage = lazyPage(() => import("./pages/SettingsRoutes"), (m) => m.ServerClisPage);
const LazyLegacyAdminRoute = lazyPage(() => import("./pages/SettingsRoutes"), (m) => m.LegacyAdminRoute);
const LazyLegacyLocalClisRoute = lazyPage(() => import("./pages/SettingsRoutes"), (m) => m.LegacyLocalClisRoute);
const LazyConfigurationRoute = lazy(async () => ({ default: (await import("./pages/SettingsRoutes")).ConfigurationRoute }));
const LazyAdministrationRoute = lazy(async () => ({ default: (await import("./pages/SettingsRoutes")).AdministrationRoute }));
const LazyQuotaPage = lazy(async () => ({ default: (await import("./pages/SettingsRoutes")).QuotaPage }));
const LazyChatView = lazyPage(() => import("./components/ChatView"), (m) => m.ChatView);
const LazyMainAgentHome = lazyPage(() => import("./pages/MainAgentHome"), (m) => m.MainAgentHome);
const LazyAgentCatalog = lazyPage(() => import("./pages/AgentCatalog"), (m) => m.AgentCatalog);
const LazyNewAgent = lazyPage(() => import("./pages/NewAgent"), (m) => m.NewAgent);
const LazyEditAgentRedirect = lazyPage(() => import("./pages/EditAgentRedirect"), (m) => m.EditAgentRedirect);
const LazyScheduleRuns = lazyPage(() => import("./pages/ScheduleRuns"), (m) => m.ScheduleRuns);
const LazyWebhookRuns = lazyPage(() => import("./pages/WebhookRuns"), (m) => m.WebhookRuns);
const LazyJobRunPage = lazyPage(() => import("./pages/run-page/JobRunPage"), (m) => m.JobRunPage);
const LazyChatProject = lazyPage(() => import("./pages/ChatProject"), (m) => m.ChatProject);
const LazyRemovedFeature = lazyPage(() => import("./pages/RemovedFeature"), (m) => m.RemovedFeature);
const LazySharedChat = lazyPage(() => import("./pages/SharedChat"), (m) => m.SharedChat);
const LazyDashboards = lazyPage(() => import("./pages/Dashboards"), (m) => m.Dashboards);
const LazyDashboard = lazyPage(() => import("./pages/Dashboard"), (m) => m.Dashboard);
const LazyArtifacts = lazyPage(() => import("./pages/Artifacts"), (m) => m.Artifacts);
const LazyAgentConversations = lazyPage(() => import("./pages/AgentConversations"), (m) => m.AgentConversations);
const LazyOpenLoops = lazyPage(() => import("./pages/OpenLoops"), (m) => m.OpenLoops);
const LazyGroup = lazyPage(() => import("./pages/Group"), (m) => m.Group);
const LazyExtensionItem = lazyPage(() => import("./pages/ExtensionItem"), (m) => m.ExtensionItem);
const LazyConversationPage = lazyPage(() => import("./pages/agent-conversations/ConversationPage"), (m) => m.ConversationPage);
const LazySkills = lazyPage(() => import("./pages/Skills"), (m) => m.Skills);
const LazyRoomRoute = lazyPage(() => import("./pages/Room"), (m) => m.RoomRoute);
const LazySessionArchive = lazyPage(() => import("./pages/SessionArchive"), (m) => m.SessionArchive);
const LazyAccountSettings = lazyPage(() => import("./pages/AccountSettings"), (m) => m.AccountSettings);
const LazyAccountTeams = lazyPage(() => import("./pages/AccountTeams"), (m) => m.AccountTeams);
const LazyAccountConnections = lazyPage(() => import("./pages/AccountConnections"), (m) => m.AccountConnections);
const LazyRemoteGateways = lazyPage(() => import("./pages/RemoteGateways"), (m) => m.RemoteGateways);
const LazyRemoteAccess = lazyPage(() => import("./pages/RemoteAccess"), (m) => m.RemoteAccess);
/** A signed-in device cannot link a gateway. The Remote access page says where to do it. */
const LinkedGatewaysRoute = () =>
  capabilities.remoteAccess === "device" ? <Navigate href="/settings/remote-access" /> : <LazyRemoteGateways />;
const LazyGatewayLinks = lazyPage(() => import("./pages/GatewayLinks"), (m) => m.GatewayLinks);
const LazyGatewayLink = lazyPage(() => import("./pages/GatewayLink"), (m) => m.GatewayLink);
const LazyProviders = lazy(async () => ({ default: (await import("./pages/Providers")).Providers }));
const LazyProvidersPage = lazy(async () => ({ default: (await import("./pages/SettingsRoutes")).ProvidersPage }));
const LazyLocalClis = lazyPage(() => import("./pages/LocalClis"), (m) => m.LocalClis);
const LazyAdminUsersPage = lazy(() => import("./pages/admin/Users"));
const LazyAdminTeamsPage = lazy(() => import("./pages/admin/Teams"));
const LazyAdminExtensionsPage = lazy(() => import("./pages/admin/Extensions"));
const LazyAdminMcpServersPage = lazy(() => import("./pages/admin/McpServers"));
const LazyAdminQuotaPage = lazy(() => import("./pages/admin/Quota"));
const LazyProjectsSettingsPage = lazy(() => import("./pages/admin/ProjectsSettings"));
const LazyAgentManagementPage = lazy(() => import("./pages/admin/AgentManagement"));
const LazyFeaturesPage = lazy(() => import("./pages/Features"));
const LazyAdminFeaturesPage = lazy(() => import("./pages/Features").then((module) => ({ default: module.AdminFeatures })));
const LazyAgentConversationsSettingsPage = lazy(() => import("./pages/AgentConversationsSettings"));
const LazyAdminAgentConversationsSettingsPage = lazy(() => import("./pages/AgentConversationsSettings")
  .then((module) => ({ default: module.AdminAgentConversationsSettings })));
const LazySubagentsPage = lazy(() => import("./pages/Subagents"));
const LazyAdminSkillsPage = lazy(() => import("./pages/admin/Skills"));
const LazyLocalSkillsPage = lazy(() => import("./pages/LocalSkills"));

function Layout(props: { children?: JSX.Element }) {
  const location = useLocation();
  const desktopWindow = isDesktopWindow();
  const isLoginPage = createMemo(() =>
    stripBase(location.pathname).startsWith("/login")
  );
  // The sign-in page draws its own frames, so it comes before the signed-out page.
  const isSignInPage = createMemo(() => stripBase(location.pathname) === "/sign-in");
  const signedOut = () => !isSignInPage() && deviceSignedOut();
  // The pages without the app. None of the background reads of the app runs on them.
  const outsideApp = () => isSignInPage() || deviceSignedOut();
  const chatAgentId = createMemo(() => {
    const match = stripBase(location.pathname).match(/^\/chat\/([^/]+)/);
    return match ? decodeURIComponent(match[1]) : null;
  });
  const [chatAgents] = createResource(
    () =>
      chatAgentId() &&
      !outsideApp() &&
      capabilitiesReady() &&
      (!capabilities.multiUser || Boolean(capabilities.user))
        ? chatAgentId()
        : null,
    // The sidebar keeps the list current. Only an agent that is not in it yet needs a new read.
    (id) => loadAgents(knownAgents()?.some((agent) => agent.id === id) ? 60_000 : 0)
  );
  const chatAgentName = createMemo(
    () => chatAgents()?.find((agent) => agent.id === chatAgentId())?.name
  );
  // The gateway of the chat agent comes from the resolved agent list, never from its ID suffix.
  const chatGateway = createMemo(() => chatAgents()?.find((agent) => agent.id === chatAgentId())?.gateway);
  useScheduleAlerts(() => !isLoginPage() && !outsideApp(), chatAgentId, chatGateway);

  // The first page can be a chat. Read what it needs while the page is still on its way.
  let opened = false;
  createEffect(() => {
    if (opened || outsideApp() || !capabilitiesReady() || (capabilities.multiUser && !capabilities.user)) return;
    opened = true;
    const agentId = untrack(chatAgentId);
    const query = new URLSearchParams(untrack(() => location.search));
    if (!agentId || query.has("session") || query.has("run")) return;
    void getDurableMode().catch(() => undefined);
    prefetchChat(agentId, query.get("thread") || undefined);
  });

  onMount(() => {
    if (chatAgentId()) void LazyChatView.preload?.();
    // The sign-in page reads them itself. A second read would blur the answer that decides what it sends.
    if (!isSignInPage()) void loadCapabilities().catch(() => undefined);
    // A local write carries no gateway name, which a CustomEvent holds as null. It changes the extensions
    // the gateway loaded, so the app reads the capabilities again.
    const refreshCapabilities = (event: Event) => {
      if (event instanceof CustomEvent && event.detail === null) void reloadCapabilities().catch(() => undefined);
    };
    window.addEventListener(releaseCatalogChanged, refreshCapabilities);
    onCleanup(() => window.removeEventListener(releaseCatalogChanged, refreshCapabilities));
  });

  // The router preloads a link under the mouse. Its focus and touch handlers do nothing: they expect a mouse button.
  const preloadRoute = usePreloadRoute();
  onMount(() => {
    const preload = (event: Event) => {
      const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
      if (link && !link.target && link.origin === window.location.origin) preloadRoute(new URL(link.href), { preloadData: true });
    };
    const options = { passive: true };
    document.addEventListener("focusin", preload, options);
    document.addEventListener("touchstart", preload, options);
    onCleanup(() => {
      document.removeEventListener("focusin", preload);
      document.removeEventListener("touchstart", preload);
    });
  });

  // Nothing of the session stays on a device that is no longer signed in.
  createEffect(() => {
    if (signedOut()) clearCached();
  });

  createEffect(() => {
    if (signedOut()) {
      document.title = configuredPlatformName();
      return;
    }
    document.title = documentTitle({
      pathname: location.pathname,
      brandingName: capabilities.branding?.name,
      agentName: chatItemTitle() ?? chatAgentName(),
    });
  });

  createEffect(() => {
    if (isLoginPage() || outsideApp()) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key === "b" && !event.shiftKey) {
        event.preventDefault();
        toggleSidebarCollapsed();
        return;
      }
      if (key === "z" && event.shiftKey) {
        event.preventDefault();
        toggleZenMode();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    onCleanup(() => window.removeEventListener("keydown", onKeyDown));
  });

  return (
    <>
      <Switch>
      <Match when={isSignInPage()}>
        <div class="app">{props.children}</div>
      </Match>
      <Match when={signedOut()}>
        <div class="app"><DeviceNotSignedIn /></div>
      </Match>
      <Match when={!outsideApp()}>
      <Show when={capabilitiesReady()} fallback={<AppBootSplash />}>
        <div class="app" classList={{ "zen-mode": zenMode(), "desktop-window": desktopWindow,
          "desktop-wizard": desktopWindow && stripBase(location.pathname) === "/setup" }}>
          <ImpersonationBanner />
          <SetupGate>{props.children}</SetupGate>
          <Show when={(capabilities.multiUser && Boolean(capabilities.user)) || Boolean(connectPromptRequest())}>
            <Suspense>
              <LazyConnectToolsPrompt />
            </Suspense>
          </Show>
          <SessionSearch />
          <TurnNotifier enabled={!isLoginPage()} />
        </div>
        <ToastHost />
        <Show when={desktopWindow}>
          <Suspense>
            <LazyExtensionUpdatesList pathname={location.pathname} />
          </Suspense>
        </Show>
        <Suspense>
          <LazyUpdateCard />
        </Suspense>
      </Show>
      </Match>
      </Switch>
      <style>{`
        .app {
          height: 100%;
          display: flex;
          flex-direction: column;
          width: 100%;
        }

        .desktop-window {
          /* The native window buttons span 17-77 pt at any zoom (apps/desktop/src/window-buttons.ts),
             plus a 16 pt gap. The desktop preload sets --desktop-zoom. */
          --desktop-buttons-width: calc(93px / var(--desktop-zoom, 1));
          /* The window buttons stay centred in this band at any zoom. Anything that can reach
             the window's top-left corner keeps it free. */
          --desktop-titlebar-height: 48px;
        }
        .desktop-window .setup-gate-error {
          padding: var(--desktop-titlebar-height) 24px 24px;
        }
        /* Electron reads only a literal app-region value, not var().
           Name each drag region: with a universal selector here, every DOM insertion restyles the whole app. */
        body:is(.driver-active, :has([role="dialog"], [role="alertdialog"], dialog[open], .chat-side-panel-overlay, .session-menu)) .desktop-window :is(.shell-toolbar, .ui-access__brand),
        body:is(.driver-active, :has([role="dialog"], [role="alertdialog"], dialog[open], .chat-side-panel-overlay, .session-menu)) .desktop-window::before {
          -webkit-app-region: no-drag !important;
        }
        .desktop-window:not(.desktop-wizard, :has(.left-nav-shell))::before {
          content: "";
          flex: 0 0 8px;
          margin-inline-start: var(--desktop-buttons-width);
          -webkit-app-region: drag;
        }
        .desktop-window :is(button, a, input, select, textarea, label, [role="menu"], [role="button"], [contenteditable]) {
          -webkit-app-region: no-drag;
        }
        .app.zen-mode {
          background: var(--canvas);
        }
      `}</style>
    </>
  );
}

function AppBootSplash() {
  return <div class="app" />;
}

function GuardedRoute(props: { children?: JSX.Element }) {
  return (
    <Show when={capabilities.multiUser} fallback={props.children}>
      <Suspense fallback={<AppBootSplash />}>
        <LazyAuthGuard>{props.children}</LazyAuthGuard>
      </Suspense>
    </Show>
  );
}

function AppFrame(props: RouteSectionProps) {
  const location = useLocation();
  const gateways = useSectionGateways();
  const isRouting = useIsRouting();
  const [pendingLocation, setPendingLocation] = createSignal<Pick<Location, "pathname" | "search">>();
  const [showProgress, setShowProgress] = createSignal(false);
  const pageUrl = () => location.pathname + location.search;
  let committedUrl = pageUrl();
  createRenderEffect(() => { committedUrl = pageUrl(); });
  const preparingPage = () => isRouting() && pageUrl() !== committedUrl;

  createEffect(() => {
    if (/^\/settings\/admin\/[^/]/.test(stripBase(location.pathname))) {
      const gateway = adminGatewayFromSearch(location.search);
      if (gateway !== undefined) gateways.remember("settings", gateway);
    }
  });

  createComputed(on([() => location.pathname, () => location.search], ([pathname, search]) => {
    // Publish the router's accepted destination outside its transition so the sidebar can respond immediately.
    queueMicrotask(() => {
      if (isRouting()) setPendingLocation({ pathname, search });
    });
  }, { defer: true }));

  createEffect(() => {
    if (!isRouting()) {
      setPendingLocation(undefined);
      setShowProgress(false);
      return;
    }
    const timer = window.setTimeout(() => setShowProgress(true), 150);
    onCleanup(() => window.clearTimeout(timer));
  });

  return (
    <GuardedRoute>
      <LeftNavShell pendingLocation={pendingLocation}>
        <Show when={showProgress()}>
          <div class="navigation-progress" role="progressbar" aria-label="Loading page" />
        </Show>
        <ErrorBoundary fallback={(error, retry) => {
          reportPageError(error);
          return (
            <EmptyState variant="page" icon="triangle-exclamation-point" title="This page hit an error" alert
              actions={[{ label: "Try again", icon: "rotate-cw", onClick: retry }]}>
              The rest of the app still works. Try again, or go back.
            </EmptyState>
          );
        }}>
          <Suspense fallback={<p class="page-loading" role="status">Loading…</p>}>
            <PageNavigationContext.Provider value={preparingPage}>
              {props.children}
            </PageNavigationContext.Provider>
          </Suspense>
        </ErrorBoundary>
      </LeftNavShell>
    </GuardedRoute>
  );
}

/** A settings route behind its guard. The router preloads the chunk of a route component only when it sees `preload` on it. */
function settingsPage(
  Guard: Component<{ page: string; component: Component }> & { preload?: () => unknown },
  page: string,
  component: PageComponent,
) {
  return Object.assign(() => <Guard page={page} component={component} />, {
    preload: () => Promise.all([Guard.preload?.(), component.preload?.()]),
  });
}

const AdminQuotaRoute: PageComponent = Object.assign(() => <LazyQuotaPage local={LazyAdminQuotaPage} />, {
  preload: () => Promise.all([LazyQuotaPage.preload(), LazyAdminQuotaPage.preload()]),
});
const SetupRoute: PageComponent = Object.assign(() => <Suspense><LazyDesktopSetup /></Suspense>, { preload: () => LazyDesktopSetup.preload() });
const GatewayLinkRoute: PageComponent = Object.assign(
  () => <GuardedRoute><Suspense fallback={<AppBootSplash />}><LazyGatewayLink /></Suspense></GuardedRoute>,
  { preload: () => LazyGatewayLink.preload?.() },
);

/** The Features page, for a person who can turn the orchestrator on there. A failed read of the capabilities sends nobody. */
function orchestratorOffHref(pathname: string) {
  if (stripBase(pathname).replace(/\/$/, "") !== "/orchestrator" || capabilitiesFailed() || isExtensionEnabled("orchestrator")) return;
  if (!capabilities.multiUser) return "/settings/features";
  return isSuperadmin(capabilities.user?.role) ? "/settings/admin/features" : undefined;
}

function PageNotFound() {
  const location = useLocation();
  const features = () => orchestratorOffHref(location.pathname);
  return (
    <Show when={!features()} fallback={<Navigate href={features()!} />}>
    <EmptyState variant="page" icon="map-pin-off" title="Page not found"
      actions={[{ label: "Go to Chats", href: sectionHome("chats") }]}>
      Nothing lives at this address. The link may be old or mistyped.
    </EmptyState>
    </Show>
  );
}

const HomeRoute: PageComponent = Object.assign(() => {
  const home = capabilities.home;
  if (typeof home === "string") {
    const Home = getExtensionHome(home);
    if (Home) return <Home />;
  }
  const DefaultHome = getDefaultExtensionHome();
  return DefaultHome ? <DefaultHome /> : <LazyMainAgentHome />;
}, { preload: () => LazyMainAgentHome.preload?.() });

const AgentsRoute: PageComponent = Object.assign(() => (
  <>
    {/* The page names itself. An empty toolbar keeps the shell from printing its section title in the phone top bar. */}
    <PageToolbar>{null}</PageToolbar>
    <LazyAgentCatalog />
  </>
), { preload: () => LazyAgentCatalog.preload?.() });

function TeamsRoute() {
  const destination = () => {
    if (!capabilities.multiUser) return "/agents";
    return hasStaffRole(capabilities.user?.role) ? "/settings/admin/teams" : accountTeamsPath;
  };
  return <Show when={capabilitiesReady()}><Navigate href={destination} /></Show>;
}

function LoginRoute() {
  return (
    <Suspense fallback={<AppBootSplash />}>
      <LazyLoginPage />
    </Suspense>
  );
}

export default function App() {
  return (
    <Router root={Layout} base={import.meta.env.BASE_URL}>
      <Route path="/setup" component={SetupRoute} />
      <Route path="/login" component={LoginRoute} />
      <Route path="/sign-in" component={SignIn} />
      <Route path="/gateway-link" component={GatewayLinkRoute} />
      <Route path="/" component={AppFrame}>
        <Route path="/" component={HomeRoute} />
        <Route path="/open-loops" component={LazyOpenLoops} />
        <Route path="/groups/:groupId" component={LazyGroup} />
        <Route path={["/items/new", "/items/:extension/:type/:id", "/items/:gateway/:extension/:type/:id"]} component={LazyExtensionItem} />
        <Route path="/agents" component={AgentsRoute} preload={preloadAgents} />
        <Route path="/dashboards" component={LazyDashboards} preload={preloadDashboards} />
        <Route path="/artifacts" component={LazyArtifacts} />
        <Route path="/agent-conversations" component={LazyAgentConversations} />
        <Route path="/agent-conversations/:id" component={LazyConversationPage} />
        <Route path={["/dashboards/:id", "/remote-dashboards/:gateway/:id"]} component={LazyDashboard} preload={preloadDashboards} />
        <Route path={["/skills", "/skills/:id"]} component={LazySkills} preload={preloadSkills} />
        <Route path="/teams" component={TeamsRoute} />
        <Route path="/agents/new" component={LazyNewAgent} />
        <Route path="/agents/:agentId/edit" component={LazyEditAgentRedirect} />
        <Route path="/agents/:agentId/schedules/:jobId/runs" component={LazyScheduleRuns} />
        <Route path="/agents/:agentId/webhooks/:name/runs" component={LazyWebhookRuns} />
        <Route path="/agents/:agentId/schedules/:jobId/runs/:runId" component={LazyJobRunPage} />
        <Route path={SETTINGS_REDIRECT_PATHS} component={SettingsRedirect} />
        <Route path={["/rooms/:roomId", "/rooms/:gateway/:roomId"]} component={LazyRoomRoute} preload={preloadRoom} />
        <Route path="/p/:id" component={LazyChatProject} preload={preloadProject} />
        <Route path={["/board", "/board/*rest", "/projects", "/projects/*rest", "/slices/*rest"]} component={LazyRemovedFeature} />
        <Route path="/shared/:token" component={LazySharedChat} />
        <Route path="/chat/:agentId/:view?" component={LazyChatView} />
        {renderExtensionRoutes()}
        <Route path="/archive" component={LazySessionArchive} preload={preloadArchive} />
        <Route path="/settings" component={LazySettingsFrame}>
          <Route path="/" component={LazySettingsIndexRoute} />
          <Route path="/general" component={LazyAccountSettings} preload={preloadSettings("general")} />
          <Route path="/teams" component={LazyAccountTeams} />
          <Route path="/pairings" component={LazyAccountConnections} />
          <Route path="/linked-gateways" component={LinkedGatewaysRoute} preload={preloadSettings("linked-gateways")} />
          <Route path="/remote-access" component={LazyRemoteAccess} />
          <Route path="/linked-devices" component={LazyGatewayLinks} preload={preloadSettings("linked-devices")} />
          <Route path="/features" component={settingsPage(LazyConfigurationRoute, "features", LazyFeaturesPage)} preload={preloadSettings("features")} />
          <Route path="/providers" component={() => <LazyProvidersPage component={LazyProviders} />} />
          <Route path="/local-clis" component={settingsPage(LazyConfigurationRoute, "local-clis", LazyLocalClis)} preload={preloadSettings("local-clis")} />
          <Route path="/extensions/:tab?" component={settingsPage(LazyConfigurationRoute, "extensions", LazyAdminExtensionsPage)} preload={preloadSettings("extensions")} />
          <Route path="/mcp-servers/:tab?" component={settingsPage(LazyConfigurationRoute, "mcp-servers", LazyAdminMcpServersPage)} preload={preloadSettings("mcp-servers")} />
          <Route path="/skills" component={settingsPage(LazyConfigurationRoute, "skills", LazyLocalSkillsPage)} preload={preloadSettings("skills")} />
          <Route path="/agent-conversations" component={settingsPage(LazyConfigurationRoute, "agent-conversations", LazyAgentConversationsSettingsPage)} preload={preloadSettings("agent-conversations")} />
          <Route path="/subagents" component={settingsPage(LazyConfigurationRoute, "subagents", LazySubagentsPage)} preload={preloadSettings("subagents")} />
          <Route path="/quota" component={settingsPage(LazyConfigurationRoute, "quota", LazyAdminQuotaPage)} preload={preloadSettings("quota")} />
          <Route path="/admin/updates" component={settingsPage(LazyAdministrationRoute, "updates", LazyGatewayUpdatesPage)} />
          <Route path="/admin/users" component={settingsPage(LazyAdministrationRoute, "users", LazyAdminUsersPage)} preload={preloadSettings("users")} />
          <Route path="/admin/teams" component={settingsPage(LazyAdministrationRoute, "teams", LazyAdminTeamsPage)} preload={preloadSettings("teams")} />
          <Route path="/admin/agent-management" component={settingsPage(LazyAdministrationRoute, "agent-management", LazyAgentManagementPage)} preload={preloadSettings("agent-management")} />
          <Route path="/admin/features" component={settingsPage(LazyAdministrationRoute, "features", LazyAdminFeaturesPage)} preload={preloadSettings("features")} />
          <Route path="/admin/providers" component={() => <LazyProvidersPage component={LazyProviders} administration />} />
          <Route path="/admin/server-clis" component={settingsPage(LazyAdministrationRoute, "server-clis", LazyServerClisPage)} preload={preloadSettings("server-clis")} />
          <Route path="/admin/extensions/:tab?" component={settingsPage(LazyAdministrationRoute, "extensions", LazyAdminExtensionsPage)} preload={preloadSettings("extensions")} />
          <Route path="/admin/mcp-servers/:tab?" component={settingsPage(LazyAdministrationRoute, "mcp-servers", LazyAdminMcpServersPage)} preload={preloadSettings("mcp-servers")} />
          <Route path="/admin/skills" component={settingsPage(LazyAdministrationRoute, "skills", LazyAdminSkillsPage)} preload={preloadSettings("skills")} />
          <Route path="/admin/agent-conversations" component={settingsPage(LazyAdministrationRoute, "agent-conversations", LazyAdminAgentConversationsSettingsPage)} preload={preloadSettings("agent-conversations")} />
          <Route path="/admin/projects" component={settingsPage(LazyAdministrationRoute, "projects", LazyProjectsSettingsPage)} preload={preloadSettings("projects")} />
          <Route path="/admin/quota" component={settingsPage(LazyAdministrationRoute, "quota", AdminQuotaRoute)} preload={preloadSettings("quota")} />
        </Route>
        {/* Old settings URLs keep working. */}
        <Route path="/admin" component={() => <Navigate href="/settings" />} />
        <Route path="/admin/:page" component={LazyLegacyAdminRoute} />
        <Route path="/account/settings" component={() => <Navigate href="/settings/general" />} />
        <Route path="/account/teams" component={() => <Navigate href="/settings/teams" />} />
        <Route path="/account/connections" component={() => <Navigate href="/settings/pairings" />} />
        <Route path="/account/local-clis" component={LazyLegacyLocalClisRoute} />
        <Route path="/account/gateway-links" component={() => <Navigate href="/settings/linked-devices" />} />
        <Route path="/remote-gateways" component={() => <Navigate href="/settings/linked-gateways" />} />
        <Route path="*rest" component={PageNotFound} />
      </Route>
    </Router>
  );
}
