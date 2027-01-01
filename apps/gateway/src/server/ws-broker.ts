import { teamRunAgent } from "../durable/team-run-owner.js";
import { platformName } from "@mage/shared/branding";
import { STATUS_CODES, type IncomingMessage, type Server } from "node:http";
import { WebSocket, WebSocketServer, type VerifyClientCallbackAsync } from "ws";
import { DURABLE_MAIN_SESSION_ID } from "@mage/shared";
import type {
  AgentStatusChangeEvent,
  AgentStreamEvent,
  SubagentChangedEvent,
  WsAgentRunChangedEvent,
  WsClientMessage,
  WsServerMessage,
} from "@mage/shared";
import { CONFIG_DIR, getAgent, isAgentActive, loadConfig } from "../config/index.js";
import { agentEventBus, runAgent } from "../agents/index.js";
import { getSessionEntry } from "../sessions/index.js";
import { getSession, isLiveSessionHiddenFrom } from "../agents/sessions.js";
import type { ExtensionRuntime } from "../extensions/runtime.js";
import { DurableAttachmentError, durableWebSender, isDurableChatId, isDurableStopCommand, parseDurableWebSend, targetsDurableMain } from "../durable/contract.js";
import type { DurableWeb } from "../durable/web.js";
import { ingressFence } from "../durable-mode/fence.js";
import { durableAgentEligible, durableModeEnabledFor, durableModeFor } from "../durable-mode/resolve.js";
import { onSidebarChanged } from "../extensions/sidebar.js";
import { canUseRooms } from "../rooms/access.js";
import type { RoomStore } from "../rooms/store.js";
import { watchRoomFeed } from "../rooms/watch.js";
import { DEFAULT_FEED_LIMIT, INVALID_FEED_LIMIT, validFeedLimit } from "./feed-query.js";
import { WsFeed } from "./ws-feed.js";
import { normalizeRunRequest } from "./run-request.js";
import { RelayWsBridge } from "../relay/ws.js";
import type { Access, Refusal } from "../remote-access/gate.js";
import { LEGACY_SESSION, type RemoteAccessStore } from "../remote-access/store.js";
import { DEVICE_MAX_MESSAGE_BYTES, getDeviceRegistry, LOCAL_DEVICE_USER } from "../relay/device-registry.js";

type RequestAuthContext =
  import("@mage/extension-multi-user").RequestAuthContext;

type WsRequest = IncomingMessage & {
  authContext?: RequestAuthContext | null;
  access?: Access;
};

const CHAT_PATH = "/ws";
const DEVICE_PATH = "/ws/device";

type Subscription = { agentId: string; sessionKey: string; sessionId?: string };

export type WsBrokerAuthAdapter = {
  isMultiUserEnabled: () => boolean;
  validateWebSocketRequest: (
    request: Request
  ) => Promise<RequestAuthContext | null>;
  canAccessAgent: (
    authContext: RequestAuthContext | null,
    agentId: string
  ) => Promise<boolean>;
  getExtensionRuntime: () => ExtensionRuntime;
  /**
   * False when the credential behind a socket no longer works: a revoked, replaced, expired, disabled, or deleted
   * key. A cookie session always counts as active. The check reads fresh state, so it must stay cheap.
   */
  isAuthContextActive?: (authContext: RequestAuthContext) => boolean;
  recheckFeedSession?: (headers: Headers, auth: RequestAuthContext) => Promise<"active" | "invalid" | "forbidden">;
  /** The request check of Remote access for an upgrade. Undefined where it does not apply. */
  checkUpgrade?: (request: IncomingMessage, pathname: string) => Access | Refusal | undefined;
  /** The sessions of signed-in devices. A socket of an ended session closes at once. */
  deviceSessions?: Pick<RemoteAccessStore, "isActive" | "onSessionsEnded">;
};

/** A socket whose key stops is closed within this time even when it sends nothing. */
const AUTH_RECHECK_MS = 5000;
const CLOSE_CREDENTIAL_INVALID = 1008;

