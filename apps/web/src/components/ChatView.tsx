import { createAgentJobs } from "./chat/agent-jobs";
import { JobsPanel } from "./chat/JobsPanel";
import { createAgentExtensions } from "./chat/agent-extensions";
import { ExtensionsPanel } from "./chat/ExtensionsPanel";
import { createExtensionsView, type ExtensionsTab, type SettingsKind } from "./chat/extensions-view";
import { useRequester, agentConversationsOff, isSingleUser } from "../lib/requester";
import { adminHref } from "../lib/settings-nav";
import { registerDraftSource, restoredDraftRevision, takeRestoredDraftsWithPrefix } from "../lib/desktop-update";
import { Icon, iconName } from "./ui/Icon";
import { ItemTitle } from "./ItemTitle";
import { FrameView } from "./chat/FrameView";
import { documentTitle, setChatItemTitle } from "../lib/document-title";
import { extensionAnswers, extensionItemHref, extensionLists, extensionMissedRead, extensionReadFailed, findThreadItem, itemExtension, watchExtensionItems } from "../lib/extension-items";
import { createPanelHost, PanelButtons, PanelSurface, type PanelDefinition } from "./ui/PanelHost";
import { createFileDrop } from "./chat/file-drop";
import { ComposerAttachmentNotices } from "./chat/PendingAttachments";
import { ComposerSend, ComposerSurface } from "./chat/ComposerSurface";
import { createDirectMentions } from "./chat/direct-mentions";
import { DURABLE_MAIN_SESSION_ID, isDurableChatId, targetsDurableMain } from "@mage/shared/browser";
import { AgentSettingsPanel } from "./agent-management/AgentSettingsPanel";
import { stripBase } from "../lib/path";
import { createFirstChat } from "../desktop-setup/first-chat";
import { setupRepairHref } from "../desktop-setup/repair";
import { useOptionalSetup } from "../desktop-setup/SetupGate";
import { MissingItems, MissingItemsView, useMissingSetup } from "../desktop-setup/MissingItems";
import type { AgentRun, FeedWindow, FileAttachment, McpAppViewReference, SubagentRun, Answered, ChatAnswer } from "@mage/shared/types";
import { decodeRouteParam } from "../lib/path";
import { createChatSession } from "./chat/createChatSession";
import { RemoteAgentMark } from "./RemoteAgentMark";
import { useIsPhone } from "../lib/viewport";
import { Tooltip } from "./ui/Tooltip";
import { ContextUsageRing } from "./chat/ContextUsageRing";
import { durableModePending, durableModeSettled, durableModeVersion, getDurableMode, pendingDurableModeSave, useDurableMode } from "../api/durable-mode";
import { saveAgentFocus } from "../api/agent-focus";
import { dropMemoryTopic, fetchMemory, sendAnswer, sendThreadMessage } from "../api/durable";
import { AgentGatewayUnavailableError, fetchAgentDashboards, type AgentDashboard } from "../api/agents";
import type { AgentArtifact } from "../api/artifacts";
import { ArtifactsHome, type ArtifactsView } from "./chat/ArtifactsHome";
import { createAgentDashboards } from "./chat/agent-dashboards";
import { DashboardDialogs } from "./chat/DashboardDialogs";
import { artifactChatHref } from "./chat/artifactChatHref";
import { createArtifactList } from "./chat/artifactList";
import { MemoryPanel, memoryFraction } from "./chat/MemoryPanel";
import { MemoryPanelViews, type MemoryView } from "./chat/MemoryPanelViews";
import { ContextTab } from "./chat/ContextTab";
import { CloseThreadButton } from "./chat/CloseThreadButton";
import { DurableThreadTabs, HeaderThreadsMenu, createDurableThreads } from "./chat/DurableThreadTabs";
import { createDraftRequest } from "./sidebar/new-thread";
import { ThreadCrumb } from "./chat/ThreadCrumb";
import { threadsInSidebar } from "../lib/thread-items";
import { watchThreadFeed } from "./chat/thread-feed";
import "./chat/styles/durable-header.css";
import { fetchFeedDetail, fetchFeedWindow, subscribeToFeed, type FeedSelector } from "../api/feed";
import { dropCached, dropCachedKey, loadCached, peekCached, putCached } from "../api/cache";
import { isRefusal, settled } from "../lib/cached-read";
import { agentKey, chatFeedKey, PREFETCH_AGE } from "../lib/chat-prefetch";
import { createFeedWindow, FEED_PAGE_SIZE } from "./chat/feed-window";
import { FeedTranscript, createFeedDetails, feedAppViewCalls } from "./chat/FeedTranscript";
import { isExtensionFrameView } from "./chat/chat-history";
import { captureFeedScroll, centerFeedElement, centerFeedMessage, clearFeedCentering, findFeedMessage } from "./chat/feed-scroll";
import { LegacyChatViewer } from "./chat/LegacyChatViewer";
import { FeedRunPage } from "../pages/RunPage";
import { ChatTranscript } from "./chat/ChatTranscript";
import { DeviceApprovalCards } from "./chat/DeviceApprovalCards";
import { DeviceAccessPanel, LocalDeviceAccessPanel, DEVICE_ACCESS_LABEL, deviceLinkMessage, deviceLinkStatus } from "./chat/DeviceAccessPanel";
import { createDeviceAccess } from "./chat/deviceAccess";
import { createAskAccess } from "./chat/askAccess";
import { createAppViews, chatAppViewCalls, appViewKey } from "./chat/appViews";
import { load as loadPanelTabs } from "./chat/appViewStorage";
import { ChatSidePanel, canOpenProjectPanel, canSplitPanel } from "./chat/ChatSidePanel";
import { ChatPanelTabs } from "./chat/ChatPanelTabs";
import { createChatSubagents } from "./chat/chat-subagents";
import { createChatAgentRuns } from "./chat/chat-agent-runs";
import { createAgentConversations } from "./chat/agent-conversations";
import { AgentConversationsPanel, agentConversationsHint } from "./chat/AgentConversationsPanel";
import { AgentConversationRun } from "./chat/AgentConversationRun";
import { SubagentRunningStrip } from "./chat/SubagentRunningStrip";
import { AgentsWorkingLine, AskReviewLine } from "./chat/AgentHandoff";
import { needsOkWords } from "./chat/AskApprovalCard";
import { escapeHidden } from "./chat/escape-hidden";
import { ChatSubagentLog } from "./chat/ChatSubagentLog";
import { fetchAgentModels } from "../api/agent-management";
import { createDashboardAnnotations, DashboardAnnotationsContext, noteTarget } from "./chat/dashboardAnnotations";
import chatViewStyles from "./chat/ChatView.css?inline";
import {
  createSignal,
  createEffect,
  createResource,
  createMemo,
  startTransition,
  lazy,
  Suspense,
  For,
  onCleanup,
  onMount,
  Show,
  on,
  untrack,
  type Accessor,
  type Resource,
} from "solid-js";

import { PageToolbar } from "./PageToolbar";
import { useParams, useBeforeLeave, useNavigate, useSearchParams, useLocation, useIsRouting, A } from "@solidjs/router";
import { ArchivedSessionBanner } from "./ArchivedSessionBanner";
import { ScheduleAlertsBanner } from "./ScheduleAlertsBanner";
import { refreshToolLabels } from "../lib/tool-labels";
import {
  uploadFiles,
  getSessionKey,
  startNewChat,
  fetchAgent,
  fetchAgentSuggestions,
  fetchAgentSessions,
} from "../api";
import { fetchChatProject } from "../api/chat-projects";
import { detailLevel as viewMode } from "../lib/detail-level";
import type {
  Agent,
} from "../api/types";
import {
  capabilities,
  configuredPlatformName,
} from "../lib/capabilities";
import {
  attachmentToFileBlock,
  classifyFile,
  FILE_INPUT_ACCEPT,
} from "../lib/attachments";
import { createChatAttachmentRuntime, type PendingFile } from "../lib/chat-runtime";
import { impersonationStatus } from "./ImpersonationBanner";
import { rawAgentId } from "../api/gateway";
import { Portal } from "solid-js/web";
import { leadModelText } from "./projects/lead-model-text";
import { LeadModelDialog } from "./projects/LeadModelDialog";
import { SuggestionCards } from "./SuggestionCards";
import { reducedMotion } from "./viewer/stage";
import { showToast } from "../lib/toast";
import { ChatSettingsMenu } from "./ChatSettingsMenu";
import { Button } from "./ui/Button";
import { EmptyState } from "./ui/EmptyState";
import { WarningBox } from "./ui/Notice";
import { agentActivity, agentExitPhase, mainWorking, markAgentRead } from "../lib/agent-activity";
import { registerNova } from "../lib/nova";
import { AgentAvatarFill } from "./AgentAvatarFill";
import { createWebhookAttention } from "../extensions/webhooks/attention";

const WebhooksBody = lazy(async () => ({
  default: (await import("../pages/WebhooksConfig")).WebhooksBody,
}));

// Greeting one-liners for the empty-chat hero; one is picked at random
// per new chat session.
const HERO_ONE_LINERS = [
  "What are we building today?",
  "Where do you want to start?",
  "What's on your mind?",
  "Ready when you are.",
  "What can I help you ship?",
  "Got something to untangle?",
  "Let's make something good.",
  "What's the mission?",
  "First thought, best thought.",
  "What are you curious about?",
  "Drop the big question.",
  "What needs doing?",
  "Say the word.",
  "New session, fresh ideas.",
  "What's brewing?",
  "Pick a thread to pull.",
  "What should we tackle first?",
  "Blank slate, endless options.",
  "What's the puzzle today?",
  "Ask me anything.",
  "Let's get to work.",
  "What's on the docket?",
  "Bring me your hardest problem.",
  "What are we exploring?",
  "Start anywhere. I'll keep up.",
  "What's the goal today?",
  "Give me the gist.",
  "What's next on the list?",
  "Fire away.",
  "What's the plan, boss?",
];

const pickHeroOneLiner = () =>
  HERO_ONE_LINERS[Math.floor(Math.random() * HERO_ONE_LINERS.length)];



export function ChatView() {
  const routeParams = useParams<{ agentId: string }>();
  const params = {
    get agentId() { return decodeRouteParam(routeParams.agentId); },
  };
  const location = useLocation<{ linkedMain?: { id: string; name: string; deadline: number; gateway?: string } }>();
  const linkedMain = () => {
    const target = location.state?.linkedMain;
    return target?.id === params.agentId ? target : undefined;
  };
  const [agent, { mutate: setAgent, refetch: refetchAgent }] = createResource<Agent, string, Error | true>(() => params.agentId, (id, { refetching }) => {
    if (refetching instanceof Error) throw refetching;
    // A plain value does not hold the route transition, so a known agent opens in the same frame.
    const known = refetching || pendingDurableModeSave() ? undefined : peekCached<Agent>(agentKey(id));
    if (!known) return readAgent(id, refetching);
    void revalidateAgent(id, known);
    return known;
  });
  function readAgent(id: string, refetching = false): Promise<Agent> {
    const target = linkedMain();
    if (!target) return fetchAgent(id);
    // Spend the rest of the sidebar click's budget on the first detail request.
    const remaining = target.deadline - Date.now();
    const signal = AbortSignal.timeout(!refetching && remaining > 0 ? Math.min(remaining, 2_000) : 2_000);
    return fetchAgent(id, signal).catch((error) => {
      if (signal.aborted) throw new AgentGatewayUnavailableError("Failed to fetch agent");
      throw error;
    });
  }
  async function revalidateAgent(id: string, known: Agent) {
    const fresh = await readAgent(id).catch((error) => error instanceof Error ? error : new Error("Failed to fetch agent"));
    if (closed || params.agentId !== id || agent.latest !== known) return;
    if (fresh instanceof Error) {
      // The gateway can be down for a moment. The open chat and its draft stay.
      if (isRefusal(fresh) || fresh instanceof AgentGatewayUnavailableError) void refetchAgent(fresh);
      return;
    }
    if (JSON.stringify(fresh) !== JSON.stringify(known)) setAgent(fresh);
  }
  let closed = false;
  onCleanup(() => { closed = true; });
  createEffect(on(durableModeVersion, () => { void refetchAgent(); }, { defer: true }));
  const [searchParams] = useSearchParams();
  const unavailable = createMemo(() => {
    const target = linkedMain();
    if (target && agent.state === "errored" && agent.error instanceof AgentGatewayUnavailableError) return target;
  });
  const explicitSessionId = () =>
    typeof searchParams.session === "string" && searchParams.session.trim()
      ? searchParams.session
      : undefined;
  const olderId = () => {
    const id = searchParams.session;
    return typeof id === "string" && id !== DURABLE_MAIN_SESSION_ID ? id : undefined;
  };
  const legacy = createMemo(() => {
    const sessionId = olderId();
    if (sessionId === undefined || agent.error) return;
    const current = agent.latest;
    if (current?.id === params.agentId && current.durable && !current.gateway) {
      return { agent: current, sessionId };
    }
  });
  // After a rollback the old shell lists the Durable chats read-only. They open in the viewer, never in the live chat.
  const durableChat = createMemo(() => {
    const sessionId = searchParams.session;
    if (!isDurableChatId(sessionId) || agent.error) return;
    const current = agent.latest;
    if (current?.id === params.agentId && !current.durable && !current.gateway) {
      return { agent: current, sessionId };
    }
  });
  // Capabilities lists local IDs, including ones that look like linked agents.
  // Only linked chats can start their live controller before agent details arrive.
  const linked = () => params.agentId.includes("@") && !capabilities.agents.includes(params.agentId);
  const ready = () => (olderId() === undefined && !isDurableChatId(searchParams.session)) || linked() ||
    (!agent.error && (!agent.loading || agent.latest?.id === params.agentId));
  // Composers belong to the chat route, so a run visit keeps drafts and attachments.
  const composers = createComposers();
  onCleanup(composers.dispose);
  const run = createMemo(() => typeof searchParams.run === "string" ? { agentId: params.agentId, key: searchParams.run } : undefined);
  // Chat views without a composer keep the setup links at the page bottom.
  const pageRepair = () => <MissingItems placement="page" />;
  return (
    <Show when={run()} keyed fallback={
      <Show when={ready()} fallback={agent.error ? (
        <>
          <EmptyState variant="page" icon="message-square-off" title="This chat isn’t available"
            actions={[
              { label: "Try again", icon: "rotate-cw", onClick: () => void refetchAgent() },
              { label: "Go to Agents", href: "/agents" },
            ]}>
            The agent may have been deleted, or its gateway is offline.
          </EmptyState>
          {pageRepair()}
        </>
      ) : <><p class="page-loading" role="status">Loading chat…</p>{pageRepair()}</>}>
        <Show when={legacy()} keyed fallback={
          <Show when={durableChat()} keyed fallback={
            <Show when={unavailable()} fallback={
              <Show when={!linkedMain() || agent()?.id === params.agentId}>
                <LiveChatView params={params} agent={agent} setAgent={setAgent} explicitSessionId={explicitSessionId} linked={linked} composers={composers} />
              </Show>
            }>
              {(target) => {
                const gateway = () => target().gateway;
                const title = () => gateway() ? `${gateway()} is offline` : "The gateway is offline";
                const text = () => gateway()
                  ? `${target().name} runs on ${gateway()}. Its chats load when ${gateway()} is back online.`
                  : `${target().name} runs on another computer. Its chats load when that gateway is back online.`;
                return <>
                  <PageToolbar>
                    <div class="shell-toolbar-agent">
                      <span class="shell-toolbar-avatar"><AgentAvatarFill agentId={target().id} /></span>
                      <span class="shell-toolbar-agent-name">{target().name}</span>
                    </div>
                  </PageToolbar>
                  <EmptyState variant="page" icon="cloud-off" title={title()}
                    actions={[{ label: "Try again", icon: "rotate-cw", onClick: () => void refetchAgent() }]}>
                    {text()}
                  </EmptyState>
                  {pageRepair()}
                </>;
              }}
            </Show>
          }>
            {(chat) => <><LegacyChatViewer agent={chat.agent} sessionId={chat.sessionId} durable />{pageRepair()}</>}
          </Show>
        }>
          {(chat) => <><LegacyChatViewer agent={chat.agent} sessionId={chat.sessionId} />{pageRepair()}</>}
        </Show>
      </Show>
    }>
      {(current) => <><FeedRunPage agentId={current.agentId} run={current.key} />{pageRepair()}</>}
    </Show>
  );
}

