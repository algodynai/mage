import { Navigate, Router, Route, useIsRouting, useLocation, usePreloadRoute, type RouteSectionProps } from "@solidjs/router";
import {
  ErrorBoundary,
  Show,
  Suspense,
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
import { SettingsFrame } from "./components/SettingsFrame";
import { adminGatewayFromSearch } from "./lib/settings-nav";
import { useSectionGateways } from "./lib/section-gateway";
import { ChatView } from "./components/ChatView";
import { ConnectToolsPrompt } from "./components/ConnectToolsPrompt";
import { SessionSearch } from "./components/SessionSearch";
import { TurnNotifier } from "./components/TurnNotifier";
import { LeftNavShell } from "./components/LeftNavShell";
import { EmptyState } from "./components/ui/EmptyState";
import { PageToolbar } from "./components/PageToolbar";
import { NewAgent } from "./pages/NewAgent";
import { AgentCatalog } from "./pages/AgentCatalog";
import { MainAgentHome } from "./pages/MainAgentHome";
import { EditAgentRedirect } from "./pages/EditAgentRedirect";
import { ScheduleRuns } from "./pages/ScheduleRuns";
import { WebhookRuns } from "./pages/WebhookRuns";
import { JobRunPage } from "./pages/RunPage";
import { SETTINGS_REDIRECT_PATHS, SettingsRedirect } from "./pages/SettingsRedirect";
import { ChatProject } from "./pages/ChatProject";
import { RemovedFeature } from "./pages/RemovedFeature";
import { SharedChat } from "./pages/SharedChat";
import { Dashboards } from "./pages/Dashboards";
import { Artifacts } from "./pages/Artifacts";
import { AgentConversations } from "./pages/AgentConversations";
import { ConversationPage } from "./pages/agent-conversations/ConversationPage";
import { Dashboard } from "./pages/Dashboard";
import { Skills } from "./pages/Skills";
import { AccountConnections } from "./pages/AccountConnections";
import { AccountTeams } from "./pages/AccountTeams";
import { accountTeamsPath } from "./lib/account-teams";
import { AccountSettings } from "./pages/AccountSettings";
import { LocalClis } from "./pages/LocalClis";
import {
  AdministrationRoute, ConfigurationRoute, LegacyAdminRoute, LegacyLocalClisRoute, QuotaPage, ServerClisPage, SettingsIndexRoute,
} from "./pages/SettingsRoutes";
import { GatewayLink } from "./pages/GatewayLink";
import { GatewayLinks } from "./pages/GatewayLinks";
import { RemoteGateways } from "./pages/RemoteGateways";
import { SessionArchive } from "./pages/SessionArchive";
import { ImpersonationBanner } from "./components/ImpersonationBanner";
import {
  capabilitiesReady,
  capabilities,
  capabilitiesFailed,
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
import { documentTitle } from "./lib/document-title";
import {
  preloadAgents, preloadArchive, preloadDashboards, preloadProject, preloadRoom, preloadSettings, preloadSkills,
} from "./lib/page-preloads";
import { stripBase } from "./lib/path";
import { sectionHome } from "./lib/sections";
import { hasStaffRole, isSuperadmin } from "./lib/roles";
import { ToastHost } from "./lib/toast";
import { UpdateCard } from "./components/UpdateCard";
import { ExtensionUpdatesList } from "./components/ExtensionUpdatesList";
import { releaseCatalogChanged } from "./api/release-catalog";
import { isDesktopWindow } from "./lib/desktop-window";
import { SetupGate } from "./desktop-setup/SetupGate";
import { reportPageError } from "./lib/renderer-errors";
import { RoomRoute } from "./pages/Room";
import { useScheduleAlerts } from "./lib/schedule-alerts";

const LazyAuthGuard = lazy(() => import("./auth/AuthGuard"));
const LazyDesktopSetup = lazy(() => import("./desktop-setup/Wizard"));
const LazyLoginPage = lazy(() => import("./pages/Login"));
const LazyAdminUsersPage = lazy(() => import("./pages/admin/Users"));
const LazyAdminTeamsPage = lazy(() => import("./pages/admin/Teams"));
const LazyAdminExtensionsPage = lazy(() => import("./pages/admin/Extensions"));
const LazyAdminMcpServersPage = lazy(() => import("./pages/admin/McpServers"));
const LazyAdminQuotaPage = lazy(() => import("./pages/admin/Quota"));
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
  const chatAgentId = createMemo(() => {
    const match = stripBase(location.pathname).match(/^\/chat\/([^/]+)/);
    return match ? decodeURIComponent(match[1]) : null;
  });
  const [chatAgents] = createResource(
    () =>
      chatAgentId() &&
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
  useScheduleAlerts(() => !isLoginPage(), chatAgentId, chatGateway);

  // The first page can be a chat. Read what it needs while the page is still on its way.
  let opened = false;
  createEffect(() => {
    if (opened || !capabilitiesReady() || (capabilities.multiUser && !capabilities.user)) return;
    opened = true;
    const agentId = untrack(chatAgentId);
    const query = new URLSearchParams(untrack(() => location.search));
    if (!agentId || query.has("session") || query.has("run")) return;
    void getDurableMode().catch(() => undefined);
    prefetchChat(agentId, query.get("thread") || undefined);
  });

  onMount(() => {
    void loadCapabilities().catch(() => undefined);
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

  createEffect(() => {
    document.title = documentTitle({
      pathname: location.pathname,
      brandingName: capabilities.branding?.name,
      agentName: chatAgentName(),
    });
  });

  createEffect(() => {
    if (isLoginPage()) return;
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
      <Show when={capabilitiesReady()} fallback={<AppBootSplash />}>
        <div class="app" classList={{ "zen-mode": zenMode(), "desktop-window": desktopWindow,
          "desktop-wizard": desktopWindow && stripBase(location.pathname) === "/setup" }}>
          <ImpersonationBanner />
          <SetupGate>{props.children}</SetupGate>
          <ConnectToolsPrompt />
          <SessionSearch />
          <TurnNotifier enabled={!isLoginPage()} />
        </div>
        <ToastHost />
        <ExtensionUpdatesList pathname={location.pathname} />
        <UpdateCard />
      </Show>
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

type PageComponent = Component & { preload?: () => unknown };

/** A settings route behind its guard. The router preloads the chunk of a route component only when it sees `preload` on it. */
function settingsPage(Guard: Component<{ page: string; component: Component }>, page: string, component: PageComponent) {
  return Object.assign(() => <Guard page={page} component={component} />, { preload: () => component.preload?.() });
}

const AdminQuotaRoute: PageComponent = Object.assign(() => <QuotaPage local={LazyAdminQuotaPage} />, { preload: () => LazyAdminQuotaPage.preload() });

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

function HomeRoute() {
  const home = capabilities.home;
  if (typeof home === "string") {
    const Home = getExtensionHome(home);
    if (Home) return <Home />;
  }
  const DefaultHome = getDefaultExtensionHome();
  return DefaultHome ? <DefaultHome /> : <MainAgentHome />;
}

function AgentsRoute() {
  return (
    <>
      {/* The page names itself. An empty toolbar keeps the shell from printing its section title in the phone top bar. */}
      <PageToolbar>{null}</PageToolbar>
      <AgentCatalog />
    </>
  );
}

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
      <Route path="/setup" component={() => <Suspense><LazyDesktopSetup /></Suspense>} />
      <Route path="/login" component={LoginRoute} />
      <Route path="/gateway-link" component={() => <GuardedRoute><GatewayLink /></GuardedRoute>} />
      <Route path="/" component={AppFrame}>
        <Route path="/" component={HomeRoute} />
        <Route path="/agents" component={AgentsRoute} preload={preloadAgents} />
        <Route path="/dashboards" component={Dashboards} preload={preloadDashboards} />
        <Route path="/artifacts" component={Artifacts} />
        <Route path="/agent-conversations" component={AgentConversations} />
        <Route path="/agent-conversations/:id" component={ConversationPage} />
        <Route path={["/dashboards/:id", "/remote-dashboards/:gateway/:id"]} component={Dashboard} preload={preloadDashboards} />
        <Route path={["/skills", "/skills/:id"]} component={Skills} preload={preloadSkills} />
        <Route path="/teams" component={TeamsRoute} />
        <Route path="/agents/new" component={NewAgent} />
        <Route path="/agents/:agentId/edit" component={EditAgentRedirect} />
        <Route path="/agents/:agentId/schedules/:jobId/runs" component={ScheduleRuns} />
        <Route path="/agents/:agentId/webhooks/:name/runs" component={WebhookRuns} />
        <Route path="/agents/:agentId/schedules/:jobId/runs/:runId" component={JobRunPage} />
        <Route path={SETTINGS_REDIRECT_PATHS} component={SettingsRedirect} />
        <Route path={["/rooms/:roomId", "/rooms/:gateway/:roomId"]} component={RoomRoute} preload={preloadRoom} />
        <Route path="/p/:id" component={ChatProject} preload={preloadProject} />
        <Route path={["/board", "/board/*rest", "/projects", "/projects/*rest", "/slices/*rest"]} component={RemovedFeature} />
        <Route path="/shared/:token" component={SharedChat} />
        <Route path="/chat/:agentId/:view?" component={ChatView} />
        {renderExtensionRoutes()}
        <Route path="/archive" component={SessionArchive} preload={preloadArchive} />
        <Route path="/settings" component={SettingsFrame}>
          <Route path="/" component={SettingsIndexRoute} />
          <Route path="/general" component={AccountSettings} preload={preloadSettings("general")} />
          <Route path="/teams" component={AccountTeams} />
          <Route path="/pairings" component={AccountConnections} />
          <Route path="/linked-gateways" component={RemoteGateways} preload={preloadSettings("linked-gateways")} />
          <Route path="/linked-devices" component={GatewayLinks} preload={preloadSettings("linked-devices")} />
          <Route path="/features" component={settingsPage(ConfigurationRoute, "features", LazyFeaturesPage)} preload={preloadSettings("features")} />
          <Route path="/local-clis" component={settingsPage(ConfigurationRoute, "local-clis", LocalClis)} preload={preloadSettings("local-clis")} />
          <Route path="/extensions/:tab?" component={settingsPage(ConfigurationRoute, "extensions", LazyAdminExtensionsPage)} preload={preloadSettings("extensions")} />
          <Route path="/mcp-servers/:tab?" component={settingsPage(ConfigurationRoute, "mcp-servers", LazyAdminMcpServersPage)} preload={preloadSettings("mcp-servers")} />
          <Route path="/skills" component={settingsPage(ConfigurationRoute, "skills", LazyLocalSkillsPage)} preload={preloadSettings("skills")} />
          <Route path="/agent-conversations" component={settingsPage(ConfigurationRoute, "agent-conversations", LazyAgentConversationsSettingsPage)} preload={preloadSettings("agent-conversations")} />
          <Route path="/subagents" component={settingsPage(ConfigurationRoute, "subagents", LazySubagentsPage)} preload={preloadSettings("subagents")} />
          <Route path="/quota" component={settingsPage(ConfigurationRoute, "quota", LazyAdminQuotaPage)} preload={preloadSettings("quota")} />
          <Route path="/admin/users" component={settingsPage(AdministrationRoute, "users", LazyAdminUsersPage)} preload={preloadSettings("users")} />
          <Route path="/admin/teams" component={settingsPage(AdministrationRoute, "teams", LazyAdminTeamsPage)} preload={preloadSettings("teams")} />
          <Route path="/admin/agent-management" component={settingsPage(AdministrationRoute, "agent-management", LazyAgentManagementPage)} preload={preloadSettings("agent-management")} />
          <Route path="/admin/features" component={settingsPage(AdministrationRoute, "features", LazyAdminFeaturesPage)} preload={preloadSettings("features")} />
          <Route path="/admin/server-clis" component={settingsPage(AdministrationRoute, "server-clis", ServerClisPage)} preload={preloadSettings("server-clis")} />
          <Route path="/admin/extensions/:tab?" component={settingsPage(AdministrationRoute, "extensions", LazyAdminExtensionsPage)} preload={preloadSettings("extensions")} />
          <Route path="/admin/mcp-servers/:tab?" component={settingsPage(AdministrationRoute, "mcp-servers", LazyAdminMcpServersPage)} preload={preloadSettings("mcp-servers")} />
          <Route path="/admin/skills" component={settingsPage(AdministrationRoute, "skills", LazyAdminSkillsPage)} preload={preloadSettings("skills")} />
          <Route path="/admin/agent-conversations" component={settingsPage(AdministrationRoute, "agent-conversations", LazyAdminAgentConversationsSettingsPage)} preload={preloadSettings("agent-conversations")} />
          <Route path="/admin/quota" component={settingsPage(AdministrationRoute, "quota", AdminQuotaRoute)} preload={preloadSettings("quota")} />
        </Route>
        {/* Old settings URLs keep working. */}
        <Route path="/admin" component={() => <Navigate href="/settings" />} />
        <Route path="/admin/:page" component={LegacyAdminRoute} />
        <Route path="/account/settings" component={() => <Navigate href="/settings/general" />} />
        <Route path="/account/teams" component={() => <Navigate href="/settings/teams" />} />
        <Route path="/account/connections" component={() => <Navigate href="/settings/pairings" />} />
        <Route path="/account/local-clis" component={LegacyLocalClisRoute} />
        <Route path="/account/gateway-links" component={() => <Navigate href="/settings/linked-devices" />} />
        <Route path="/remote-gateways" component={() => <Navigate href="/settings/linked-gateways" />} />
        <Route path="*rest" component={PageNotFound} />
      </Route>
    </Router>
  );
}