export class WsBroker {
  private readonly durableSends = new WeakMap<WebSocket, Set<string>>();
  private readonly feeds = new Map<WebSocket, WsFeed>();
  private readonly durableSubscriptions = new Map<WebSocket, () => void>();
  private readonly subscriptions = new Map<WebSocket, Subscription>();
  private readonly connectedClients = new Set<WebSocket>();
  private readonly authContexts = new Map<WebSocket, RequestAuthContext>();
  /** Each open device socket, with the check that tells if it may stay open. */
  private readonly deviceSockets = new Map<WebSocket, () => boolean>();
  /** The session of each open socket of a signed-in device. */
  private readonly sessionSockets = new Map<WebSocket, string>();
  private authAdapter: WsBrokerAuthAdapter | undefined;

  constructor(private readonly options: { recheckMs?: number; durableWeb?: DurableWeb; rooms?: RoomStore; feedSendComplete?: () => Promise<void> } = {}) {}
  private readonly statusSubscribers = new Set<WebSocket>();
  /** Counts the subscribe and unsubscribe messages of each page socket. A late authorization checks it. */
  private readonly subscribeGenerations = new Map<WebSocket, number>();
  private readonly relayBridges = new Map<WebSocket, RelayWsBridge>();
  private readonly disposers: Array<() => void> = [];
  private wss: WebSocketServer | null = null;
  private deviceWss: WebSocketServer | null = null;

  attach(server: Server, authAdapter: WsBrokerAuthAdapter): void {
    const verifyClient: VerifyClientCallbackAsync = (info, done) => {
      if (!authAdapter.isMultiUserEnabled()) return done(true);
      const request = new Request("http://localhost/ws", {
        headers: new Headers(
          info.req.headers as Record<string, string>
        ),
      });

      authAdapter
        .validateWebSocketRequest(request)
        .then((authContext) => {
          (info.req as WsRequest).authContext = authContext;
          done(!!authContext, authContext ? undefined : 401);
        })
        .catch(() => done(false, 401));
    };
    // One upgrade handler sends each request to its server, because a server with a `path` option refuses the other path.
    this.wss = new WebSocketServer({ noServer: true, verifyClient });
    this.deviceWss = new WebSocketServer({ noServer: true, verifyClient, maxPayload: DEVICE_MAX_MESSAGE_BYTES });

    const trackSession = (ws: WebSocket, request: WsRequest) => {
      const sessionId = request.authContext?.session.viaLink ? request.authContext.session.id
        : request.access?.class === "device" ? request.access.sessionId
        : request.access?.class === "legacy" ? LEGACY_SESSION : undefined;
      if (sessionId === undefined) return;
      this.sessionSockets.set(ws, sessionId);
      ws.once("close", () => this.sessionSockets.delete(ws));
    };
    const stopSessionEnds = authAdapter.deviceSessions?.onSessionsEnded((ended) => {
      for (const [ws, sessionId] of this.sessionSockets) {
        if (ended.includes(sessionId)) this.closeInvalidCredential(ws);
      }
    });
    if (stopSessionEnds) this.disposers.push(stopSessionEnds);

    this.wss.on("connection", (ws, request) => {
      trackSession(ws, request as WsRequest);
      this.handleConnection(ws, request as WsRequest, authAdapter);
    });
    this.deviceWss.on("connection", (ws, request) => {
      const authContext = (request as WsRequest).authContext;
      const userId = authContext?.user.id ?? LOCAL_DEVICE_USER;
      // A socket without a session is valid only while multi-user is off.
      const isAuthorized = authContext
        ? () => authAdapter.isAuthContextActive?.(authContext) ?? true
        : () => !authAdapter.isMultiUserEnabled();
      // The registry checks this before each call and result. The timer in `attach` closes an idle socket.
      trackSession(ws, request as WsRequest);
      const mayStay = () => isAuthorized() && this.sessionActive(ws);
      this.deviceSockets.set(ws, mayStay);
      ws.once("close", () => this.deviceSockets.delete(ws));
      const hub = this.options.durableWeb?.roomPeers;
      getDeviceRegistry().accept(ws, userId, mayStay, authContext && hub && authAdapter.isMultiUserEnabled()
        ? {
          hub, canAccessAgent: (id) => authAdapter.canAccessAgent(authContext, id),
          canUseRooms: () => canUseRooms(userId, true),
        }
        : undefined);
    });
    server.on("upgrade", (request, socket, head) => {
      // The same rule as the `path` option of ws: the text before the first "?", with no URL parsing.
      const pathname = (request.url ?? "").split("?")[0];
      const target = pathname === CHAT_PATH ? this.wss : pathname === DEVICE_PATH ? this.deviceWss : null;
      const access = authAdapter.checkUpgrade?.(request, pathname);
      if (access && "status" in access) {
        const body = JSON.stringify({ error: access.error });
        socket.end(`HTTP/1.1 ${access.status} ${STATUS_CODES[access.status]}\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n${body}`);
        return;
      }
      (request as WsRequest).access = access;
      if (!target) {
        socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
        return;
      }
      target.handleUpgrade(request, socket, head, (ws) => target.emit("connection", ws, request));
    });
    this.authAdapter = authAdapter;
    const timer = setInterval(() => this.recheckSockets(), this.options.recheckMs ?? AUTH_RECHECK_MS);
    timer.unref();
    this.disposers.push(() => clearInterval(timer));
    this.setupEventBroadcast(authAdapter);
    const unsubscribe = this.options.durableWeb?.onActivity((agentId, owner) => {
      for (const ws of this.statusSubscribers) {
        const principal = this.authContexts.get(ws)?.session.userId ?? (authAdapter.isMultiUserEnabled() ? undefined : "local");
        if (principal === owner) this.send(ws, { type: "agent_activity", agentId });
      }
    });
    if (unsubscribe) this.disposers.push(unsubscribe);
    const offRooms = this.options.rooms?.onEvent((event) => {
      if (event.type === "agentStatus" || event.type === "threadAppended" || event.type === "threadRead" || event.type === "renamed") {
        // A read mark concerns only the person who read.
        this.broadcastRoomActivity(event.roomId, authAdapter.isMultiUserEnabled(), event.type === "threadRead" ? event.userId : undefined);
      }
    });
    if (offRooms) this.disposers.push(offRooms);
    this.disposers.push(onSidebarChanged((only) => {
      for (const ws of this.statusSubscribers) {
        const userId = this.authContexts.get(ws)?.session.userId ?? "local";
        if (only === undefined || only === userId) this.send(ws, { type: "sidebar_changed" });
      }
    }));
    server.once("close", () => this.close());
  }