function newComposer() {
  const [text, setText] = createSignal("");
  return { text, setText, files: createChatAttachmentRuntime() };
}
type Composer = ReturnType<typeof newComposer>;

/** Durable composers by scope. Each one is a desktop update draft source for as long as it is here. */
function createComposers() {
  const entries = new Map<string, { composer: Composer; unregister: () => void }>();
  // A thread can be created after the chat closed. Its composer must not become a draft source then.
  let disposed = false;
  return {
    get: (scope: string) => entries.get(scope)?.composer,
    set(scope: string, composer: Composer) {
      if (disposed) return;
      entries.set(scope, { composer, unregister: registerDraftSource(`chat:${scope}`, composer.text) });
    },
    delete(scope: string) {
      entries.get(scope)?.unregister();
      entries.delete(scope);
    },
    dispose() {
      disposed = true;
      entries.forEach(({ composer, unregister }) => {
        composer.files.clearFiles();
        unregister();
      });
    },
  };
}

function LiveChatView({ params, agent, setAgent, explicitSessionId, linked, composers }: {
  params: { agentId: string };
  agent: Resource<Agent>;
  setAgent: (agent: Agent) => void;
  explicitSessionId: Accessor<string | undefined>;
  linked: Accessor<boolean>;
  composers: ReturnType<typeof createComposers>;
}) {
  const codeCopyTimers = new Map<HTMLButtonElement, ReturnType<typeof setTimeout>>();
  onCleanup(() => codeCopyTimers.forEach((timer) => clearTimeout(timer)));
  const handleCodeCopy = (event: MouseEvent) => {
    if (!(event.target instanceof Element)) return;
    const button = event.target.closest<HTMLButtonElement>("button[data-copy-code]");
    if (!button) return;
    const text: string = JSON.parse(button.dataset.copyCode!);
    const status = button.querySelector("span")!;
    const showFeedback = (success: boolean) => {
      status.textContent = success ? "Copied" : "Copy failed";
      clearTimeout(codeCopyTimers.get(button));
      const timer = setTimeout(() => {
        status.textContent = "⧉";
        codeCopyTimers.delete(button);
      }, 2000);
      codeCopyTimers.set(button, timer);
    };
    try {
      void navigator.clipboard.writeText(text).then(() => showFeedback(true), () => showFeedback(false));
    } catch {
      showFeedback(false);
    }
  };
  void refreshToolLabels();
  const navigate = useNavigate();
  const location = useLocation<{ mainAgentHome?: boolean; draftMessage?: string; feedSearch?: number; openPanel?: "settings" }>();
  const modeEnabled = useDurableMode();
  const isPhone = useIsPhone();
  const [settingsDirty, setSettingsDirty] = createSignal(false);
  const [settingsSaving, setSettingsSaving] = createSignal(false);
  let moreButton: HTMLButtonElement | undefined;
  const refreshAgentSettingsIdentity = () => {
    const id = params.agentId;
    void fetchAgent(id).then((updated) => {
      if (params.agentId === id) setAgent(updated);
    }, () => undefined);
    window.dispatchEvent(new Event("chat-projects-changed"));
  };
  // The gateway of a captured dashboard comes from the resolved agent, never from an ID suffix or a tool result.
  const chatGateway = () => (agent.loading || agent.error ? undefined : agent()?.gateway);
  /** The logins of this gateway run the agent. Those of a linked agent are on its gateway. */
  const ownAgent = () => !agent.loading && !agent.error && !!agent() && !agent()!.gateway;
  const [durableSendNotice, setDurableSendNotice] = createSignal<{ scope: string; message: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const routing = useIsRouting();
  const sessionKey = () => getSessionKey(params.agentId);
  const durableMain = createMemo(() => agent()?.id === params.agentId && modeEnabled() &&
    targetsDurableMain(agent()?.durable === true, explicitSessionId()));
  const shell = durableMain;
  const threadId = createMemo(() => shell() && typeof searchParams.thread === "string" ? searchParams.thread || undefined : undefined);
  const [focusVisible, setFocusVisible] = createSignal(document.visibilityState === "visible");
  const updateFocusVisibility = () => setFocusVisible(document.visibilityState === "visible");
  document.addEventListener("visibilitychange", updateFocusVisibility);
  onCleanup(() => document.removeEventListener("visibilitychange", updateFocusVisibility));
  createEffect(() => {
    if (!durableMain() || threads.draftActive() || !focusVisible() || impersonationStatus()?.active) return;
    const current = feed();
    if (current?.status() !== "ready" || current.live()) return;
    const item = findThreadItem(params.agentId, threadId());
    // A thread item without a finished reply has no mark to save.
    if (item && !item.reply) return;
    markAgentRead(params.agentId, current.items(), threadId(), item?.reply);
  });
  // The sidebar is not on screen on a phone or in zen mode, so an open thread reads the items too.
  // The `?thread=` of the address, because a direct link needs the items before the agent says that it has threads.
  const threadOpen = createMemo(() => !!searchParams.thread);
  createEffect(() => { if (threadOpen()) watchExtensionItems(() => true); });
  const selectedSessionId = () => {
    const thread = threadId();
    return thread ? "thread:" + thread : explicitSessionId();
  };
  const switchThread = (id?: string, options?: { replace: boolean }) => {
    if (id === threadId()) return;
    const query = new URLSearchParams(location.search);
    if (id) query.set("thread", id);
    else query.delete("thread");
    navigate(location.pathname + (query.size ? `?${query}` : ""), { scroll: false, ...options });
  };
  const dashboardFromUrl = () => typeof searchParams.dashboard === "string" ? searchParams.dashboard : undefined;
  if (dashboardFromUrl() && searchParams.new === "1" && !explicitSessionId()) startNewChat(params.agentId);
  const [memoryRead, { refetch: refreshMemory, mutate: mutateMemory }] = createResource(() => shell() ? params.agentId : undefined, async (id) => {
    try { return { id, data: await fetchMemory(id), fetchedAt: Date.now(), error: false }; }
    catch { return { id, data: undefined, fetchedAt: undefined, error: true }; }
  });
  // Only answered reads: the composer shows the memory ring, and a pending read would hold back the whole chat.
  const memory = () => settled(memoryRead)?.id === params.agentId ? settled(memoryRead) : undefined;
  const memoryUse = () => memoryFraction(memory()?.data?.gauge);
  const memoryRing = () => <span class="memory-ring" aria-hidden="true"
    classList={{ "memory-full": memoryUse() >= 0.7 }}
    style={{ "--memory-fill": `${memoryUse() * 100}%` }} />;
  const [artifactQuery, setArtifactQuery] = createSignal("");
  const [artifactsHomeSelected, setArtifactsHomeSelected] = createSignal(true);
  const [artifactsView, setArtifactsView] = createSignal<ArtifactsView>("files");
  const extensionsView = createExtensionsView();
  let requestedExtensionsTab: ExtensionsTab | undefined;
  const artifactList = createArtifactList(() => ({ agentId: params.agentId, gateway: agent()?.gateway }), artifactQuery);
  createEffect(on(() => params.agentId, () => setArtifactQuery(""), { defer: true }));

  const threads = createDurableThreads(() => shell() ? params.agentId : undefined, threadId, switchThread, (removedId) => {
    mutateMemory((current) => {
      if (current?.id !== params.agentId || !current.data) return current;
      const topics = current.data.topics.map((topic) => topic.threadId === removedId ? { ...topic, threadId: undefined } : topic);
      return { ...current, data: { ...current.data, topics } };
    });
    if (panels.isOpen("memory")) void refreshMemory();
  });
  /** The `?thread=` of the address, also before the agent says that this chat has threads. */
  const linkThread = () => typeof searchParams.thread === "string" && searchParams.thread || undefined;
  /** The agent says whether this chat has threads, and it has none. The `?thread=` then opens nothing. */
  const ignoresThread = () => {
    const known = !agent.error && agent.latest?.id === params.agentId ? agent.latest : undefined;
    return !!known && (!known.durable || durableModeSettled()) && !shell();
  };
  /** The extension item that this thread is the chat of. Such a page is the page of the item, not of the agent. */
  const itemPage = createMemo((previous: { extension: ReturnType<typeof itemExtension>; item: NonNullable<ReturnType<typeof findThreadItem>>; address: string } | undefined) => {
    const thread = linkThread();
    if (!thread || ignoresThread()) return;
    const address = JSON.stringify([params.agentId, thread]);
    const item = findThreadItem(params.agentId, thread);
    if (item) return { extension: itemExtension(item), item, address };
    if (previous?.address === address && extensionMissedRead({ gateway: previous.extension.gateway, id: previous.extension.id })) return previous;
  });
  /**
   * A direct link does not say yet if its thread is the chat of an item. Until the thread list has the thread, or
   * the items answer or fail, the page shows nothing of the agent.
   */
  const unresolved = createMemo(() => {
    const thread = linkThread();
    if (!thread || itemPage() || agent.error) return false;
    const known = agent.latest?.id === params.agentId ? agent.latest : undefined;
    if (!known || (known.durable && !durableModeSettled())) return true;
    return shell() && !threads.items().some(({ id }) => id === thread) &&
      extensionAnswers() === undefined && !extensionReadFailed();
  });
  // Register agent panels here in toolbar and phone tab order.
  const artifactsPanel: PanelDefinition = {
    id: "artifacts",
    label: "Artifacts",
    title: () => `${agentName()}'s artifacts`,
    icon: () => <Icon name="shapes" aria-hidden="true" />,
    homeTab: true,
    onOpen: () => {
      setArtifactsHomeSelected(true);
      void artifactList.refresh();
      if (artifactsView() === "dashboards") void dashboards.refresh();
    },
    content: () => <ArtifactsHome agentName={agentName()} view={artifactsView()} setView={setArtifactsView}
      files={{ query: artifactQuery(), setQuery: setArtifactQuery, list: artifactList, onOpen: openCapturedArtifact, onShowInChat: showArtifactInChat }}
      dashboards={dashboards} onOpenDashboard={openDashboard} />,
  };
  const [memoryView, setMemoryView] = createSignal<MemoryView>("memory");
  /** Changes after each finished reply of the open chat, so that the Context tab reads again. */
  const [finishedReplies, setFinishedReplies] = createSignal(0);
  /** The title of the thread or draft that is open. Main has none. */
  const threadTitle = () => threads.draftActive() ? "New thread"
    : threadId() ? threads.items().find((thread) => thread.id === threadId())?.title ?? "Thread" : undefined;
  const memoryPanel: PanelDefinition = {
    id: "memory",
    label: "Memory",
    title: () => `What ${agent()?.name ?? "the agent"} remembers`,
    icon: memoryRing,
    detail: () => memoryUse() >= 0.7 ? "Getting full" : undefined,
    onOpen: () => void refreshMemory(),
    content: () => <MemoryPanelViews access={!!memory()?.data?.contextDetails} view={memoryView()} onViewChange={setMemoryView}
      memory={() => <MemoryPanel agentName={agent()?.name ?? "the agent"}
        mainChat={!!memory()?.data?.contextDetails && !!threadTitle()}
        data={memory()?.data} fetchedAt={memory()?.fetchedAt} loading={memoryRead.loading} error={memory()?.error}
        loopsOf={agent() && { id: params.agentId, gateway: agent()!.gateway }}
        retry={() => void refreshMemory()} jump={jumpToMemoryRef} openThread={(id) => void threads.open(id)} dropTopic={dropTopic} />}
      context={() => <ContextTab agentId={params.agentId} agentName={agentName()} thread={threadId()}
        title={threadTitle() ?? "Main chat"} draft={threads.draftActive()} revision={finishedReplies()}
        onForbidden={() => void refreshMemory()} />} />,
  };
  const conversations = createMemo(on(() => shell() ? params.agentId : undefined,
    (agentId) => agentId ? createAgentConversations(agentId) : undefined));
  const conversationsPanel: PanelDefinition = {
    id: "agent-conversations",
    label: "Agent Conversations",
    title: () => <>Agent Conversations <Show when={conversations()?.workingCount()}>
      {(count) => <span class="agent-conversations-count">{count()} working</span>}</Show></>,
    icon: () => <Icon name="bot-message-square" aria-hidden="true" />,
    detail: () => { const state = conversations(); return state && agentConversationsHint(state); },
    onOpen: () => { conversations()?.show(); void conversations()?.refresh(); void conversations()?.readAskable(); },
    content: () => <Show when={conversations()} keyed>{(state) =>
      <AgentConversationsPanel state={state} agentName={agent()?.name ?? "the agent"} hopSettingsHref={hopSettingsHref()}
        runsHref={agent.loading ? undefined : `/agent-conversations?view=runs&agent=${encodeURIComponent(params.agentId)}`} />}</Show>,
  };
  const extensionsAgent = createMemo(() => {
    if (agent.state !== "ready" && agent.state !== "refreshing") return;
    if (agent.latest?.id === params.agentId) return agent.latest;
  });
  const extensionsGateway = createMemo(() => extensionsAgent()?.gateway);
  const extensionsRequester = useRequester(extensionsGateway);
  /** The page with the hop limit of the gateway that serves the agent, for a user who can change it there. */
  const hopSettingsHref = () => {
    const requester = extensionsRequester();
    // The page of the hop limit goes away while Agent Conversations is off.
    if (!extensionsAgent() || !requester.ready || requester.unknown || conversationsOff()) return;
    if (!requester.multiUser) return requester.gateway === undefined ? "/settings/agent-conversations" : undefined;
    return requester.isSuperadmin ? adminHref("agent-conversations", requester.gateway) : undefined;
  };
  /** Where a failed login of this chat leads: to the gateway of the agent, when the viewer has the page there. */
  const providersLink = () => {
    if (composerBlocked()) return false;
    if (ownAgent()) return true;
    const requester = extensionsRequester();
    return requester.modelAccess && requester.gateway !== undefined && requester.gateway === chatGateway() ? requester.gateway : false;
  };
  // Before the agent is loaded, the requester answers for this computer, which can be the wrong gateway.
  const conversationsOff = createMemo(() => !!extensionsAgent() && agentConversationsOff(extensionsRequester()));
  /** Whether the chat shows the panel, its run cards and the button of the working line. */
  const showsConversations = () => {
    const state = conversations();
    return !!state && !state.absent() && (!conversationsOff() || state.live());
  };
  const extensions = createAgentExtensions(createMemo(() => extensionsAgent()?.id), extensionsGateway, extensionsRequester);
  const dashboards = createAgentDashboards({
    agent: () => { const found = extensionsAgent(); return found && { id: found.id, gateway: found.gateway }; },
    requester: extensionsRequester,
    shown: () => shell() && panels.isOpen("artifacts") && artifactsView() === "dashboards",
  });
  const extensionsPanel: PanelDefinition = {
    id: "extensions",
    label: "Extensions",
    title: () => "Extensions",
    dirty: extensionsView.dirty,
    back: extensionsView.back,
    icon: () => <Icon name="puzzle" aria-hidden="true" />,
    detail: () => {
      const count = extensions.onCount();
      if (extensions.state() === "ready" && count !== undefined) return `${count} on`;
    },
    attention: extensions.attention,
    onOpen: () => {
      openExtensions(requestedExtensionsTab ?? "extensions");
      void extensions.refresh();
    },
    content: () => <ExtensionsPanel agentName={agent.latest?.name ?? "the agent"} extensions={extensions}
      hasPanel={(id) => panels.panels().some((panel) => panel.id === id)} openPanel={panels.open}
      view={extensionsView} />,
  };
  const jobsAgentId = createMemo(() => extensionsRequester().isExtensionEnabled("scheduler") ? extensionsAgent()?.id : undefined);
  const jobs = createAgentJobs(jobsAgentId, extensionsGateway, extensionsRequester, () => panels.isOpen("jobs"));
  const jobsPanel: PanelDefinition = {
    id: "jobs",
    label: "Jobs",
    title: () => "Jobs",
    icon: () => <Icon name="calendar-clock" aria-hidden="true" />,
    detail: jobs.nextHint,
    attention: jobs.attention,
    dirty: jobs.dirty,
    onOpen: jobs.refresh,
    content: () => <JobsPanel agentName={agent.latest?.name ?? "the agent"} state={jobs} />,
  };
  const webhooksAgentId = createMemo(() => extensionsRequester().isExtensionEnabled("webhooks") ? extensionsAgent()?.id : undefined);
  const [webhooksDirty, setWebhooksDirty] = createSignal(false);
  const [webhooksRefresh, setWebhooksRefresh] = createSignal(0);
  const refreshOpenWebhooks = () => {
    if (!panels.isOpen("webhooks")) return false;
    setWebhooksRefresh((version) => version + 1);
    return true;
  };
  const webhooks = createWebhookAttention(webhooksAgentId, extensionsGateway, () => agentWorking(), refreshOpenWebhooks);
  const refreshChangedWebhooks = (id: string, gateway: string | undefined) => queueMicrotask(() => {
    if (webhooksAgentId() === id && extensionsGateway() === gateway && !refreshOpenWebhooks()) webhooks.refresh();
  });
  const webhooksPanel: PanelDefinition = {
    id: "webhooks",
    label: "Webhooks",
    title: () => "Webhooks",
    icon: () => <Icon name="webhook" aria-hidden="true" />,
    attention: () => webhooks.waitingCount() ? `${webhooks.waitingCount()} waiting for approval` : undefined,
    dirty: webhooksDirty,
    // The panel code is lazy: keep its first load away from the page boundary, which blanks the chat.
    content: () => <Suspense fallback={<p class="panel-loading" role="status">Loading webhooks…</p>}>
      <WebhooksBody agentId={params.agentId} agentName={agent.latest?.name ?? "the agent"} refreshVersion={webhooksRefresh()}
        onListChange={webhooks.replaceList} onDirtyChange={setWebhooksDirty}
        onRefreshNeeded={refreshChangedWebhooks} onFormBackdropClick={panels.dismissOverlayAt} />
    </Suspense>,
  };
  const devicePanel: PanelDefinition = {
    id: "device",
    label: DEVICE_ACCESS_LABEL,
    title: () => DEVICE_ACCESS_LABEL,
    icon: () => <Icon name="laptop" aria-hidden="true" />,
    leading: true,
    warningLabel: () => !threads.draftActive() && device.link()?.connected && device.settings()?.mode === "full"
      ? "Full access" : undefined,
    attention: () => deviceAttention(),
    detail: () => {
      const current = device.settings();
      if (!current || threads.draftActive() || deviceAttention()) return;
      const mode = current.mode === "full" ? "Nothing asks first, commands too"
        : current.mode === "workspace" ? "Trusts " + current.workspaceFolder : "Ask every time";
      return mode + (threadId() ? " · this thread" : " · this chat");
    },
    onOpen: () => device.read(),
    content: () => <DeviceAccessPanel device={device} agentName={agentName()} gateway={extensionsGateway() ?? ""}
      scope={deviceScope()} draft={threads.draftActive()} />,
  };
  const localDevicePanel: PanelDefinition = {
    id: "device",
    label: DEVICE_ACCESS_LABEL,
    title: () => DEVICE_ACCESS_LABEL,
    icon: () => <Icon name="laptop" aria-hidden="true" />,
    leading: true,
    attention: () => localDeviceAttention(),
    onOpen: () => askAccess.read(),
    content: () => <LocalDeviceAccessPanel access={askAccess} draft={threads.draftActive()} scope={localDeviceScope()} />,
  };
  const settingsPanel: PanelDefinition = {
    id: "settings",
    label: "Settings",
    title: () => "Settings",
    icon: () => <Icon name="sliders-horizontal" aria-hidden="true" />,
    detail: () => "Model, instructions, avatar",
    dirty: settingsDirty,
    busy: settingsSaving,
    content: () => <AgentSettingsPanel agent={agent.latest!} onDirty={setSettingsDirty}
      onSaving={setSettingsSaving} onAgentChanged={refreshAgentSettingsIdentity} onTeamsChanged={() => void extensions.refresh()} />,
  };
  const hasSettings = () => !agent.error && agent.latest?.id === params.agentId;
  // Natural conversations of an agent of this computer. Only those chats get cards of linked agents.
  // The panel list reads it, so it comes first. `session` and `threads` are read after setup.
  const askAccess = createAskAccess({
    agentId: () => params.agentId,
    enabled: () => shell() && !agent()?.gateway,
    chat: () => session.deviceChatName(),
    draft: () => threads.draftActive(),
    refreshKey: () => session.deviceApprovals().length,
  });
  const projectItem = () => itemPage()?.extension.id === "projects" ? itemPage() : undefined;
  const boardClosedKey = (address: string) => `mage:project-board-closed:${address}`;
  const boardWasClosed = (address: string) => {
    try { return localStorage.getItem(boardClosedKey(address)) === "1"; }
    catch { return false; }
  };
  const rememberBoard = (address: string, closed: boolean) => {
    try {
      if (closed) localStorage.setItem(boardClosedKey(address), "1");
      else localStorage.removeItem(boardClosedKey(address));
    } catch { /* The browser can block local storage. */ }
  };
  /** Keep the page in its frame until the address changes. */
  const itemPanelAddress = createMemo(() => {
    const page = itemPage();
    const panel = page?.item.thread?.panel;
    return panel && JSON.stringify([page.extension.gateway ?? null, page.extension.id, panel.path]);
  });
  const itemPanel = createMemo(on(itemPanelAddress, (address): PanelDefinition | undefined => {
    if (!address) return;
    const [gateway, extensionId, url] = JSON.parse(address) as [string | null, string, string];
    const project = extensionId === "projects";
    const [dirty, setDirty] = createSignal(false);
    const panel = () => itemPage()?.item.thread?.panel;
    const label = () => panel()?.name ?? "";
    return {
      id: "item-panel",
      get label() { return label(); },
      title: label,
      icon: () => <Icon name={iconName(panel()?.icon)} aria-hidden="true" />,
      named: true,
      bare: true,
      question: () => itemPage()?.item.question,
      ...(project && { dirty, onOpen: () => rememberBoard(address, false), onClose: () => rememberBoard(address, true) }),
      content: () => {
        // Read the window size when the panel opens.
        const name = untrack(isPhone) ? "phone" : undefined;
        // False after the person closes this panel or leaves the chat, also when they open it again.
        let shown = true;
        onCleanup(() => { shown = false; setDirty(false); });
        return <FrameView mode="panel" renderHeader={() => null} errorReload name={name}
          onFrameLoad={project && gateway ? (frame) => frame.contentWindow?.postMessage({ type: "mage:project-gateway", name: gateway }, "*") : undefined}
          onMessage={(data) => {
            if (!shown) return;
            const message = (data ?? {}) as { type?: unknown; dirty?: unknown };
            if (message.type === "mage:project-dirty") {
              if (project && typeof message.dirty === "boolean") setDirty(message.dirty);
            } else void onPanelMessage(data, () => shown, project);
          }}
          target={{ kind: "extension", gateway: gateway ?? undefined, extensionId, key: address, url, title: untrack(label) }} />;
      },
    };
  }));
  /** The messages of a panel page. All other messages and fields do nothing. */
  async function onPanelMessage(data: unknown, shown: () => boolean, project: boolean) {
    const { type, run } = (data ?? {}) as { type?: unknown; run?: unknown };
    if (type === "mage:answer" || (project && type === "mage:ask-lead")) {
      const phone = isPhone();
      if (type === "mage:answer" || phone) panels.close(() => {
        if (phone) appViews.close();
        queueMicrotask(() => textareaRef?.focus());
      });
      else textareaRef?.focus();
      return;
    }
    if (type === "mage:open-webhooks") {
      // The agent of this chat: a linked page does not know the ID that its lead has here.
      navigate(`/chat/${encodeURIComponent(params.agentId)}?panel=webhooks`);
      return;
    }
    if (type !== "mage:open-log" || typeof run !== "string") return;
    const chat = feedChat()?.subagents;
    const found = await chat?.find(run);
    if (!shown()) return;
    if (found) chat!.openLog(found);
    else showToast("This log is not available.");
  }
  /** An item page has no panels of the agent. The chat itself still opens these two, so no card has a dead button. */
  const quietDevicePanel = { ...devicePanel, quiet: true };
  const quietLocalDevicePanel = { ...localDevicePanel, quiet: true };
  const quietConversationsPanel = { ...conversationsPanel, quiet: true };
  const itemPanels = (): PanelDefinition[] => {
    const own = itemPanel();
    return [
      ...(extensionsGateway() ? [quietDevicePanel] : askAccess.links().length ? [quietLocalDevicePanel] : []),
      ...(showsConversations() ? [quietConversationsPanel] : []),
      ...(own ? [own] : []),
    ];
  };
  const agentPanels = (): PanelDefinition[] => [
    ...(extensionsGateway() ? [devicePanel] : askAccess.links().length ? [localDevicePanel] : []),
    ...(hasSettings() ? [settingsPanel] : []),
    extensionsPanel,
    ...(jobsAgentId() ? [jobsPanel] : []),
    ...(webhooksAgentId() ? [webhooksPanel] : []),
    ...(shell() ? [artifactsPanel, ...(showsConversations() ? [conversationsPanel] : []), memoryPanel] : []),
  ];
  const panels = createPanelHost(() => unresolved() ? [] : itemPage() ? itemPanels() : agentPanels(), "agent-chat");
  // A panel belongs to its page. A change to another item page, or to or from one, closes it.
  const itemKey = createMemo(() => itemPage()?.item.key);
  createEffect(on(itemKey, () => panels.close(), { defer: true }));
  createEffect(() => { if (!panels.isOpen(conversationsPanel.id)) conversations()?.show(); });
  const openRun = (run: AgentRun, trigger: HTMLElement) => {
    const state = conversations();
    if (!state) return;
    const show = () => state.show(run);
    if (!panels.isOpen(conversationsPanel.id)) panels.open(conversationsPanel.id, trigger, show);
    else if (state.top()?.run.id === run.id) panels.closeFromSurface();
    else show();
  };
  const openRunList = (trigger: HTMLElement) => {
    if (panels.isOpen(conversationsPanel.id)) conversations()?.show();
    else panels.open(conversationsPanel.id, trigger);
  };
  const openExtensions = (tab: ExtensionsTab = "extensions") => {
    requestedExtensionsTab = tab;
    extensionsView.setTab(tab);
    if (panels.isOpen("extensions")) {
      requestedExtensionsTab = undefined;
      return;
    }
    panels.open("extensions");
  };
  let panelQueryLink: string | undefined;
  createEffect(() => {
    const panel = typeof searchParams.panel === "string" ? searchParams.panel : undefined;
    const tab = typeof searchParams.tab === "string" ? searchParams.tab : undefined;
    const asked = (value: unknown) => panel === "extensions" && typeof value === "string" ? value || undefined : undefined;
    // An address has `ext` or `mcp`. Both name open settings.
    const ext = asked(searchParams.ext);
    const mcp = ext ? undefined : asked(searchParams.mcp);
    const item = ext ? { kind: "extension" as const, id: ext } : mcp ? { kind: "mcp" as const, id: mcp } : undefined;
    if (!panel && !tab) { panelQueryLink = undefined; return; }
    if (routing()) { panelQueryLink = undefined; return; }
    if (dashboardFromUrl()) {
      panelQueryLink = undefined;
      setSearchParams({ panel: undefined, tab: undefined }, { replace: true });
      return;
    }
    // The list of panels is empty until the page is known, so the address keeps the panel until then.
    if (unresolved()) { panelQueryLink = undefined; return; }
    if (!extensionsAgent() || !extensionsRequester().ready) return;
    const agentId = params.agentId;
    // A chat of a local agent gets this panel only after its links are read.
    if (panel === "device" && shell() && !extensionsGateway() && !agent()?.gateway && !askAccess.loaded()) {
      panelQueryLink = undefined;
      return;
    }
    // The address of the settings that are on screen: the panel wrote it.
    // A sign-in result is new, also for the settings that are open.
    const signIn = item && typeof searchParams.oauth === "string" ? searchParams.oauth : undefined;
    const shown = () => extensionsView.settings()?.id === item?.id && extensionsView.settings()?.kind === item?.kind;
    // Webhooks has its own panel. It can arrive after the settings opened, when a Retry reads the gateway.
    const webhooksPanel = ext === "webhooks" && panels.panels().some((entry) => entry.id === "webhooks");
    if (item && !signIn && !webhooksPanel && untrack(() => panels.isOpen("extensions") && shown())) {
      panelQueryLink = undefined;
      return;
    }
    const link = [agentId, panel ?? "", tab ?? "", ext ?? "", mcp ?? "", signIn ?? "", String(webhooksPanel)].join("\n");
    if (panelQueryLink === link) return;
    panelQueryLink = link;
    void getDurableMode().catch(() => ({ enabled: false })).then(() => {
      if (routing() || params.agentId !== agentId || panelQueryLink !== link) return;
      if (item && !webhooksPanel) {
        openSettingsLink(item);
        return;
      }
      if (ext) panels.open("webhooks");
      else if (panel && panels.panels().some((entry) => entry.id === panel)) {
        if (panel === "extensions") openExtensions(tab === "connections" ? "connections" : "extensions");
        else if (panel === "artifacts") {
          setArtifactsView(tab === "dashboards" ? "dashboards" : "files");
          panels.open("artifacts");
        } else panels.open(panel);
      }
      if (params.agentId === agentId && panelQueryLink === link) {
        setSearchParams({ panel: undefined, tab: undefined, ext: undefined, mcp: undefined }, { replace: true });
      }
    });
  });
  /** `?ext=` and `?mcp=` open those settings. The address keeps them, so a reload shows the same. */
  const openSettingsLink = (item: { kind: SettingsKind; id: string }) => {
    const status = searchParams.oauth;
    const result = status === "connected" || status === "error" ? {
      status: status as "connected" | "error",
      scope: searchParams.oauth_scope === "team" ? "team" as const : "personal" as const,
      error: status === "error" ? String(searchParams.oauth_error || "Connection failed.") : undefined,
    } : undefined;
    // The router removes the result, or the next change of the query would bring it back.
    if (result) setSearchParams({ oauth: undefined, oauth_error: undefined, oauth_scope: undefined }, { replace: true });
    if (item.kind === "extension" && searchParams.mcp !== undefined) setSearchParams({ mcp: undefined }, { replace: true });
    const open = () => extensionsView.open(item.id, { kind: item.kind, result });
    if (panels.isOpen("extensions")) panels.confirm(open);
    else panels.open("extensions", undefined, open);
  };
  // While settings are open the address holds them. Every way out of them removes it.
  createEffect(() => {
    const open = extensionsView.settings();
    if (!open || routing() || !panels.isOpen("extensions")) return;
    if (searchParams.ext !== undefined || searchParams.mcp !== undefined) return;
    setSearchParams({ panel: "extensions", [open.kind === "mcp" ? "mcp" : "ext"]: open.id, tab: undefined }, { replace: true });
  });
  createEffect(on(() => !!extensionsView.settings(), (open, was) => {
    if (open || !was || routing() || untrack(() => searchParams.ext ?? searchParams.mcp) === undefined) return;
    setSearchParams({ panel: undefined, ext: undefined, mcp: undefined }, { replace: true });
  }, { defer: true }));
  createEffect(on(() => panels.isOpen("extensions"), (open) => { if (!open) extensionsView.reset(); }, { defer: true }));
  useBeforeLeave((event) => {
    if (event.defaultPrevented) return;
    if (panels.busy()) { event.preventDefault(); return; }
    if (panels.dirty()) {
      event.preventDefault();
      panels.close(() => event.retry(true));
    }
  });
  const dropTopic = async (id: string, title: string) => {
    const agentId = params.agentId;
    await dropMemoryTopic(agentId, id, title);
    if (params.agentId !== agentId) return;
    mutateMemory((current) => {
      if (current?.id !== agentId || !current.data) return current;
      const topics = current.data.topics.filter((topic) => topic.kind !== "open" || topic.id !== id || topic.title !== title);
      return { ...current, data: { ...current.data, topics } };
    });
    // Let any same-tick resource refresh start before replacing it with a post-drop read.
    queueMicrotask(() => { if (params.agentId === agentId && shell()) void refreshMemory(); });
  };
  // A thread that the list does not have, as a hidden thread of an extension, leaves the earlier focus.
  const focusListed = createMemo(() => !threadId() || threads.items().some((thread) => thread.id === threadId()));
  createEffect(() => {
    if (!durableMain() || threads.draftActive() || !focusVisible() || impersonationStatus()?.active || !focusListed()) return;
    saveAgentFocus(params.agentId, threadId() ?? null);
  });
  createEffect(on(() => params.agentId, () => panels.close(), { defer: true }));
  const [suggestions] = createResource(
    () => [params.agentId, explicitSessionId()] as const,
    ([agentId]) => fetchAgentSuggestions(agentId).catch(() => [])
  );
  const shownSuggestions = () => suggestions.state === "ready" ? suggestions.latest : [];

  // Get project ID from query params or session
  const currentProjectId = createMemo(() => {
    // First try query param
    if (typeof searchParams.project === "string" && searchParams.project.trim()) {
      return searchParams.project;
    }
    // Otherwise use resolved session's projectId if available
    // We'll need to fetch sessions to get this
    return undefined;
  });

  const [allSessions, { refetch: refetchSessions }] = createResource(
    () => explicitSessionId(),
    async (sessionId) => {
      if (!sessionId) return { items: [] };
      return fetchAgentSessions({ includeArchived: true });
    }
  );

  const sessionProjectId = createMemo(() => {
    const sid = explicitSessionId();
    if (!sid || !settled(allSessions)) return undefined;
    const session = settled(allSessions)?.items.find(s => s.sessionId === sid);
    return session?.projectId ?? undefined;
  });

  const isSessionArchived = createMemo(() => {
    const sid = explicitSessionId();
    if (!sid || !settled(allSessions)) return false;
    const session = settled(allSessions)?.items.find(s => s.agentId === params.agentId && s.sessionId === sid);
    return session?.archived != null;
  });

  const projectId = () => currentProjectId() ?? sessionProjectId();

  const [project] = createResource(
    projectId,
    async (id) => {
      if (!id) return null;
      try {
        return await fetchChatProject(id);
      } catch {
        return null;
      }
    }
  );

  const sessionPrefix = () => `${params.agentId}:${sessionKey()}:`;
  const draftScope = () => sessionPrefix() + "draft";
  const currentSession = () => threads.draftActive() ? draftScope() : sessionPrefix() + (selectedSessionId() ?? "");
  const [sendingDraft, setSendingDraft] = createSignal<Composer>();
  // Only Durable composers outlive a run visit; a plain chat keeps one composer for this view.
  const localComposer = newComposer();
  onCleanup(() => localComposer.files.clearFiles());
  const composer = createMemo(() => {
    if (!shell()) return localComposer;
    // The explicit Main selector and the bare route are the same Main composer.
    const sessionId = selectedSessionId();
    const scope = threads.draftActive() ? draftScope()
      : sessionPrefix() + (sessionId === DURABLE_MAIN_SESSION_ID ? "" : sessionId ?? "");
    const current = composers.get(scope) ?? newComposer();
    composers.set(scope, current);
    return current;
  });
  createEffect(() => {
    if (shell()) return;
    const off = registerDraftSource(`chat:${currentSession()}`, localComposer.text);
    onCleanup(off);
  });
  createEffect(() => {
    restoredDraftRevision();
    if (agent.loading || agent()?.id !== params.agentId) return;
    if (agent()?.durable === true && targetsDurableMain(true, explicitSessionId()) && !durableModeSettled()) return;
    const prefix = `chat:${sessionPrefix()}`;
    const entries = takeRestoredDraftsWithPrefix(prefix);
    if (entries.length === 0) return;
    if (!shell()) {
      const currentKey = `chat:${currentSession()}`;
      const match = entries.find(([key]) => key === currentKey) ?? entries[0];
      if (match && !localComposer.text()) localComposer.setText(match[1]);
      return;
    }
    const targetDraftScope = draftScope();
    for (const [key, text] of entries) {
      const scope = key.slice("chat:".length);
      if (scope === targetDraftScope) threads.openDraft();
      const target = composers.get(scope) ?? newComposer();
      composers.set(scope, target);
      if (!target.text()) target.setText(text);
    }
  });
  const draftSending = () => sendingDraft() === composer();
  const input = () => composer().text();
  const setInput = (text: string) => composer().setText(text);
  const pendingFiles = () => composer().files.pendingFiles();
  const uploadingFiles = () => composer().files.uploadingFiles();
  const setUploadError = (message: string) => composer().files.setUploadError(message);
  // The Draft tab belongs to this view, so a run visit disposes it just like closing the tab.
  createEffect(on(() => threads.hasDraft() ? draftScope() : undefined, (scope) => {
    if (!scope) return;
    onCleanup(() => {
      composers.get(scope)?.files.clearFiles();
      composers.delete(scope);
    });
  }));
  const durableSendError = () => {
    const notice = durableSendNotice();
    return notice?.scope === currentSession() ? notice.message : undefined;
  };
  const setDurableSendError = (message: string) => setDurableSendNotice(message ? { scope: currentSession(), message } : undefined);
  createEffect(on(currentSession, () => {
    setDurableSendError("");
    setUploadError("");
  }, { defer: true }));
  // Live views to open, in arrival order and one per view. They wait for the agent (it fixes the tab key)
  // and the history (it restores saved tabs first). Each stays queued until the conversation holds its result.
  // `after` is the number of history requests started when the view arrived.
  const [openRequests, setOpenRequests] = createSignal<{ session: string; views: Map<string, { view: McpAppViewReference; after: number }>; last: McpAppViewReference }>();
  function requestOpen(view: McpAppViewReference) {
    if (view.server !== "yoplai" || (
      view.resourceUri !== "ui://yoplai/dashboard" && !isExtensionFrameView(view) &&
      !(view.file && ["html", "markdown", "pdf"].includes(classifyFile(view.file)))
    )) return;
    const scope = currentSession();
    setOpenRequests((current) => {
      const views = current?.session === scope ? new Map(current.views) : new Map<string, { view: McpAppViewReference; after: number }>();
      views.set(appViewKey(view), { view, after: session.historyRequests() });
      return { session: scope, views, last: view };
    });
  }
  const feedScope = createMemo(() => durableMain() && !threads.draftActive() ? params.agentId : undefined);
  const feedChat = createMemo(on([feedScope, threadId], ([agentId, thread]) => {
    if (!agentId) return;
    const requests = new AbortController();
    const cacheKey = chatFeedKey(agentId, thread);
    // A refusal covers the whole agent, so its other threads go too. Any other end is about this feed only.
    let forbidden = false;
    // Until a read of the newest page succeeds, the window holds only the seed of an earlier visit.
    // Writing that back would mark it fresh, or bring back a thread that is gone.
    let confirmed = false;
    const forget = () => forbidden ? dropCached(chatFeedKey(agentId)) : dropCachedKey(cacheKey);
    const readNow = (selector: FeedSelector = {}) => fetchFeedWindow(agentId, selector, FEED_PAGE_SIZE,
      AbortSignal.any([requests.signal, AbortSignal.timeout(15_000)]), thread).catch((error) => {
      if (error?.status === 403) forbidden = true;
      if (error?.status === 403 || error?.status === 404) {
        confirmed = false;
        forget();
      }
      throw error;
    });
    // The first tail read can use the one that a pointer on the sidebar row started. The live
    // subscription then reads or sends the tail again, so an answer some seconds old is safe here.
    const cached = peekCached<FeedWindow>(cacheKey);
    const [project, setProject] = createSignal(cached?.project);
    let first = true;
    const read = (selector: FeedSelector = {}) => {
      const newest = Object.keys(selector).length === 0;
      const opening = first && newest;
      first = false;
      const page = opening ? loadCached(cacheKey, () => readNow(), PREFETCH_AGE) : readNow(selector);
      if (!newest) return page;
      return page.then((found) => {
        confirmed = true;
        setProject(found.project);
        return found;
      });
    };
    const feed = createFeedWindow(read, preserveFeedScroll, cached);
    const details = createFeedDetails((id, signal) => fetchFeedDetail(agentId, id, signal, thread), preserveFeedScroll);
    const subagents = createChatSubagents(agentId, thread ? `thread:${thread}` : "main", (run) => void jumpToSubagentReport(run), panels.close);
    const agentRuns = createChatAgentRuns(agentId, thread ? `thread:${thread}` : "main");
    const scope = currentSession();
    let offlineNotice: ReturnType<typeof durableSendNotice>;
    const watch = thread ? watchThreadFeed(agentId, () => {
      const notice = untrack(durableSendNotice);
      offlineNotice = notice?.scope === scope && notice.message === "gateway_offline" ? notice : undefined;
      return read();
    }, (frame) => {
      feed.onFrame(frame);
      if (frame.type === "feed_snapshot") {
        void subagents.refresh();
        void agentRuns.refresh();
      }
      if (offlineNotice) setDurableSendNotice((notice) => notice === offlineNotice ? undefined : notice);
    }) : undefined;
    let stop: (() => void) | undefined;
    // Subscribe only when the chat is on screen. A frame that arrives during a route transition
    // renders UI that reads values which exist only inside the transition.
    if (!thread) onMount(() => {
      stop = subscribeToFeed(agentId, FEED_PAGE_SIZE, (frame) => {
        if (frame.type === "feed_snapshot") confirmed = true;
        if (frame.type === "feed_end" && frame.reason === "forbidden") forbidden = true;
        feed.onFrame(frame);
        if (frame.type === "feed_snapshot") {
          void subagents.refresh();
          void agentRuns.refresh();
        }
        if (agentId === jobsAgentId()) {
          const items = frame.type === "feed_snapshot" ? frame.items : frame.type === "feed_delta" ? frame.upsert : [];
          for (const item of items) {
            if (item.role === "event" && item.kind === "background" && item.surface === "job") jobs.noteJobEvent(item.run);
          }
        }
      }, feed.disconnected, () => {
        threads.refresh();
        void subagents.refresh();
        void agentRuns.refresh();
      }, subagents.changed, (event) => { agentRuns.changed(event); conversations()?.changed(event); });
    });
    onCleanup(() => {
      const tail = feed.tail();
      if (forbidden || feed.lost()) forget();
      else if (confirmed && tail) putCached(cacheKey, tail);
      feed.dispose();
      requests.abort();
      watch?.stop();
      stop?.();
    });
    return { feed, details, watch, subagents, agentRuns, project };
  }));
  const feed = () => feedChat()?.feed;
  const threadExtensionOff = () => threadId() ? feed()?.threadExtensionOff() : undefined;
  const composerBlocked = () => !!threadExtensionOff();
  const projectTitle = () => projectItem()?.item.title ?? feedChat()?.project()?.title;
  /** The Lead setting of the open project. An older gateway gives none, and an archived project takes no new one. */
  const leadSetting = () => {
    const project = projectItem() && !threadExtensionOff() ? feedChat()?.project() : undefined;
    if (!project?.id || !project.leadDefault || project.archived) return;
    return { projectId: project.id, saved: project.leadModel, text: leadModelText(project.leadModel, project.leadDefault) };
  };
  /** The open Model & thinking dialog, with the setting as it was at the click. */
  const [leadDialog, setLeadDialog] = createSignal<Omit<Parameters<typeof LeadModelDialog>[0], "onClose" | "onSaved"> & { session: string }>();
  function openLeadDialog() {
    const setting = leadSetting();
    const item = projectItem();
    if (!setting || !item) return;
    const gateway = item.extension.gateway;
    setLeadDialog({ session: currentSession(), gateway, lead: rawAgentId(params.agentId, gateway),
      leadName: agent.latest?.name ?? "the Lead", projectId: setting.projectId, saved: setting.saved });
  }
  function leadSaved() {
    setLeadDialog(undefined);
    feedChat()?.watch?.refresh(true);
  }
  const projectWelcome = () => !!projectItem() && !feedChat()?.project()?.archived && !composerBlocked();
  const projectsFeaturesHref = () => {
    if (threadExtensionOff()?.id !== "projects" || !extensionsAgent()) return;
    const requester = extensionsRequester();
    if (!requester.ready || requester.unknown) return;
    if (isSingleUser(requester) && requester.gateway === undefined) return "/settings/features";
    if (requester.isSuperadmin) return adminHref("features", requester.gateway);
  };

  const session = createChatSession({
    durableMainEnabled: durableMain,
    durableMainPending: () => agent()?.durable === true && durableModePending(),
    draftActive: threads.draftActive,
    durableLive: () => feed()?.live(),
    durableThreadId: threadId,
    // The snapshot of this read also refreshes the subagents and the agent runs.
    onDurableThreadOpen: () => feedChat()?.watch?.refresh(true),
    onDurableSubagentChanged: (event) => feedChat()?.subagents.changed(event),
    onDurableAgentRunChanged: (event) => { feedChat()?.agentRuns.changed(event); conversations()?.changed(event); },
    onDurableEvent: (type, id) => {
      if (!shell()) return;
      if (type === "history_updated") {
        // Without an ID, as after a reconnect, the open chat can also have a new reply.
        if (!id || id === (threadId() ? selectedSessionId() : DURABLE_MAIN_SESSION_ID)) setFinishedReplies((count) => count + 1);
        threads.refresh();
        if (id === DURABLE_MAIN_SESSION_ID) {
          window.dispatchEvent(new CustomEvent("durable-history-updated", { detail: params.agentId }));
          void refreshMemory();
        }
      }
      if (threadId() && (id === selectedSessionId() || !id)) {
        if (!id && type === "history_updated") {
          void feedChat()?.subagents.refresh();
          void feedChat()?.agentRuns.refresh();
        }
        feedChat()?.watch?.refresh(type === "history_updated");
      }
    },
    onDurableError: setDurableSendError,
    agentId: () => params.agentId,
    agent,
    sessionKey,
    explicitSessionId: selectedSessionId,
    viewMode,
    projectId: () => searchParams.project ? String(searchParams.project) : undefined,
    isArchived: isSessionArchived,
    isImpersonating: () => !!impersonationStatus()?.active,
    isUploading: uploadingFiles,
    onLiveView: requestOpen,
    uploadPending,
    onArchiveRestored: () => {
      showToast("Chat restored", "success");
      void refetchSessions();
      window.dispatchEvent(new Event("chat-projects-changed"));
    },
    onRemoteReset: async () => {
      clearPendingFiles();
      setUploadError("");
      const query = new URLSearchParams(location.search);
      query.delete("session");
      const search = query.toString();
      const url = `${location.pathname}${search ? `?${search}` : ""}${location.hash}`;
      await startTransition(() => {
        navigate(url, { replace: true, state: location.state });
      });
    },
    onSessionReset: (sessionId) => {
      clearPendingFiles();
      navigate(`/chat/${encodeURIComponent(params.agentId)}?session=${encodeURIComponent(sessionId)}`);
    },
    preservePrependScroll: (prepend) => {
      const requestedSession = currentSession();
      const container = messagesContainerRef;
      const previousHeight = container?.scrollHeight ?? 0;
      const previousTop = container?.scrollTop ?? 0;
      setAutoScrollPinned(false);
      prepend();
      requestAnimationFrame(() => {
        if (container && requestedSession === currentSession()) {
          container.scrollTop = previousTop + container.scrollHeight - previousHeight;
        }
      });
    },
  });
  const device = createDeviceAccess({
    agentId: () => params.agentId,
    gateway: extensionsGateway,
    chat: session.deviceChatName,
    draft: threads.draftActive,
    refreshKey: () => session.deviceApprovals().length,
  });
  const localDeviceAttention = () => askAccess.links()
    .map((link) => deviceLinkMessage(deviceLinkStatus(link), `Agents on ${link.name}`)).find(Boolean)
    ?? (askAccess.links().some((link) => askAccess.switchOf(link.name).failed) ? "Access settings did not load" : undefined);
  const localDeviceScope = () => {
    if (!threadId()) return "Applies to this chat: Main. Threads start with this off.";
    const title = threads.items().find((thread) => thread.id === threadId())?.title;
    return "Applies to this thread" + (title ? ": " + title : "") + ". Main and other threads keep their own access.";
  };
  const deviceAttention = () => deviceLinkMessage(deviceLinkStatus(device.link()), agentName())
    ?? (device.readFailed() ? "Access settings did not load" : undefined);
  const oldestAsk = () => session.deviceApprovals()
    .filter((item) => item.request.ask && item.state !== "timeout" && session.isDeviceApprovalShown(item))
    .sort((a, b) => a.request.ask!.requestedAt - b.request.ask!.requestedAt)[0];
  /** `target` is an agent of this computer: `<id>@<device name>` in a call, the plain ID in a run. */
  const awaitsOk = (target: string, message: string) => {
    const [id] = target.split("@");
    return !!agent()?.gateway && session.deviceApprovals().some((item) =>
      // An addition stands for no `start` or `resume` step.
      item.request.ask?.addsTo === undefined && item.request.ask?.asked.id === id && item.request.ask.message.trim() === message.trim() && item.state !== "timeout" && session.isDeviceApprovalShown(item));
  };
  /** The lines below the "Asked" rows. `gateway` is the linked gateway of the chat agent. */
  const askedConversations = () => {
    const chat = feedChat();
    if (!chat || agent.loading) return [];
    return chat.agentRuns.conversations().map((conversation) => {
      const runs = chat.agentRuns.runs().filter((run) => run.conversationId === conversation.id);
      const ids = new Set(runs.map((run) => run.id));
      const ask = session.deviceApprovals().find((item) => item.state !== "timeout" && session.isDeviceApprovalShown(item)
        // The run that asks for an addition is not always known, and the first agent has no run.
        && (item.request.ask?.addsTo === undefined ? ids.has(item.request.ask?.parentRunId ?? item.request.ask?.viaRunId ?? "")
          : item.request.ask.conversationId === conversation.id))?.request.ask;
      const waiting = runs.find((run) => run.needsOk && run.endedAt === undefined);
      return { ...conversation, gateway: chatGateway(), needsOk: ask ? `${escapeHidden(ask.asking.name)} ${needsOkWords(ask)}`
        : waiting ? `${waiting.name} needs your OK` : undefined };
    });
  };
  const reviewAsk = (approvalId: string) => {
    const card = [...chatViewRef?.querySelectorAll<HTMLElement>("[data-approval-id]") ?? []]
      .find((element) => element.dataset.approvalId === approvalId);
    if (!card) return;
    handleUserScrollIntent();
    card.scrollIntoView({ block: "center" });
    card.focus({ preventScroll: true });
  };
  const deviceScope = () => {
    if (!shell()) return "Applies to this chat only. New chats start at Ask every time.";
    if (!threadId()) return "Applies to this chat: Main. Threads start at Ask every time, with this off.";
    const title = threads.items().find((thread) => thread.id === threadId())?.title;
    return "Applies to this thread" + (title ? ": " + title : "") + ". Main and other threads keep their own access.";
  };
  const {
    simpleMessages, fullMessages, streamingBlocks, streamingText, streamingFiles,
    activeTools, isStreaming: sessionStreaming, loading: sessionLoading, stopping, pendingQueuedMessages,
    contextUsage, contextWarning,
    compactStatusForCurrentSession,
  } = session;
  const [threadPosting, setThreadPosting] = createSignal<ReadonlySet<string>>(new Set());
  const isStreaming = () => !threads.draftActive() && (!!feed()?.live() || sessionStreaming() || threadPosting().has(currentSession()));
  const loading = () => !threads.draftActive() && (feed() ? feed()?.status() === "loading" : sessionLoading());
  createEffect(() => {
    if (threads.takeDraftFocus() && !isPhone()) queueMicrotask(() => textareaRef?.focus());
  });
  const historyLoaded = () => {
    if (threads.draftActive()) return;
    const window = feed();
    if (!window) return session.historyLoaded();
    const status = window.status();
    if (status === "ready" || status === "not-found") {
      return { scope: currentSession(), sessionId: selectedSessionId(), empty: window.items().length === 0 };
    }
  };
  const setup = useOptionalSetup();
  const repair = useMissingSetup();
  const firstChat = createFirstChat({
    agentId: () => params.agentId, sessionId: explicitSessionId, chat: session,
    ready: () => !composerBlocked() && !!agent() && historyLoaded()?.scope === currentSession() && !loading(),
  });
  const [subagentModels] = createResource(() => {
    const chat = feedChat()?.subagents;
    if (agent.loading || !chat || ![...chat.byId().values()].some((run) => run.runtime === "pi-sdk")) return false;
    return params.agentId;
  }, () => fetchAgentModels(chatGateway()).catch(() => []));
  const subagentModelName = (run: SubagentRun) =>
    [...(settled(subagentModels) || []), ...(setup?.models() ?? [])].find((model) =>
      model.provider === run.provider && model.model === run.model
    )?.name;
  const missingModel = () => {
    const current = agent();
    const models = setup?.models();
    return current && !current.gateway && current.model && models && !models.some((model) =>
      (!model.runtime || model.runtime === current.sdk) &&
      model.provider === current.model?.provider && model.model === current.model.model &&
      (!current.model.source || model.source === current.model.source));
  };
  const repairModel = () => setupRepairHref("model", stripBase(location.pathname) + location.search);
  const [panelStorageReady, setPanelStorageReady] = createSignal(false);
  const initialPanelScope = currentSession();
  const appViews = createAppViews(session.appSessionId, () => {
    if (threads.draftActive()) return [];
    const chat = feedChat();
    return chat ? feedAppViewCalls(chat.feed, chat.details) : chatAppViewCalls(session, viewMode());
  }, currentSession, {
    agentId: () => params.agentId,
    ready: panelStorageReady,
  }, chatGateway);

  createEffect(() => {
    if (panelStorageReady()) return;
    if (currentSession() !== initialPanelScope) {
      setPanelStorageReady(true);
      return;
    }
    // Captured dashboards take their gateway from the resolved agent, so restore waits for it.
    if (agent.loading) return;
    const loaded = historyLoaded();
    const sessionId = session.appSessionId();
    if (!loaded || loaded.scope !== currentSession() || !sessionId) return;
    const row = chatViewRef?.querySelector(".chat-main")?.parentElement;
    if (row && canSplitPanel(row.getBoundingClientRect().width)) {
      const saved = loadPanelTabs(params.agentId, sessionId);
      if (saved) appViews.restore(saved, !!feed());
    }
    setPanelStorageReady(true);
  });
  let boardVisit: string | undefined;
  let boardDecided = false;
  createEffect(() => {
    const visit = JSON.stringify([params.agentId, linkThread()]);
    if (visit !== boardVisit) { boardVisit = visit; boardDecided = false; }
    if (boardDecided || routing() || !linkThread()) return;
    if (searchParams.panel || searchParams.tab || dashboardFromUrl() || location.state?.openPanel) {
      boardDecided = true;
      return;
    }
    const address = itemPanelAddress();
    if (!projectItem() || !address || !panelStorageReady() || historyLoaded()?.scope !== currentSession()) return;
    boardDecided = true;
    if (!projectWelcome() || isPhone() || boardWasClosed(address) || panels.active() || log() || appViews.tabs().length) return;
    if (canOpenProjectPanel(chatViewRef?.getBoundingClientRect().width ?? 0)) panels.openAutomatically("item-panel");
  });
  // Opens the queued views from the oldest on, and stops at the first one the conversation does not hold yet:
  // a history response older than a live result drops it until the next response. A view that a history
  // requested after it arrived and after the run ended still lacks, for example one beyond the loaded page,
  // leaves the queue so it does not block the later views. A later change of the conversation runs this again,
  // so the tabs keep arrival order and the last view received ends selected.
  createEffect(() => {
    const requests = openRequests();
    const loaded = session.historyLoaded();
    if (!requests || agent.loading || !panelStorageReady()) return;
    const row = chatViewRef?.querySelector(".chat-main")?.parentElement;
    if (requests.session !== currentSession() || !row || !canSplitPanel(row.getBoundingClientRect().width)) {
      setOpenRequests(undefined);
      return;
    }
    const waiting = new Map(requests.views);
    for (const [id, { view, after }] of requests.views) {
      const key = appViewKey(view, chatGateway());
      if (!appViews.canOpen(key)) {
        if (!loaded?.refresh || loaded.scope !== requests.session || loaded.request <= after) break;
      } else untrack(() => appViews.open(key));
      waiting.delete(id);
    }
    if (waiting.size === requests.views.size) return;
    untrack(() => appViews.activate(appViewKey(requests.last, chatGateway())));
    setOpenRequests(waiting.size ? { ...requests, views: waiting } : undefined);
  });
  createEffect(on(feed, (current) => {
    if (!current) return;
    const seen = new Set<string>();
    createEffect(() => {
      const live = current.live();
      if (!live) seen.clear();
      if (!live || current.detached()) return;
      for (const call of live.toolCalls) {
        const view = call.result?.view ?? call.view;
        if (!view || call.status === "running" || seen.has(view.recordId)) continue;
        seen.add(view.recordId);
        requestOpen(view);
      }
    });
  }));
  onCleanup(appViews.close);
  // Staged dashboard notes belong to this conversation only.
  const annotations = createDashboardAnnotations(() => params.agentId);
  createEffect(on(currentSession, () => annotations.reset(), { defer: true }));
  const annotationPageCount = () => new Set(annotations.notes().map((note) => note.page.id)).size;
  const viewMessageTimes = new Map<string, number[]>();
  createEffect(on(() => `${params.agentId}\n${session.appSessionId() ?? currentSession()}`, () => viewMessageTimes.clear()));
  const handleViewMessage = async (viewKey: string, text: string): Promise<void> => {
    if (composerBlocked()) throw new Error("You cannot send a message in this chat now.");
    if (threads.draftActive()) throw new Error("Send the first message from the draft tab.");
    const trimmed = text.trim();
    if (!trimmed) throw new Error("Message is empty");
    if (trimmed.length > 4000) throw new Error("Message exceeds 4000 characters");
    const thread = threadId();
    if (thread && uploadingFiles()) throw new Error("An upload is in progress");
    const now = Date.now();
    const times = (viewMessageTimes.get(viewKey) ?? []).filter((time) => now - time < 10 * 60 * 1000);
    if (times.length && now - times[times.length - 1] < 2000) throw new Error("Wait 2 seconds between messages");
    if (times.length >= 10) throw new Error("Limit of 10 messages per 10 minutes");
    times.push(now);
    viewMessageTimes.set(viewKey, times);
    if (feed()) {
      setDurableSendError("");
      jumpToLatest();
    }
    if (thread) await postThread({ agentId: params.agentId, thread, scope: currentSession() }, trimmed);
    else await session.sendFromView(trimmed);
  };
  let focusedHomeSession: string | null = null;
  createEffect(on(historyLoaded, (loaded) => {
    if (!loaded || !location.state?.mainAgentHome || loaded.sessionId || !loaded.empty || focusedHomeSession === loaded.scope) return;
    focusedHomeSession = loaded.scope;
    requestAnimationFrame(() => {
      if (loaded.scope === currentSession() && !document.querySelector('[aria-modal="true"]')) textareaRef?.focus();
    });
  }));
  createEffect(on(session.compactStatuses, () => scrollToBottom(true), { defer: true }));

  // Empty-chat hero state. `heroEmpty` is true when the chat has no content;
  // the hero leaves in one step, and after a send the composer slides from its
  // centered position to the docked one.
  const heroEmpty = createMemo(
    () =>
      threads.draftActive() || (!unresolved() && (!composerBlocked() || !!projectTitle()) && !loading() &&
      !isStreaming() &&
      (!linked() || historyLoaded()?.scope === currentSession()) &&
      (feed() ? historyLoaded()?.empty === true : simpleMessages().length === 0 && fullMessages().length === 0) &&
      pendingQueuedMessages().length === 0)
  );
  const [heroScope, setHeroScope] = createSignal<string>();
  // A linked chat shows its own empty state only after its transcript loads.
  const heroShown = () => heroScope() !== undefined && (!linked() || heroScope() === currentSession());
  /** Where the composer was when the user sent from the hero. Unset when a navigation ends the hero. */
  let heroSendTop: number | undefined;
  createEffect(() => {
    if (heroEmpty()) {
      setHeroScope(currentSession());
      return;
    }
    setHeroScope(undefined);
    const from = heroSendTop;
    heroSendTop = undefined;
    if (from === undefined || reducedMotion()) return;
    // After this effect the composer is docked. Move it back with a transform, so the slide costs one layout.
    queueMicrotask(() => {
      const offset = from - (composerZoneRef?.getBoundingClientRect().top ?? from);
      if (offset) composerZoneRef?.animate([{ transform: `translateY(${offset}px)` }, { transform: "none" }],
        { duration: 200, easing: "cubic-bezier(.22, 1, .36, 1)" });
    });
  });
  const [heroOneLiner, setHeroOneLiner] = createSignal(HERO_ONE_LINERS[0]);
  createEffect(() => {
    void params.agentId;
    void sessionKey();
    void explicitSessionId();
    setHeroOneLiner(pickHeroOneLiner());
  });

  let chatViewRef: HTMLDivElement | undefined;
  let messagesContainerRef: HTMLDivElement | undefined;
  let textareaRef: HTMLTextAreaElement | undefined;
  let composerZoneRef: HTMLDivElement | undefined;
  let fileInputRef: HTMLInputElement | undefined;



  const [autoScrollPinned, setAutoScrollPinned] = createSignal(true);
  const SCROLL_THRESHOLD = 40;
  let autoScrollFrame: number | undefined;
  let programmaticScrollUntil = 0;
  let programmaticTop = 0;
  const recordProgrammaticScroll = () => {
    programmaticTop = messagesContainerRef?.scrollTop ?? 0;
    programmaticScrollUntil = performance.now() + 100;
  };

  const checkIsAtBottom = () => {
    if (!messagesContainerRef) return true;
    const { scrollTop, scrollHeight, clientHeight } = messagesContainerRef;
    return scrollHeight - scrollTop - clientHeight <= SCROLL_THRESHOLD;
  };

  const handleScroll = () => {
    const window = feed();
    // A pinned bottom scroll is already queued: this event is layout fallout (e.g. a feed swap clamping to 0).
    if (autoScrollFrame !== undefined && autoScrollPinned()) return;
    if (performance.now() < programmaticScrollUntil &&
      (!window || Math.abs((messagesContainerRef?.scrollTop ?? 0) - programmaticTop) < 1)) return;
    const atBottom = checkIsAtBottom();
    setAutoScrollPinned(atBottom && !window?.detached());
    if (!window || !messagesContainerRef) return;
    // Read older messages before the reader arrives at them. In a short window, the end is also near the top.
    if (atBottom && window.hasAfter()) {
      void window.loadAfter();
    } else if (messagesContainerRef.scrollTop <= messagesContainerRef.clientHeight * 2 && window.hasBefore()) {
      void window.loadBefore();
    }
  };

  const handleUserScrollIntent = () => {
    programmaticScrollUntil = 0;
    if (!checkIsAtBottom()) setAutoScrollPinned(false);
  };

  const scrollToBottom = (force = false) => {
    if (!messagesContainerRef) return;
    if (force) setAutoScrollPinned(true);
    if (!(force || autoScrollPinned())) return;
    if (autoScrollFrame !== undefined) cancelAnimationFrame(autoScrollFrame);
    autoScrollFrame = requestAnimationFrame(() => {
      autoScrollFrame = undefined;
      if (!messagesContainerRef) return;
      if (!(force || autoScrollPinned())) return;
      messagesContainerRef.scrollTop = messagesContainerRef.scrollHeight;
      recordProgrammaticScroll();
    });
  };

  // Embedded views (iframes, images, file previews) size after the first scroll and do not emit scroll events.
  onMount(() => {
    const container = messagesContainerRef;
    if (!container || typeof ResizeObserver === "undefined") return;
    const resize = new ResizeObserver((entries) => {
      if (composerZoneRef && entries.some(({ target }) => target === composerZoneRef)) {
        container.style.setProperty("--composer-height", `${composerZoneRef.offsetHeight}px`);
      }
      if (!autoScrollPinned() || feed()?.detached()) return;
      container.scrollTop = container.scrollHeight;
      recordProgrammaticScroll();
    });
    const observe = () => {
      resize.disconnect();
      for (const element of [container, ...container.children]) resize.observe(element);
      if (composerZoneRef) resize.observe(composerZoneRef);
    };
    const children = new MutationObserver(observe);
    observe();
    children.observe(container, { childList: true });
    onCleanup(() => {
      children.disconnect();
      resize.disconnect();
    });
  });

  let feedScrollFrame: number | undefined;
  let flashTimer: ReturnType<typeof setTimeout> | undefined;
  const [flashing, setFlashing] = createSignal<string>();
  function preserveFeedScroll() {
    const container = messagesContainerRef;
    const current = feed();
    if (!container || feedScrollFrame !== undefined) return;
    if (autoScrollPinned() && !current?.detached()) {
      scrollToBottom();
      return;
    }
    const restore = captureFeedScroll(container);
    if (!restore) return;
    feedScrollFrame = requestAnimationFrame(() => {
      feedScrollFrame = undefined;
      if (current !== feed() || container !== messagesContainerRef) return;
      restore();
      recordProgrammaticScroll();
    });
  }
  function cancelFeedScroll() {
    if (feedScrollFrame !== undefined) cancelAnimationFrame(feedScrollFrame);
    feedScrollFrame = undefined;
  }
  function jumpToLatest() {
    const current = feed();
    if (!current) return;
    cancelFeedScroll();
    clearFeedCentering(messagesContainerRef);
    setAutoScrollPinned(true);
    const jump = current.jumpToLatest();
    scrollToBottom(true);
    return jump.then(() => {
      if (current === feed() && autoScrollPinned() && !current.detached()) scrollToBottom();
    });
  }
  const [flashingSubagent, setFlashingSubagent] = createSignal<string | undefined>(undefined, { equals: false });
  let dispatchFlashTimer: ReturnType<typeof setTimeout> | undefined;
  let cancelDispatchJump: (() => void) | undefined;
  let dispatchJumpGeneration = 0;
  createEffect(on(feed, () => {
    setFlashingSubagent(undefined);
    onCleanup(() => {
      clearTimeout(dispatchFlashTimer);
      cancelDispatchJump?.();
      dispatchJumpGeneration += 1;
    });
  }));

  async function jumpToSubagentDispatch(id: string) {
    const current = feed();
    const container = messagesContainerRef;
    if (!current || !container) return;
    cancelDispatchJump?.();
    const generation = ++dispatchJumpGeneration;
    const flash = () => {
      const row = [...container.querySelectorAll<HTMLElement>("[data-subagent-call]")].find((item) => item.dataset.subagentCall === id);
      if (!row || feed() !== current) return false;
      cancelFeedScroll();
      setAutoScrollPinned(false);
      centerFeedElement(container, row);
      recordProgrammaticScroll();
      clearTimeout(dispatchFlashTimer);
      setFlashingSubagent(id);
      dispatchFlashTimer = setTimeout(() => setFlashingSubagent(undefined), 900);
      return true;
    };
    if (flash()) return;
    await jumpToLatest();
    if (feed() !== current || generation !== dispatchJumpGeneration || flash()) return;
    // A settled answer can still be loading its detail after the tail arrives.
    const observer = new MutationObserver(() => { if (flash()) cancel(); });
    const timer = setTimeout(() => cancel(), 2000);
    function cancel() {
      clearTimeout(timer);
      observer.disconnect();
      if (cancelDispatchJump === cancel) cancelDispatchJump = undefined;
    }
    cancelDispatchJump = cancel;
    observer.observe(container, { childList: true, subtree: true });
  }

  async function jumpToSubagentReport(run: SubagentRun) {
    const current = feed();
    if (!current) return;
    const find = () => current.items().find((item) =>
      item.role === "event" && item.kind === "subagent" && item.run === run.id && item.attempt === run.startedAt);
    let report = find();
    if (!report || !messagesContainerRef || !findFeedMessage(messagesContainerRef, report.id)) {
      await jumpToLatest();
      if (current !== feed()) return;
      report = find();
    }
    if (!report) return;
    setAutoScrollPinned(false);
    current.flashMessage(report.id);
  }

  function jumpToRequest(id: string) {
    const current = feed();
    if (!current) return;
    cancelFeedScroll();
    setAutoScrollPinned(false);
    if (current.items().some((item) => item.id === id)) current.flashMessage(id);
    else void current.openAround(id);
  }

  const [messageHash, setMessageHash] = createSignal(location.hash);
  createEffect(() => setMessageHash(location.hash));
  const onHashChange = () => setMessageHash(window.location.hash);
  window.addEventListener("hashchange", onHashChange);
  onCleanup(() => window.removeEventListener("hashchange", onHashChange));
  const anchorId = () => new URLSearchParams(messageHash()?.slice(1)).get("m");
  createEffect(on([feed, anchorId, () => location.state?.feedSearch], ([window, id]) => {
    cancelFeedScroll();
    clearFeedCentering(messagesContainerRef);
    clearTimeout(flashTimer);
    setFlashing(undefined);
    if (!window) return;
    setAutoScrollPinned(!id);
    if (id) void window.openAround(id);
    else void window.openTail();
  }));
  createEffect(on(() => feed()?.flash(), (anchor) => {
    if (!anchor) return;
    clearTimeout(flashTimer);
    setFlashing(undefined);
    cancelFeedScroll();
    const frame = requestAnimationFrame(() => {
      if (!messagesContainerRef || !centerFeedMessage(messagesContainerRef, anchor.id)) return;
      recordProgrammaticScroll();
      setFlashing(anchor.id);
      flashTimer = setTimeout(() => setFlashing(undefined), 1200);
    });
    onCleanup(() => cancelAnimationFrame(frame));
  }));
  createEffect(on(() => feed()?.status(), (status) => {
    if (status !== "not-found") return;
    cancelFeedScroll();
    scrollToBottom(true);
  }));
  onCleanup(() => {
    cancelFeedScroll();
    clearTimeout(flashTimer);
  });

  const canAttachFiles = () =>
    !composerBlocked() &&
    !loading() &&
    !uploadingFiles() &&
    !isStreaming() &&
    !impersonationStatus()?.active;

  const getFileDropError = () => {
    if (isStreaming()) {
      return "Wait for the current response before attaching files.";
    }
    if (uploadingFiles()) {
      return "Wait for the current upload to finish before attaching files.";
    }
    if (loading()) {
      return "Wait for the chat to finish loading before attaching files.";
    }
    return "";
  };

  const resizeTextarea = () => {
    if (!textareaRef || composerBlocked()) return;
    textareaRef.style.height = "auto";
    textareaRef.style.height = `${textareaRef.scrollHeight}px`;
  };
  createEffect(on([composer, composerBlocked], () => queueMicrotask(resizeTextarea), { defer: true }));

  const prefillSuggestion = (prompt: string) => {
    setInput(prompt);
    requestAnimationFrame(() => {
      resizeTextarea();
      textareaRef?.focus();
    });
  };

  const clearPendingFiles = () => composer().files.clearFiles();
  const addPendingFiles = (files: FileList | File[]) => composer().files.attachFiles(files);
  const drop = createFileDrop({
    root: () => chatViewRef,
    ignore: (target) => target instanceof Element && !!target.closest(".chat-side-panel"),
    canAttach: canAttachFiles,
    refusal: getFileDropError,
    onFiles: addPendingFiles,
    onRefusal: setUploadError,
  });


  createEffect(() => {
    const window = feed();
    if (window) {
      window.items();
      if (!window.detached()) {
        window.live();
        scrollToBottom();
      }
      return;
    }
    simpleMessages();
    fullMessages();
    streamingText();
    void streamingBlocks().length;
    streamingFiles();
    activeTools();
    scrollToBottom();
  });

  onCleanup(() => {
    if (autoScrollFrame !== undefined) cancelAnimationFrame(autoScrollFrame);
  });

  const threadSendRetries = new Map<string, { text: string; fileKey?: string; id: string }>();
  async function postThread(
    { agentId, thread, scope }: { agentId: string; thread: string; scope: string },
    text: string,
    files?: { attachments: FileAttachment[]; key: string },
  ) {
    if (threadPosting().has(scope)) return;
    const retry = threadSendRetries.get(scope);
    const retrying = retry?.text === text && retry.fileKey === files?.key;
    const request = retrying ? retry : { text, fileKey: files?.key, id: crypto.randomUUID() };
    setThreadPosting((pending) => new Set([...pending, scope]));
    const selected = currentSession() === scope;
    if (selected) {
      setDurableSendError("");
      jumpToLatest();
    }
    const clearPending = selected ? feed()?.addPendingSend(text, agent()?.queueMode) : undefined;
    const clearPosting = () => setThreadPosting((pending) => new Set([...pending].filter((item) => item !== scope)));
    try {
      const { inTurn } = await sendThreadMessage(agentId, thread, text, request.id, files?.attachments);
      clearPending?.setInTurn(inTurn);
      // The original submission may have reached the feed before its HTTP response was lost.
      if (retrying) clearPending?.();
      threadSendRetries.delete(scope);
      const watch = currentSession() === scope ? feedChat()?.watch : undefined;
      if (watch) watch.refresh(true, clearPosting);
      else clearPosting();
    } catch (error) {
      clearPosting();
      clearPending?.();
      threadSendRetries.set(scope, request);
      if (currentSession() === scope) {
        setDurableSendError(error instanceof Error ? error.message : "Could not send the message.");
        feedChat()?.watch?.refresh(true);
      }
      throw error;
    }
  }

  const sentAnswers = new Set<string>();
  async function postAnswer(answer: ChatAnswer, sentence: string, clientSendId: string) {
    const chat = feedChat()!;
    const thread = threadId();
    const retrying = sentAnswers.has(clientSendId);
    sentAnswers.add(clientSendId);
    const clearPending = chat.feed.addPendingSend(sentence, agent()?.queueMode);
    try {
      const { answered } = await sendAnswer(params.agentId, thread ? `thread:${thread}` : DURABLE_MAIN_SESSION_ID,
        sentence, clientSendId, answer);
      // The original submission may have reached the feed before its HTTP response was lost.
      if (retrying) clearPending();
      chat.feed.recordAnswer(answer.to.message, answered);
      chat.watch?.refresh(true);
    } catch (error) {
      const { status, answered, refusal } = error as { status?: number; answered?: Answered; refusal?: string };
      // A refused send has no echo, so it must not keep the pending message of an equal send.
      clearPending(status !== undefined && status < 500);
      // Another send answered this page first. Its answer shows, and this is no failure.
      // Without a text of the gateway, the block shows its own.
      if (status !== 409 || !answered) throw new Error(refusal ?? "");
      chat.feed.recordAnswer(answer.to.message, answered);
    }
  }

  async function uploadPending(
    currentPendingFiles: readonly PendingFile[],
    { agentId, scope } = { agentId: params.agentId, scope: currentSession() },
    keepFiles = false,
  ) {
    const { files } = composer();
    files.setUploadingFiles(true);
    files.setUploadError("");
    try {
      const attachments = await uploadFiles(currentPendingFiles.map((item) => item.file), agentId);
      const inboundFiles = attachments.map((attachment, index) =>
        attachmentToFileBlock(attachment, currentPendingFiles[index])
      );
      if (!keepFiles) currentPendingFiles.forEach(({ id }) => files.removeFile(id));
      return { attachments, inboundFiles };
    } catch (error) {
      if (currentSession() === scope && composer().files === files) {
        files.setUploadError(error instanceof Error ? error.message : "File upload failed");
      }
      return "failed" as const;
    } finally {
      files.setUploadingFiles(false);
    }
  }

  let submittingDurableDraft = false;
  const handleSend = async () => {
    const main = durableMain();
    const draft = threads.draftActive();
    session.flushFinished();

    if (impersonationStatus()?.active) return;
    const draftText = input();
    const text = draftText.trim();
    if (draft && (draftSending() || threads.busy() || text === "/stop" || text === "/compact")) return;
    const stoppingMain = main && text === "/stop";
    if (!stoppingMain && ((main && submittingDurableDraft) || loading() || uploadingFiles())) return;
    const currentPendingFiles = pendingFiles();
    const hasFiles = currentPendingFiles.length > 0;
    const hasNotes = annotations.notes().length > 0;
    if (!text && !hasFiles && !hasNotes) return;
    if (!stoppingMain && isStreaming() && hasFiles) {
      setUploadError("Wait for the current response before attaching files.");
      return;
    }

    // Treat /stop as an interrupt
    if (text === "/stop") {
      setInput("");
      if (textareaRef) textareaRef.style.height = "auto";
      await handleStop(stoppingMain);
      return;
    }

    if (text === "/compact" && !main) {
      setInput("");
      if (textareaRef) textareaRef.style.height = "auto";
      await session.compact().catch(() => undefined);
      return;
    }

    heroSendTop = heroShown() ? composerZoneRef?.getBoundingClientRect().top : undefined;
    const message = annotations.compose(text);
    const selectedThread = threadId();
    if (selectedThread || draft) {
      const agentId = params.agentId;
      const prefix = sessionPrefix();
      const scope = currentSession();
      const sendingComposer = composer();
      if (threadPosting().has(scope)) return;
      if (draft) setSendingDraft(sendingComposer);
      try {
        const uploaded = hasFiles ? await uploadPending(currentPendingFiles, { agentId, scope }, draft) : undefined;
        if (uploaded === "failed") {
          if (!draft && scope !== currentSession()) currentPendingFiles.forEach(({ id }) => sendingComposer.files.removeFile(id));
          return;
        }
        const files = uploaded && {
          attachments: uploaded.attachments,
          key: JSON.stringify(currentPendingFiles.map(({ file }) => [file.name, file.size, file.lastModified])),
        };
        let target = { agentId, thread: selectedThread!, scope };
        if (draft) {
          if (composers.get(scope) !== sendingComposer || params.agentId !== agentId || !threads.hasDraft()) return;
          const created = await threads.createFromDraft({ agentId, gateway: agent()?.gateway }, (error) => {
            if (scope === currentSession()) setDurableSendError(error);
          });
          if (!created) return;
          target = { agentId, thread: created.id, scope: prefix + "thread:" + created.id };
          if (composers.get(scope) === sendingComposer) composers.delete(scope);
          composers.set(target.scope, sendingComposer);
          currentPendingFiles.forEach(({ id }) => sendingComposer.files.removeFile(id));
          if (params.agentId === agentId) {
            await startTransition(() => {
              if (threads.draftActive()) threads.select(created.id);
            });
            if (params.agentId === agentId) threads.closeDraft();
          }
        }
        if (sendingComposer.text() === draftText) {
          sendingComposer.setText("");
          if (target.scope === currentSession() && textareaRef) textareaRef.style.height = "auto";
        }
        try {
          await postThread(target, message.text || "Attached file(s).", files);
          if (target.scope === currentSession()) message.sent();
        } catch {
          if (!sendingComposer.text()) sendingComposer.setText(draftText);
          if (hasFiles) sendingComposer.files.attachFiles(currentPendingFiles.map(({ file }) => file));
          if (target.scope === currentSession()) resizeTextarea();
        }
      } finally {
        if (draft) setSendingDraft((current) => current === sendingComposer ? undefined : current);
      }
      return;
    }
    if (main) {
      submittingDurableDraft = true;
      setDurableSendError("");
      jumpToLatest();
    }
    const draftScope = main ? currentSession() : undefined;
    const clearPending = main ? feed()?.addPendingSend(message.text || "Attached file(s).", agent()?.queueMode) : undefined;
    let rejected = false;
    const restoreDraft = () => {
      if (draftScope !== currentSession()) return;
      rejected = true;
      setUploadError("");
      if (!input()) {
        setInput(draftText);
        resizeTextarea();
      }
      if (hasFiles) addPendingFiles(currentPendingFiles.map(({ file }) => file));
    };
    try {
      const result = await session.send({
        text: message.text,
        pendingFiles: currentPendingFiles,
        onAdmitted: clearPending?.setInTurn,
        onDurableFailure: main ? (code) => {
          const rejected = code === "send_rejected";
          clearPending?.(rejected);
          if (rejected) restoreDraft();
        } : undefined,
      });
      if (result.kind === "blocked") clearPending?.();
      if (result.kind === "sent" && (!main || draftScope === currentSession())) {
        message.sent();
        if (!rejected && (!main || input() === draftText)) {
          setInput("");
          if (textareaRef) textareaRef.style.height = "auto";
        }
        if (!main) scrollToBottom(true);
      }
    } catch (error) {
      clearPending?.();
      throw error;
    } finally {
      if (main) submittingDurableDraft = false;
    }
  };

  const handlePaste = (e: ClipboardEvent) => {
    const images = Array.from(e.clipboardData?.files ?? []).filter((file) => file.type.startsWith("image/"));
    if (images.length === 0) return;
    e.preventDefault();
    const pasteError = getFileDropError();
    if (pasteError) {
      setUploadError(pasteError);
      return;
    }
    addPendingFiles(images);
  };

  const handleKeyDown = (e: KeyboardEvent) => {
    if (e.isComposing) return;
    if (mentions.picker.keydown(e)) {
      // Escape closes the picker only, not a panel around the chat.
      e.stopPropagation();
      return;
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  const [lockedStopError, setLockedStopError] = createSignal("");
  createEffect(on([currentSession, composerBlocked], ([scope, blocked], previous) => {
    if (previous?.[0] === scope && previous[1] === blocked) return;
    setLockedStopError("");
    if (previous?.[0] === scope && previous[1] && !blocked) setDurableSendError("");
  }));

  const handleStop = async (unbound = false) => {
    if (threads.draftActive()) return;
    const scope = currentSession();
    setLockedStopError("");
    const result = await session.stop(unbound || (!!threadId() && threadPosting().has(scope) && !feed()?.live()));
    if (result.error && scope === currentSession()) {
      if (composerBlocked()) setLockedStopError(result.error);
      else setUploadError(result.error);
    }
    if (result.status === "already_finished") showToast("Run already finished.");
  };

  const startFreshChat = (agentId: string) => panels.close(() => {
    appViews.close();
    annotations.reset();
    session.startNewChat(agentId);
    clearPendingFiles();
    setUploadError("");
    setInput("");
    navigate(`/chat/${encodeURIComponent(agentId)}`);
    requestAnimationFrame(() => textareaRef?.focus());
  });

  let openedDashboard: string | undefined;
  createEffect(() => {
    const id = dashboardFromUrl();
    if (!id) { openedDashboard = undefined; return; }
    const agentId = params.agentId;
    const link = agentId + "\n" + id;
    const mainLink = !explicitSessionId() && searchParams.new !== "1";
    if (openedDashboard === link || ((agentId.includes("@") || mainLink) && agent.loading)) return;
    openedDashboard = link;
    const gateway = chatGateway();
    const open = (title: string) => {
      if (params.agentId !== agentId || openedDashboard !== link) return;
      panels.close(() => {
        if (params.agentId !== agentId || openedDashboard !== link) return;
        if (!agent.error) {
          feedChat()?.subagents.openLog(undefined);
          appViews.openFrame({ kind: "dashboard", id, title, ...(gateway ? { gateway } : {}) });
        }
        setSearchParams({ dashboard: undefined, new: undefined, panel: undefined, tab: undefined }, { replace: true });
      });
    };
    if (mainLink && agent()?.durable === true) {
      // Let the shell resolve before opening the dashboard replaces the URL.
      void getDurableMode().then(({ enabled }) =>
        enabled ? fetchAgentDashboards(agentId, undefined, AbortSignal.timeout(3000)) : [],
      ).then(
        (rows) => open(Array.isArray(rows) ? rows.find((row) => row.id === id)?.title ?? "Dashboard" : "Dashboard"),
        () => open("Dashboard"),
      );
    } else untrack(() => open("Dashboard"));
  });
  const activeDashboardTitle = () => {
    const frame = appViews.frame();
    if (frame) return frame.title === "Dashboard" ? "this dashboard" : frame.title;
    const view = appViews.panel()?.latest.result?.view;
    if (view?.resourceUri === "ui://yoplai/dashboard") return view.title ?? "this dashboard";
  };
  function jumpToMemoryRef(id: string) {
    if (threads.draftActive()) threads.select();
    const query = new URLSearchParams(location.search);
    query.delete("thread");
    const target = location.pathname + (query.size ? `?${query}` : "") + `#m=${encodeURIComponent(id)}`;
    navigate(target, { scroll: false, state: { ...location.state, feedSearch: Date.now() } });
  }


  createEffect(() => {
    const state = location.state;
    if (state?.openPanel !== "settings" || !hasSettings()) return;
    panels.open("settings");
    const remainingState = { ...state };
    delete remainingState.openPanel;
    navigate(`${location.pathname}${location.search}${location.hash}`, { replace: true, scroll: false, state: remainingState });
  });

  let draftMessageUsed = false;
  createEffect(() => {
    const message = location.state?.draftMessage;
    if (!message || draftMessageUsed || composerBlocked() || loading() || !agent()) return;
    draftMessageUsed = true;
    navigate(`${location.pathname}${location.search}`, { replace: true, state: { mainAgentHome: location.state?.mainAgentHome } });
    if (simpleMessages().length || fullMessages().length) return;
    prefillSuggestion(message);
  });

  const agentClosing = () => modeEnabled() && agentExitPhase(params.agentId)?.closing === true;
  const agentName = () => agent()?.name ?? "the agent";
  const mentions = createDirectMentions({
    agentId: createMemo(() => shell() && !conversationsOff() ? params.agentId : undefined),
    gateway: chatGateway, agentName, chat: currentSession,
    text: input, setText: setInput, textarea: () => textareaRef,
    locked: () => composerBlocked() || !!impersonationStatus()?.active || uploadingFiles(),
    onPlaced: () => resizeTextarea(),
  });
  /** The name over each reply of an item page. */
  const replyName = () => itemPage() && (itemPage()!.item.thread?.role ?? agentName());
  /** How the message box speaks of the agent: the role of the item as "the Lead", or else the name. */
  const spokenName = () => {
    const role = itemPage()?.item.thread?.role;
    return role ? `the ${role}` : agentName();
  };
  const replyHead = createMemo(() => itemPage() ? {
    get name() { return replyName()!; },
    avatar: () => <AgentAvatarFill avatar={agent()?.avatar} agentId={params.agentId} class="avatar-img" emojiClass="avatar-emoji" />,
  } : undefined);
  const busyMode = () => agent()?.queueMode ?? (agent()?.durable ? "steer" : "queue");
  const hasDraft = () => !!input().trim() || annotations.notes().length > 0;
  const blockedBusyFiles = () => isStreaming() && pendingFiles().length > 0;
  const busyHint = () => {
    if (blockedBusyFiles()) return "Wait for the current response before attaching files.";
    switch (busyMode()) {
      case "steer": return `${spokenName().replace(/^the /, "The ")} reads this before its next step`;
      case "queue": return `Sends when ${spokenName()} is done`;
      case "interrupt": return `Stops ${spokenName()} and sends this`;
    }
  };
  const agentWorking = () => modeEnabled() ? !!agentActivity(params.agentId)?.running : isStreaming();
  const agentSubtitle = () => agent()?.role?.trim() || agent()?.description;
  const log = () => feedChat()?.subagents.log();
  createEffect(on(panels.active, (active) => {
    if (active) feedChat()?.subagents.openLog(undefined);
  }));
  /** An item page with a panel offers the way from a log back to that panel. */
  const logBack = () => {
    const panel = itemPage() ? panels.panels().find((entry) => entry.id === "item-panel") : undefined;
    return panel && { label: panel.label, run: () => panels.open(panel.id) };
  };
  const homePanel = () => !isPhone() && panels.active()?.homeTab ? panels.active() : undefined;
  const viewsCovered = () => !!(log() || (panels.active() && !homePanel()));
  function openCapturedArtifact(item: AgentArtifact) {
    const open = () => {
      appViews.openCaptured(item);
      setArtifactsHomeSelected(false);
      queueMicrotask(() => chatViewRef?.querySelector<HTMLElement>('.chat-artifact-layer [role="tab"][aria-selected="true"]')?.focus());
    };
    if (isPhone()) panels.close(open);
    else open();
  }
  function openDashboard(row: AgentDashboard) {
    const gateway = dashboards.gateway();
    const open = () => {
      appViews.openFrame({ kind: "dashboard", id: row.id, title: row.title, ...(gateway ? { gateway } : {}) });
      setArtifactsHomeSelected(false);
      queueMicrotask(() => chatViewRef?.querySelector<HTMLElement>('.chat-artifact-layer [role="tab"][aria-selected="true"]')?.focus());
    };
    if (isPhone()) panels.close(open);
    else open();
  }
  function showArtifactInChat(item: AgentArtifact) {
    panels.close(() => {
      if (threads.draftActive()) threads.select();
      navigate(artifactChatHref({ ...item, agentId: params.agentId }), {
        scroll: false, state: { ...location.state, feedSearch: Date.now() },
      });
    });
  }
  const showArtifact = (action: () => void) => panels.close(() => {
    feedChat()?.subagents.openLog(undefined);
    action();
  });
  const userAppViews = {
    ...appViews,
    activeKey: () => viewsCovered() || (homePanel() && artifactsHomeSelected()) ? undefined : appViews.activeKey(),
    beforeUserOpen: showArtifact,
  };
  const backLabel = () => projectId() ? "Back to project" : "Go back";
  /** The threads of this agent are items of the sidebar, so the page has no tabs. */
  const threadsApart = () => shell() && threadsInSidebar(agent()?.gateway);
  // With the threads in the sidebar, the avatars of this page are about Main only, as the row is.
  const shownWorking = () => threadsApart() ? mainWorking(agentActivity(params.agentId)) : agentWorking();
  const shownClosing = () => agentClosing() && !(threadsApart() && agentExitPhase(params.agentId)?.thread);
  createDraftRequest(() => threadsApart() && !agent.loading && agent()?.id === params.agentId && !threads.busy(), threads.startDraft);
  /** The title of the thread or draft on screen, when the header says where it is. */
  const threadCrumb = () => {
    if (!threadsApart()) return undefined;
    if (threads.draftActive()) return "New thread";
    const id = threadId();
    return id ? threads.items().find((thread) => thread.id === id)?.title ?? "Thread" : undefined;
  };
  /** The thread on screen that can be closed from the header. */
  const closable = () => !threadsApart() || threads.draftActive() ? undefined
    : threads.items().find((thread) => thread.id === threadId() && !thread.closed)?.id;
  let toolbarRef!: HTMLDivElement;
  const itemTitle = createMemo(() => itemPage()?.item.title);
  createEffect(() => {
    // While the page is unresolved, the empty name keeps the agent out of the browser tab.
    const title = unresolved() ? "" : itemTitle();
    setChatItemTitle(title);
    if (title !== undefined) document.title = documentTitle({ pathname: location.pathname, brandingName: capabilities.branding?.name, agentName: title });
  });
  onCleanup(() => setChatItemTitle(undefined));
  const itemIcon = () => {
    const found = itemPage()!;
    return iconName(found.extension.types.find(({ id }) => id === found.item.type)?.icon);
  };
  /** The back arrow of the chat of an item opens the list of its type, when there is one. */
  const backFromItem = () => {
    const { extension, item } = itemPage()!;
    const list = extensionLists().find((other) => other.extension === extension.id && other.item.list === item.type);
    return list ? extensionItemHref(list.extension, list.item) : "/";
  };
  const panelButtons = () => <Show when={!isPhone()}>
    <div class="chat-toolbar-tools">
      <PanelButtons host={panels} leading />
      <PanelButtons host={panels} />
    </div>
  </Show>;
  const itemToolbar = () => (
    <div class="chat-toolbar">
      <Show when={isPhone()}>
        <A href={backFromItem()} class="chat-toolbar-button" aria-label="Back"><Icon name="arrow-left" /></A>
      </Show>
      <div class="item-toolbar">
        <ItemTitle icon={itemIcon()} title={itemPage()!.item.title} gateway={itemPage()!.extension.gateway} />
        <Show when={!isPhone() && agent.latest?.name}>{(name) =>
          <span class="item-lead">{itemPage()!.extension.gateway ? "· " : ""}Led by {name()}</span>
        }</Show>
        <Show when={!isPhone() && leadSetting()}>{(setting) =>
          <button type="button" class="item-lead-model" aria-label={`Model & thinking: ${setting().text}`}
            title={setting().text} disabled={!!impersonationStatus()?.active} onClick={openLeadDialog}>
            <span>{setting().text}</span><Icon name="chevron-down" aria-hidden="true" />
          </button>
        }</Show>
      </div>
      {panelButtons()}
      <Show when={isPhone()}>
        <ChatSettingsMenu chatOnly agentId={params.agentId} onPick={startFreshChat}
          triggerRef={(element) => { moreButton = element; }}
          phoneTools={leadSetting() || deviceTools() ? itemMenuItems : undefined} />
        <PanelButtons host={panels} phone />
      </Show>
    </div>
  );
  const deviceTools = () => !!extensionsGateway() || askAccess.links().length > 0;
  const itemMenuItems = (close: () => void) => <>
    <Show when={leadSetting()}>
      <button type="button" role="menuitem" disabled={!!impersonationStatus()?.active}
        onClick={() => { close(); moreButton?.focus(); openLeadDialog(); }}>
        <Icon name="cpu" aria-hidden="true" />Model & thinking
      </button>
    </Show>
    <Show when={deviceTools()}>{deviceMenuItem(close)}</Show>
  </>;
  const deviceMenuItem = (close: () => void) => (
    <button type="button" role="menuitemcheckbox" aria-checked={panels.isOpen("device")}
      onClick={() => { close(); panels.open("device", moreButton); }}>
      <Icon name="laptop" aria-hidden="true" />{DEVICE_ACCESS_LABEL}
    </button>
  );
  const toolbar = () => <Show when={!unresolved()} fallback={<div class="chat-toolbar" />}>
    <Show when={!itemPage()} fallback={itemToolbar()}>{agentToolbar()}</Show>
  </Show>;
  const agentToolbar = () => (
    <div class="chat-toolbar" ref={toolbarRef}>
      <Tooltip label={backLabel()} placement="bottom">
        <A href={projectId() ? `/p/${projectId()}` : "/agents"} class="chat-toolbar-button" aria-label={backLabel()}>
          <Icon name="arrow-left" />
        </A>
      </Tooltip>
      <Show when={threadCrumb()} fallback={<>
      <div class="agent-info">
        <div class="agent-avatar-wrap">
          <div class="agent-avatar">
            <AgentAvatarFill avatar={agent()?.avatar} agentId={params.agentId} class="avatar-img" emojiClass="avatar-emoji"
              label={agent()?.avatar ? agent()?.name : undefined} state={shownWorking() ? "working" : "idle"} />
          </div>
          <Show when={shownWorking() || shownClosing()}>
            <span class="agent-energy" classList={{ closing: shownClosing() }} aria-hidden="true">
              <canvas ref={(canvas) => onCleanup(registerNova(canvas, toolbarRef))} />
            </span>
          </Show>
          <span class="agent-working-sr" role="status">
            {shownWorking() ? `${agent()?.name ?? "Agent"} is working` : ""}
          </span>
        </div>
        <div class="agent-info-text">
          <div class="agent-identity" role="group"
            aria-label={agent()?.gateway ? `${agent()?.name} @${agent()?.gateway}` : agent()?.name}>
            <span class="agent-name" title={agentSubtitle() || undefined}>{agent()?.name ?? "Loading..."}</span>
            <RemoteAgentMark gateway={agent()?.gateway} />
          </div>
          <Show when={!agent()?.gateway && agentSubtitle()}>
            {(subtitle) => <span class="agent-description-inline">{subtitle()}</span>}
          </Show>
        </div>
      </div>
        <Show when={threadsApart()}><HeaderThreadsMenu threads={threads} /></Show>
      </>}>
        <ThreadCrumb href={`/chat/${encodeURIComponent(params.agentId)}`} name={agent()?.name ?? "Agent"}
          gateway={agent()?.gateway} title={threadCrumb()!} leave={() => void threads.select()}
          face={<span class="thread-crumb-face" aria-hidden="true">
            <AgentAvatarFill avatar={agent()?.avatar} agentId={params.agentId} class="avatar-img" emojiClass="avatar-emoji" />
          </span>} />
        <Show when={closable()} keyed>{(id) => <CloseThreadButton thread={{
          id, gateway: agent()?.gateway, agentId: params.agentId!, agentName: agent()?.name ?? "the agent",
        }} />}</Show>
      </Show>
      {panelButtons()}
      <ChatSettingsMenu
        agentId={params.agentId}
        sessionId={session.appSessionId()}
        projectId={projectId()}
        projectName={settled(project)?.name}
        beforePick={panels.close}
        onPick={startFreshChat}
        onNewChat={shell() ? undefined : () => startFreshChat(params.agentId)}
        triggerRef={(element) => { moreButton = element; }}
        phoneTools={isPhone() ? (close) => <>
          <Show when={extensionsGateway() || askAccess.links().length > 0}>
            {deviceMenuItem(close)}
          </Show>
          <Show when={shell()}>
            <button type="button" role="menuitemcheckbox" aria-checked={panels.isOpen("memory")} onClick={() => { close(); panels.toggle("memory", moreButton); }}>
              {memoryRing()}Memory
            </button>
          </Show>
          <Show when={hasSettings()}>
            <button type="button" role="menuitem" onClick={() => { close(); panels.open("settings", moreButton); }}>
              <Icon name="sliders-horizontal" aria-hidden="true" />Agent settings
            </button>
          </Show>
        </> : undefined}
      />
      <Show when={isPhone()}><PanelButtons host={panels} phone /></Show>
    </div>
  );

  const body = () => (
    <div
      ref={chatViewRef}
      class="chat-view"
      onClick={handleCodeCopy}
      classList={{
        "hero-mode": heroShown(),
        "hero-sent": !heroShown(),
      }}
    >
      <div class="chat-main" inert={isPhone() && (viewsCovered() || appViews.tabs().length > 0)}>
      <Show when={shell()}>
        <DurableThreadTabs agentId={params.agentId} threads={threads} inSidebar={threadsApart() || !!itemPage() || unresolved()} />
      </Show>
      <Show when={firstChat.readError()}><p role="status">{configuredPlatformName()} could not check the first turn. {configuredPlatformName()} will try again.</p></Show>
      <ArchivedSessionBanner
        isArchived={isSessionArchived()}
        onRestore={async () => { await session.restoreArchived(); }}
      />

      <ScheduleAlertsBanner agentId={params.agentId} gateway={chatGateway()} />

      <div class="chat-body" role="region" aria-label="Chat transcript">
        <div class="hero-spacer hero-spacer-top" />
        <div class="hero" aria-hidden={linked() || projectTitle() ? !heroShown() : undefined}>
          <div class="hero-avatar">
            <AgentAvatarFill avatar={agent()?.avatar} agentId={params.agentId} class="avatar-img" emojiClass="avatar-emoji"
              label={agent()?.avatar ? agent()?.name : undefined} idleMotion state={shownWorking() ? "working" : "idle"} />
          </div>
          <Show when={projectTitle()} fallback={<h1 class="hero-one-liner">{heroOneLiner()}</h1>}>
            {(title) => <>
              <h1 class="hero-one-liner hero-project-name" classList={{ "hero-project-name-active": projectWelcome() }} title={title()}>{title()}</h1>
              <Show when={projectWelcome()}><p class="hero-project-intro">Let's tackle this project.</p></Show>
            </>}
          </Show>
        </div>

        <div
          class="messages"
          ref={messagesContainerRef}
          onScroll={handleScroll}
          onWheel={(event) => {
            handleUserScrollIntent();
            const current = feed();
            if (!current) return;
            if (event.deltaY < 0 && event.currentTarget.scrollTop <= event.currentTarget.clientHeight * 2) void current.loadBefore();
            if (event.deltaY > 0 && checkIsAtBottom()) void current.loadAfter();
          }}
          onTouchMove={handleUserScrollIntent}
          onKeyDown={(e) => {
            if (
              e.key === "PageUp" ||
              e.key === "PageDown" ||
              e.key === "ArrowUp" ||
              e.key === "ArrowDown" ||
              e.key === "Home" ||
              e.key === "End"
            ) {
              handleUserScrollIntent();
            }
          }}
          classList={{
            "feed-messages": !!feed(),
          }}
        >
          <Show when={!unresolved()} fallback={<div class="feed-notice" role="status">Loading messages…</div>}>
          <Show when={feedChat()} keyed fallback={
            <Show when={!threads.draftActive()}>
              <ChatTranscript agentId={params.agentId} gateway={chatGateway()} gatewayPending={agent.loading} providersLink={providersLink()} session={session} viewMode={viewMode} appViews={userAppViews} onUserMessage={handleViewMessage} />
            </Show>
          }>
            {(chat) => <FeedTranscript agentId={params.agentId} agentName={agent()?.name} mentionAgents={mentions.agents()} gateway={chatGateway()} gatewayPending={agent.loading} providersLink={providersLink()} sessionId={threadId() ? selectedSessionId() : DURABLE_MAIN_SESSION_ID} mode={viewMode()}
              tailFirst drawBlocks controls={!impersonationStatus()?.active && !composerBlocked()} onAnswer={postAnswer} scrollHeld={() => feedScrollFrame !== undefined} feed={chat.feed} details={chat.details} appViews={userAppViews} flashing={flashing()} onUserMessage={handleViewMessage}
              sending={isStreaming()} subagents={chat.subagents} agentRuns={showsConversations() ? { ...chat.agentRuns, askedConversations, open: openRun, openId: () => conversations()?.top()?.run.id, awaitsOk } : { ...chat.agentRuns, askedConversations, awaitsOk }} onShowRequest={jumpToRequest} flashingSubagent={flashingSubagent()} subagentModelName={subagentModelName}
              head={replyHead()} workers={!!itemPage()}
              showUserActions={shell()} onStartThread={shell() && !threadId() && !impersonationStatus()?.active ? threads.start : undefined}
              reopenable={(id) => threads.items().some((thread) => thread.id === id && thread.closed)}
              onReopenThread={shell() && !threadId() && !impersonationStatus()?.active
                ? (id) => void threads.open(id, () => chat.feed.revokeReopen(id)) : undefined}
              threadActionBusy={threads.busy()} />}
          </Show>
          </Show>
          <DeviceApprovalCards
            agentName={agent()?.name ?? "The agent"}
            linked={!!agent()?.gateway}
            items={unresolved() ? [] : session.deviceApprovals().filter(session.isDeviceApprovalShown)}
            connectionLost={session.deviceConnectionLost()}
            onAnswer={session.answerDeviceApproval}
            onChangeAccess={() => panels.open("device", document.activeElement instanceof HTMLElement ? document.activeElement : undefined)}
          />
        </div>

        <div class="composer-zone" ref={composerZoneRef}>
        <Show when={feed()?.detached()}>
          <Button class="ui-button feed-jump" onClick={jumpToLatest}>
            Jump to latest
            <Show when={feed()?.newCount()}>
              {(count) => <span> · {count()} new message{count() === 1 ? "" : "s"}</span>}
            </Show>
          </Button>
        </Show>
        <Show when={!unresolved() && feedChat()?.subagents} keyed>{(chat) =>
          <SubagentRunningStrip chat={chat} workers={!!itemPage()} onShow={(id) => void jumpToSubagentDispatch(id)} />
        }</Show>
        {/* In a chat of an agent of this computer, the oldest waiting request replaces the working line. */}
        <Show when={!unresolved() && !agent()?.gateway && oldestAsk()} fallback={
          <Show when={!unresolved() && feedChat()?.agentRuns} keyed>{(runs) =>
            <AgentsWorkingLine working={runs.working()} agentName={agent()?.name}
              onOpen={showsConversations() ? openRunList : undefined} />
          }</Show>
        }>
          {(item) => <AskReviewLine ask={item().request.ask!}
            avatar={feedChat()?.agentRuns.runs().find((run) => run.agentId === item().request.ask!.asking.id)?.avatar}
            onReview={() => reviewAsk(item().request.approvalId)} />}
        </Show>

      <Show when={annotations.notes().length > 0}>
        <ul class="annotation-notes" aria-label="Dashboard notes">
          <For each={annotations.notes()}>
            {(note, index) => (
              <li class="annotation-chip" title={`${note.page.title} › ${noteTarget(note)}: ${note.note}`}>
                <span class="annotation-chip-number">{index() + 1}</span>
                <Show when={annotationPageCount() > 1}>
                  <span class="annotation-chip-page">{note.page.title}</span>
                </Show>
                <span class="annotation-chip-target">{noteTarget(note)}</span>
                <span class="annotation-chip-note">{note.note}</span>
                <button
                  type="button"
                  class="annotation-chip-remove"
                  aria-label={`Remove note ${index() + 1}`}
                  onClick={() => annotations.remove(note.id)}
                >
                  <Icon name="x" aria-hidden="true" />
                </button>
              </li>
            )}
          </For>
        </ul>
      </Show>

      <Show when={!composerBlocked() && firstChat.failed()}>
        <WarningBox class="desktop-chat-repair" icon="circle-alert" role="alert" actions={
          <div class="desktop-chat-repair-actions">
            <Button size="sm" icon="rotate-cw" onClick={() => void firstChat.retry()}>Try again</Button>
            <Show when={missingModel()}><Button variant="primary" size="sm" onClick={() => navigate(repairModel())}>Fix model access</Button></Show>
          </div>
        }>
          {agentName()} couldn't finish the first turn.
        </WarningBox>
      </Show>
      <Show when={!firstChat.failed() && repair.visible()}>
        <MissingItemsView state={repair} />
      </Show>
      <Show when={!firstChat.failed() && !repair.visible() && missingModel()}>
        <WarningBox class="desktop-chat-repair" icon="circle-alert" role="alert" actions={
          <div class="desktop-chat-repair-actions">
            <Button variant="primary" size="sm" onClick={() => navigate(repairModel())}>Fix model access</Button>
          </div>
        }>
          <strong>{agent()?.model?.model}</strong> isn’t set up on this computer, so {agentName()} can’t reply.
        </WarningBox>
      </Show>

      <Show when={threadExtensionOff()}>{(extension) =>
        <div class="chat-readonly-notice" role="status">
          <span><Icon name="lock" aria-hidden="true" /> {extension().name ?? (extension().id.charAt(0).toUpperCase() + extension().id.slice(1))} is off, so this chat is read-only.</span>
          <div class="chat-readonly-actions">
            <Show when={projectsFeaturesHref()}>{(href) => <A href={href()}>Turn it on in Features</A>}</Show>
            <Show when={isStreaming()}>
              <Button size="sm" onClick={() => void handleStop()} disabled={stopping()} aria-label="Stop agent" aria-busy={stopping()}>
                {stopping() ? "Stopping…" : "Stop"}
              </Button>
            </Show>
          </div>
        </div>
      }</Show>
      <ComposerAttachmentNotices drop={!composerBlocked() && drop.isFileDragActive()}
        error={composerBlocked() ? lockedStopError() : composer().files.uploadError() || durableSendError()} />
      <div class="input-area" style={{ display: composerBlocked() ? "none" : undefined }}>
        <input
          ref={fileInputRef}
          class="file-input"
          type="file"
          accept={FILE_INPUT_ACCEPT}
          multiple
          onChange={(e) => {
            if (composerBlocked() || isStreaming() || impersonationStatus()?.active) return;
            const files = e.currentTarget.files;
            if (!files || files.length === 0) return;
            addPendingFiles(files);
            e.currentTarget.value = "";
          }}
        />
        <ComposerSurface
          files={composer().files}
          attachDisabled={loading() || uploadingFiles() || isStreaming() || impersonationStatus()?.active}
          onAttach={() => fileInputRef?.click()}
          tools={<mentions.Button />}
          actions={<>
          <Show when={!shell() && contextUsage()}>
            {(usage) => <ContextUsageRing inputTokens={usage().inputTokens} maxTokens={usage().maxTokens} />}
          </Show>
          <mentions.Hint />
          <Show when={isStreaming() && hasDraft() && !mentions.hint()}>
            <span class="composer-busy-hint">{busyHint()}</span>
          </Show>
          <Show when={isStreaming()}>
            <Button
              class={`pill-btn stop-btn${stopping() ? " stopping" : ""}${hasDraft() ? " stop-icon" : ""}`}
              disabled={stopping()}
              onClick={() => void handleStop()}
              aria-label="Stop agent"
              aria-busy={stopping()}
            >
              <span class="stop-square" aria-hidden="true" />
              <Show when={!hasDraft()}><span class="stop-btn-label">{stopping() ? "Stopping…" : "Stop"}</span></Show>
            </Button>
          </Show>
          <Show when={!isStreaming() || hasDraft()}>
            <ComposerSend
              label="Send message"
              onClick={handleSend}
              disabled={
                impersonationStatus()?.active ||
                (!hasDraft() && pendingFiles().length === 0) ||
                blockedBusyFiles() ||
                loading() ||
                uploadingFiles() ||
                (threads.draftActive() && (draftSending() || threads.busy())) ||
                compactStatusForCurrentSession()?.state === "running"
              }
            />
          </Show>
          </>}
        >
          <mentions.Menu />
          <textarea
            ref={textareaRef}
            class="input"
            role={mentions.available() ? "combobox" : undefined}
            aria-autocomplete={mentions.available() ? "list" : undefined}
            aria-expanded={mentions.available() ? mentions.picker.open() : undefined}
            aria-controls={mentions.picker.open() ? mentions.picker.listId : undefined}
            aria-activedescendant={mentions.picker.activeId()}
            placeholder={
              impersonationStatus()?.active
                ? "Read-only — exit impersonation to send."
                : unresolved()
                  ? ""
                : shell() && activeDashboardTitle()
                  ? `Message about ${activeDashboardTitle()}…`
                  : isStreaming() && busyMode() === "steer"
                    ? `Add to what ${spokenName()} is doing…`
                    : heroShown() && projectTitle() ? "Message the Lead…" : `Message ${spokenName()}…`
            }
            value={input()}
            disabled={composerBlocked() || impersonationStatus()?.active}
            readOnly={uploadingFiles()}
            onInput={(e) => {
              setInput(e.currentTarget.value);
              resizeTextarea();
              mentions.picker.sync(e.currentTarget);
            }}
            onClick={(e) => mentions.picker.sync(e.currentTarget)}
            onKeyUp={mentions.picker.syncAfterKey}
            onBlur={mentions.picker.close}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            rows={1}
          />
        </ComposerSurface>
        <Show when={impersonationStatus()?.active}>
          <div class="readonly-impersonation-hint">
            Read-only — exit impersonation to send.
          </div>
        </Show>
        </div>

        <div
          class="suggestion-slot"
          style={{ display: composerBlocked() ? "none" : undefined }}
        >
          <Show when={shownSuggestions().length > 0}>
            <SuggestionCards
              suggestions={shownSuggestions()}
              onSelect={prefillSuggestion}
            />
          </Show>
        </div>
        </div>

        <div class="hero-spacer hero-spacer-bottom" />
      </div>

      <Show when={contextWarning()}>
        {(warning) => <div class="context-warning">{warning()}</div>}
      </Show>
      </div>
      <Show when={panels.active() || viewsCovered() || appViews.tabs().length > 0}>
        <ChatSidePanel project={!!projectItem() && panels.isOpen("item-panel")} durableShell={shell()} phoneStage={isPhone()} keepConversation={panels.isOpen("settings")}
          label={log() ? (itemPage() ? "Worker log" : "Subagent log") : undefined}>
          <div class="chat-artifact-layer" hidden={viewsCovered()}>
            <ChatPanelTabs appViews={appViews} agentId={params.agentId} gateway={chatGateway()} gatewayPending={agent.loading}
              sessionId={session.appSessionId()} onUserMessage={handleViewMessage}
              agentName={agentName()} onShowInChat={showArtifactInChat} home={homePanel()} phone={isPhone()} dashboards={shell() ? dashboards : undefined}
              homeSelected={artifactsHomeSelected()} onSelectHome={setArtifactsHomeSelected} onCloseHome={panels.closeFromSurface} />
          </div>
          <Show when={log()} keyed fallback={<Show when={!homePanel()}>
            <Show when={conversations()?.top()} keyed fallback={<PanelSurface host={panels} phone={isPhone()} />}>
              {(entry) => <AgentConversationRun state={conversations()!} entry={entry} mode={viewMode()}
                linkConversation={!agent.loading} linkedChat={!!chatGateway()}
                canStop={!impersonationStatus()?.active} onClose={panels.closeFromSurface} />}
            </Show>
          </Show>}>
            {(run) => <ChatSubagentLog chat={feedChat()!.subagents} run={run} workers={!!itemPage()} back={logBack()} />}
          </Show>
        </ChatSidePanel>
      </Show>

    </div>
  );

  return (
    <DashboardAnnotationsContext.Provider value={annotations}>
      <PageToolbar>
        {/* The shell can show the toolbar while Suspense hides the chat body. */}
        <style>{chatViewStyles}</style>
        {toolbar()}
      </PageToolbar>
      {body()}
      <panels.Dialog />
      <DashboardDialogs state={dashboards} />
      {/* Outside the header, so that it covers the page. */}
      <Show when={leadDialog()?.session === currentSession() && leadDialog()} keyed>{(open) =>
        <Portal><LeadModelDialog {...open} onClose={() => setLeadDialog(undefined)} onSaved={leadSaved} /></Portal>
      }</Show>
    </DashboardAnnotationsContext.Provider>
  );
}