  /** Closes each socket whose key no longer works, and each socket without a session while multi-user is on. */
  private recheckSockets(): void {
    for (const ws of this.connectedClients) this.socketActive(ws);
    for (const feed of this.feeds.values()) void feed.recheck();
    for (const ws of this.sessionSockets.keys()) {
      if (!this.sessionActive(ws)) this.closeInvalidCredential(ws);
    }
    for (const [ws, isAuthorized] of this.deviceSockets) {
      if (!isAuthorized()) ws.close(CLOSE_CREDENTIAL_INVALID, "Credential no longer valid");
    }
  }

  /**
   * True while a chat socket may stay open: its credential works, or it has no session and multi-user is off. Each call
   * reads the current state and reuses no earlier answer, so a revoked key stops the very next send. A failed check
   * closes the socket.
   */
  private socketActive(ws: WebSocket): boolean {
    const authContext = this.authContexts.get(ws);
    const ok = this.sessionActive(ws) && (authContext
      ? this.authAdapter?.isAuthContextActive?.(authContext) ?? true
      : !this.authAdapter?.isMultiUserEnabled());
    if (!ok) this.closeInvalidCredential(ws);
    return ok;
  }

  private sessionActive(ws: WebSocket): boolean {
    const sessionId = this.sessionSockets.get(ws);
    return sessionId === undefined || (this.authAdapter?.deviceSessions?.isActive(sessionId) ?? false);
  }

  private closeInvalidCredential(ws: WebSocket) {
    this.feeds.get(ws)?.stop();
    ws.close(CLOSE_CREDENTIAL_INVALID, "Credential no longer valid");
  }

  close(): void {
    while (this.disposers.length > 0) {
      this.disposers.pop()?.();
    }
    for (const ws of this.connectedClients) {
      ws.close();
    }
    for (const feed of this.feeds.values()) feed.stop();
    this.subscriptions.clear();
    for (const unsubscribe of this.durableSubscriptions.values()) unsubscribe();
    this.durableSubscriptions.clear();
    this.connectedClients.clear();
    this.authContexts.clear();
    this.deviceSockets.clear();
    this.sessionSockets.clear();
    this.authAdapter = undefined;
    this.statusSubscribers.clear();
    this.wss?.close();
    this.wss = null;
    for (const client of this.deviceWss?.clients ?? []) client.terminate();
    this.deviceWss?.close();
    this.deviceWss = null;
    getDeviceRegistry().closeAll();
  }

  private handleConnection(
    ws: WebSocket,
    request: WsRequest | undefined,
    authAdapter: WsBrokerAuthAdapter
  ): void {
    this.connectedClients.add(ws);
    if (request?.authContext) {
      this.authContexts.set(ws, request.authContext);
    }

    const bridge = new RelayWsBridge(ws, request?.headers, () => {
      this.supersedeSubscribe(ws);
      this.subscriptions.delete(ws);
    }, undefined, undefined, request?.access);
    this.relayBridges.set(ws, bridge);
    ws.on("message", (raw) => {
      // Each client action checks the credential again, so a revoked key stops at the next message.
      if (!this.socketActive(ws)) return;
      void this.handleMessage(ws, raw.toString(), authAdapter, bridge, request);
    });

    ws.on("close", () => {
      this.feeds.get(ws)?.stop();
      this.durableSubscriptions.get(ws)?.();
      this.durableSubscriptions.delete(ws);
      this.subscriptions.delete(ws);
      this.subscribeGenerations.delete(ws);
      this.statusSubscribers.delete(ws);
      this.connectedClients.delete(ws);
      this.authContexts.delete(ws);
      this.relayBridges.get(ws)?.close();
      this.relayBridges.delete(ws);
    });
  }

  private async handleMessage(
    ws: WebSocket,
    raw: string,
    authAdapter: WsBrokerAuthAdapter,
    bridge: RelayWsBridge,
    request: WsRequest | undefined
  ): Promise<void> {
    let msg: WsClientMessage;
    try {
      msg = JSON.parse(raw) as WsClientMessage;
    } catch {
      this.send(ws, { type: "error", message: "Invalid JSON" });
      return;
    }

    if (!msg || typeof msg !== "object") {
      this.send(ws, { type: "error", message: "Invalid message" });
      return;
    }
    const tagged = msg.type === "send" && msg.turnId !== undefined;
    if (!tagged && bridge.handle(raw)) {
      if (msg.type === "subscribeFeed" || msg.type === "subscribeRoomFeed") this.feeds.get(ws)?.stop();
      return;
    }
    const authContext = this.authContexts.get(ws) ?? null;

    if (msg.type === "subscribeFeed" || msg.type === "subscribeRoomFeed") {
      this.feeds.get(ws)?.stop();
      const limit = msg.limit === undefined ? DEFAULT_FEED_LIMIT : msg.limit;
      if (!validFeedLimit(limit)) {
        this.send(ws, { type: "error", message: INVALID_FEED_LIMIT });
        return;
      }

      const userId = authContext?.session.userId;
      const principal = userId ?? "local";
      const headers = new Headers(request?.headers as Record<string, string> | undefined);
      const checkSession = async () => authContext && !authContext.session.id.startsWith("apikey:") && authAdapter.recheckFeedSession
        ? authAdapter.recheckFeedSession(headers, authContext)
        : "active" as const;
      // A thread frame names its room and thread, so a late frame of another feed cannot update or end this one.
      const threadId = msg.type === "subscribeRoomFeed" && typeof msg.threadId === "string" ? msg.threadId : undefined;
      const scope = msg.type === "subscribeRoomFeed" ? { roomId: msg.roomId, ...(threadId !== undefined && { threadId }) } : { agentId: msg.agentId };
      const feed = new WsFeed(ws, scope, () => this.socketActive(ws), checkSession,
        () => this.closeInvalidCredential(ws), () => this.feeds.delete(ws), this.options.feedSendComplete);
      this.feeds.set(ws, feed);

      if (msg.type === "subscribeRoomFeed") {
        const { rooms } = this.options;
        const { roomId } = msg;
        // Only a member learns that a thread is missing. An outsider gets the room answer.
        let missing = "Room not found";
        void feed.start(async () => {
          if (!rooms || typeof roomId !== "string" || !canUseRooms(userId, authAdapter.isMultiUserEnabled()) || !await rooms.resolve(roomId, principal)) return;
          if (msg.threadId !== undefined && (threadId === undefined || !rooms.thread(roomId, threadId))) {
            missing = "Thread not found";
            return;
          }
          return {
            mayRead: async () => canUseRooms(userId, authAdapter.isMultiUserEnabled()) && rooms.mayAccess(roomId, principal),
            watch: (signal, publish, forbid) => watchRoomFeed(rooms, roomId, threadId, principal, limit, signal, publish, forbid),
          };
        }, () => missing);
      } else {
        const agent = typeof msg.agentId === "string" ? getAgent(msg.agentId) : undefined;
        const { durableWeb } = this.options;
        void feed.start(async () => {
          if (!agent || !durableWeb || !await durableModeFor(userId, agent)) return;
          const host = await durableWeb.host(agent);
          return {
            mayRead: () => host.mayReadFeed(principal, principal),
            watch: (signal, publish) => host.watchFeed(principal, principal, limit, signal, publish),
          };
        }, "Agent not found");
      }
      return;
    }

    if (msg.type === "unsubscribeFeed") {
      this.feeds.get(ws)?.stop();
      return;
    }

    if (msg.type === "subscribe") {
      const generation = this.supersedeSubscribe(ws);
      await this.subscribeToSession(ws, msg, authContext, authAdapter, generation);
      return;
    }

    if (msg.type === "unsubscribe") {
      this.supersedeSubscribe(ws);
      this.subscriptions.delete(ws);
      return;
    }

    if (msg.type === "subscribeStatus") {
      this.statusSubscribers.add(ws);
      return;
    }

    if (msg.type === "unsubscribeStatus") {
      this.statusSubscribers.delete(ws);
      return;
    }

    if (msg.type === "send") {
      await this.handleSend(ws, msg, authContext, authAdapter, request);
      return;
    }

    this.send(ws, { type: "error", message: "Unknown message type" });
  }

  private supersedeSubscribe(ws: WebSocket): number {
    this.durableSubscriptions.get(ws)?.();
    this.durableSubscriptions.delete(ws);
    const generation = (this.subscribeGenerations.get(ws) ?? 0) + 1;
    this.subscribeGenerations.set(ws, generation);
    return generation;
  }

  private async subscribeToSession(
    ws: WebSocket,
    msg: Extract<WsClientMessage, { type: "subscribe" }>,
    authContext: RequestAuthContext | null,
    authAdapter: WsBrokerAuthAdapter,
    generation: number
  ): Promise<void> {
    const agent = getAgent(msg.agentId);
    if (!agent || !isAgentActive(msg.agentId)) {
      this.send(ws, { type: "error", message: "Agent not found" });
      return;
    }
    if (!(await authAdapter.canAccessAgent(authContext, msg.agentId))) {
      this.send(ws, { type: "error", message: "Forbidden" });
      return;
    }
    const userId = authContext?.session.userId;
    try {
      if (this.options.durableWeb && targetsDurableMain(true, msg.sessionId) && await durableModeFor(userId, agent)) {
        if (this.subscribeGenerations.get(ws) !== generation) return;
        this.subscriptions.delete(ws);
        const host = await this.options.durableWeb.host(agent);
        const unsubscribe = await host.subscribe(userId ?? "local", (event) => {
          if (this.subscribeGenerations.get(ws) === generation) this.send(ws, event);
        });
        if (this.subscribeGenerations.get(ws) !== generation) unsubscribe();
        else this.durableSubscriptions.set(ws, unsubscribe);
        return;
      }
    } catch {
      if (this.subscribeGenerations.get(ws) === generation) {
        this.send(ws, { type: "error", message: "Could not subscribe to Durable Main." });
      }
      return;
    }
    const entry = msg.sessionId
      ? null
      : await getSessionEntry(msg.agentId, msg.sessionKey, userId);
    if (this.subscribeGenerations.get(ws) !== generation) return;
    const sessionId = msg.sessionId ?? entry?.sessionId;
    const session = sessionId ? getSession(msg.agentId, sessionId) : undefined;
    if (session?.isStreaming && isLiveSessionHiddenFrom(session.storageOwnerId, userId)) {
      this.send(ws, { type: "error", message: "Session not found" });
      return;
    }

    this.subscriptions.set(ws, {
      agentId: msg.agentId,
      sessionKey: msg.sessionKey,
      sessionId: msg.sessionId,
    });

    if (!sessionId || !session?.isStreaming) return;
    const turn = session.currentTurn;
    if (!turn) return;
    this.send(ws, {
      type: "active_turn",
      agentId: msg.agentId,
      sessionId,
      userText: turn.userFlushed ? null : turn.userText,
      userTimestamp: turn.userTimestamp,
      startedAt: turn.startTimestamp,
      thinking: turn.thinkingText,
      text: turn.assistantText,
      toolCalls: turn.toolCalls.map((tc) => ({
        id: tc.id,
        parentToolCallId: tc.parentToolCallId,
        name: tc.name,
        arguments: tc.args,
        status: tc.status,
        view: tc.view,
      })),
      toolResults: turn.toolResults,
    });
  }

  private async handleSend(
    ws: WebSocket,
    msg: Extract<WsClientMessage, { type: "send" }>,
    authContext: RequestAuthContext | null,
    authAdapter: WsBrokerAuthAdapter,
    request?: WsRequest
  ): Promise<void> {
    if (authContext?.impersonator) {
      this.send(ws, {
        type: "error",
        code: "read_only_impersonation",
        message: "read_only_impersonation",
      });
      return;
    }

    // A send can wait here while multi-user turns on. A socket without a session then starts nothing.
    const refused = () => !authContext && authAdapter.isMultiUserEnabled();
    const tagged = msg.turnId !== undefined;
    let terminalEventSent = false;
    let finish: (() => void) | undefined;
    let queued = false;
    const failed = () => `${platformName(loadConfig().branding)} could not complete the turn.`;
    // The fence section ends when the send is admitted (Durable) or handed to the old runner, not when the turn ends.
    let release = () => {};
    const rejectSend = (message: string) => this.send(ws, { type: "error", code: "send_rejected", message, userMessage: message });
    try {
      const agent = getAgent(msg.agentId);
      const userId = authContext?.session.userId;
      const stop = isDurableStopCommand(msg.message);
      const mayTargetMain = (stop || msg.clientSendId !== undefined) && targetsDurableMain(!!this.options.durableWeb, msg.sessionId);
      // An unavailable agent cannot be used to resolve the caller's Main preference.
      const refuse = async (message: string, code?: string) => {
        if (mayTargetMain && (msg.sessionId === DURABLE_MAIN_SESSION_ID ||
          ((!agent?.sandbox?.enabled || durableAgentEligible(agent)) && await durableModeEnabledFor(userId)))) {
          rejectSend(message);
        } else {
          this.send(ws, { type: "error", ...(code && { code }), message });
        }
      };
      const allowTurnId = tagged && request !== undefined && (await import("../desktop/guard.js")).desktopSocketAllowed(
        request, authAdapter.isMultiUserEnabled(), () => loadConfig().ui?.port ?? 3000
      );
      if (tagged && !allowTurnId) {
        await refuse("Only desktop chat accepts a turn ID.", "invalid_turn");
        return;
      }

      if (!agent || !isAgentActive(msg.agentId)) {
        await refuse("Agent not found");
        return;
      }
      if (!(await authAdapter.canAccessAgent(authContext, msg.agentId))) {
        await refuse("Forbidden");
        return;
      }

      release = await ingressFence.enter(userId ?? "local");
      if (refused()) return;
      // A Durable chat is read-only while the setting is off. It must never run as a legacy session.
      if (isDurableChatId(msg.sessionId) && !await durableModeFor(userId, agent)) {
        rejectSend("This Durable chat is read-only.");
        return;
      }
      if (this.options.durableWeb && mayTargetMain && await durableModeFor(userId, agent)) {
        const parsed = parseDurableWebSend(msg);
        if (!parsed.ok) {
          rejectSend(parsed.error);
          return;
        }
        if ("stop" in parsed) {
          const host = await this.options.durableWeb.host(agent);
          if (refused()) return;
          const result = await host.stop(userId ?? "local");
          if ("forbidden" in result) rejectSend("Forbidden");
          else this.send(ws, { type: "done", meta: { durationMs: 0, stopStatus: result.status } });
          return;
        }
        const key = agent.id + ":" + parsed.input.clientSendId;
        const pending = this.durableSends.get(ws) ?? new Set<string>();
        if (pending.has(key)) return;
        pending.add(key);
        this.durableSends.set(ws, pending);
        try {
          const host = await this.options.durableWeb.host(agent);
          const token = "deviceTurnToken" in msg ? msg.deviceTurnToken : undefined;
          const deviceTurnToken = typeof token === "string" && token.length <= 200 ? token : undefined;
          if (refused()) return;
          await host.submitWeb(durableWebSender(authContext), parsed.input, (event) => {
            if (event.type === "error" || event.type === "done") terminalEventSent = true;
            this.send(ws, event);
          }, deviceTurnToken, (inTurn) => {
            release();
            this.send(ws, { type: "admitted", ...(inTurn && { inTurn }) });
          });
        } finally {
          pending.delete(key);
        }
        return;
      }

      const normalized = await normalizeRunRequest({
        agent,
        input: msg,
        authContext,
        extensionRuntime: authAdapter.getExtensionRuntime(),
        source: "web",
        onEvent: (event) => {
          if (event.type === "error" || (event.type === "done" && (!tagged || !event.meta?.queued))) {
            terminalEventSent = true;
            finish?.();
          }
          this.send(ws, tagged && event.type === "error" ? { ...event, message: event.userMessage ?? failed() } : event);
        },
        defaultSessionId: "default",
        allowTurnId,
      });
      if (normalized.type === "validation_error") {
        this.send(ws, { type: "error", ...(tagged ? { code: "invalid_turn", userMessage: normalized.message } : {}), message: normalized.message });
        return;
      }
      if (normalized.type === "immediate") {
        for (const event of normalized.events) this.send(ws, event);
        return;
      }

      const { turnId, sessionId } = normalized.params;
      if (turnId && sessionId) {
        const { claimDesktopTurn } = await import("../desktop/turns.js");
        finish = await claimDesktopTurn(CONFIG_DIR, agent.id, sessionId, turnId);
        if (!finish) {
          this.send(ws, { type: "turn_exists" });
          return;
        }
        normalized.params.onDeferredResult = finish;
      }
      release();
      if (refused()) return;
      const result = await runAgent(normalized.params);
      queued = result?.meta.queued === true;
    } catch (err) {
      if (terminalEventSent) return;
      if (err instanceof DurableAttachmentError) {
        rejectSend(err.message);
        return;
      }
      this.send(ws, {
        type: "error",
        message: tagged ? failed() : err instanceof Error ? err.message : String(err),
      });
    } finally {
      release();
      if (!queued) finish?.();
    }
  }

  private setupEventBroadcast(authAdapter: WsBrokerAuthAdapter): void {
    this.disposers.push(
      agentEventBus.onStreamEvent((event) => {
        void this.broadcastStreamEvent(event);
      })
    );
    this.disposers.push(
      agentEventBus.onStatusChange((event) => {
        void this.broadcastStatusEvent(event, authAdapter);
      })
    );
    this.disposers.push(
      agentEventBus.onAgentChanged((event) => {
        for (const ws of this.connectedClients) this.send(ws, event);
      })
    );
    const onSubagentChanged = (event: SubagentChangedEvent) => {
      for (const ws of this.connectedClients) {
        if (authAdapter.isMultiUserEnabled() && (!event.owner || this.authContexts.get(ws)?.session.userId !== event.owner)) continue;
        this.send(ws, event);
      }
      // A start or an end of a worker changes the working sign and the number of workers of its thread, also without a
      // report to the agent. A progress report changes neither.
      if (event.agentId && (event.started || (event.status !== "starting" && event.status !== "running"))) {
        this.options.durableWeb?.activityChanged(event.agentId, event.owner ?? "local");
      }
    };
    agentEventBus.on("subagent.changed", onSubagentChanged);
    this.disposers.push(() =>
      agentEventBus.off("subagent.changed", onSubagentChanged)
    );
    const onAgentRunChanged = (changed: WsAgentRunChangedEvent & { askedAgent?: string; canRead?: (userId: string) => boolean }) => {
      const { askedAgent, canRead, ...event } = changed;
      const teamAgent = event.owner === undefined ? undefined : teamRunAgent(event.owner);
      for (const ws of this.connectedClients) {
        const userId = this.authContexts.get(ws)?.session.userId;
        if (teamAgent !== undefined) {
          // Only the viewers who can read the team run and use the asked agent. The wire event names no owner.
          if (userId) {
            void import("../extensions/runtime.js").then(async ({ userMayReadTeamRuns }) =>
              await userMayReadTeamRuns(teamAgent, userId) && await userMayReadTeamRuns(askedAgent ?? teamAgent, userId))
              .then((may) => { if (may) this.send(ws, { ...event, owner: userId }); });
          }
          continue;
        }
        if (authAdapter.isMultiUserEnabled() && (canRead ? !userId || !canRead(userId) : !event.owner || userId !== event.owner)) continue;
        this.send(ws, event);
      }
    };
    agentEventBus.on("agent_run.changed", onAgentRunChanged);
    this.disposers.push(() =>
      agentEventBus.off("agent_run.changed", onAgentRunChanged)
    );
    const onOrchestratorEvent = (event: unknown) => {
      for (const ws of this.connectedClients) {
        this.send(ws, event as WsServerMessage);
      }
    };
    for (const eventName of [
      "orchestrator.run.claimed",
      "orchestrator.run.finished",
      "orchestrator.run.needs_human",
      "orchestrator.run.event",
      "orchestrator.workflow.changed",
    ]) {
      agentEventBus.on(eventName, onOrchestratorEvent);
      this.disposers.push(() =>
        agentEventBus.off(eventName, onOrchestratorEvent)
      );
    }
  }

  private async broadcastStreamEvent(
    event: AgentStreamEvent
  ): Promise<void> {
    // Keep the owner at emission time when a session key lookup delays delivery.
    const ownerId = getSession(event.agentId, event.sessionId)?.storageOwnerId;
    for (const [ws, sub] of this.subscriptions) {
      if (sub.agentId !== event.agentId) continue;
      const userId = this.authContexts.get(ws)?.session.userId;
      if (isLiveSessionHiddenFrom(ownerId, userId)) continue;

      const sessionId = sub.sessionId ?? (await getSessionEntry(
        sub.agentId,
        sub.sessionKey,
        userId
      ))?.sessionId;
      if (sessionId !== event.sessionId) continue;

      const { agentId, sessionId: eventSessionId, ...streamEvent } = event;
      this.send(ws, streamEvent);
      // Send history_updated after terminal events so subscribers reload state.
      // Errors are terminal too: clients need to reconcile after a failed run.
      if (event.type === "done" || event.type === "error") {
        this.send(ws, { type: "history_updated", agentId, sessionId: eventSessionId });
      }
    }
  }

  private async broadcastStatusEvent(
    event: AgentStatusChangeEvent,
    authAdapter: WsBrokerAuthAdapter
  ): Promise<void> {
    const agentStatus = {
      type: "status" as const,
      agentId: event.agentId,
      status: event.status,
    };
    const sessionStatus = {
      ...agentStatus,
      sessionId: event.sessionId,
      sessionStatus: event.sessionStatus,
      ...(event.completion ? { completion: event.completion } : {}),
    };
    const access = await Promise.all(
      [...this.statusSubscribers].map(async (ws) => ({
        ws,
        allowed: await authAdapter.canAccessAgent(
          this.authContexts.get(ws) ?? null,
          event.agentId
        ),
      }))
    );
    for (const { ws, allowed } of access) {
      if (!allowed) continue;
      const userId = this.authContexts.get(ws)?.session.userId;
      this.send(ws, isLiveSessionHiddenFrom(event.ownerId, userId) ? agentStatus : sessionStatus);
    }
  }

  /** The frame names no room, so a linked gateway passes it through its relay bridge. */
  private broadcastRoomActivity(roomId: string, multiUser: boolean, only?: string): void {
    const { rooms } = this.options;
    // The host gateway lists a mirror room and pushes its changes.
    if (!rooms || rooms.room(roomId)?.hostPeer) return;
    for (const ws of this.statusSubscribers) {
      const userId = this.authContexts.get(ws)?.session.userId;
      if ((only === undefined || only === (userId ?? "local")) && canUseRooms(userId, multiUser) &&
          rooms.mayAccess(roomId, userId ?? "local")) {
        this.send(ws, { type: "room_activity" });
      }
    }
  }

  private send(ws: WebSocket, event: WsServerMessage): void {
    if (ws.readyState === WebSocket.OPEN && this.socketActive(ws)) {
      ws.send(JSON.stringify(event));
    }
  }
}
