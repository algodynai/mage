import type {
  CapabilitiesResponse as SharedCapabilitiesResponse,
  ContextEstimate,
  ContentBlock,
  FileAttachment,
  FileBlock,
  FullHistoryMessage,
  ImageAttachment,
  ModelMeta,
  ModelSource,
  ModelUsage,
  SdkId,
  SimpleHistoryMessage,
  StreamEvent,
  SubagentLogEvent as SharedSubagentLogEvent,
  SubagentRun,
  TextBlock,
  ThinkingBlock,
  ToolCallBlock,
  WebCompletion,
} from "@mage/shared/types";
export type {
  ContextEstimate,
  ContentBlock,
  FileAttachment,
  FileBlock,
  FullHistoryMessage,
  ImageAttachment,
  ModelMeta,
  ModelUsage,
  SdkId,
  SimpleHistoryMessage,
  StreamEvent,
  TextBlock,
  ThinkingBlock,
  ToolCallBlock,
};

export type QueueMode = "steer" | "queue" | "interrupt";

// Upload response from /api/media/upload
export type UploadResponse = {
  path: string;
  filename: string;
  mimeType: string;
  size: number;
};

export type CapabilitiesResponse = SharedCapabilitiesResponse;

export type Agent = {
  id: string;
  name: string;
  description?: string;
  role?: string;
  avatar?: string;
  sdk?: SdkId; // default "pi"
  runtimeName?: string;
  model?: {
    provider: string;
    model: string;
    source?: ModelSource;
  };
  workspace?: string;
  authMode?: "oauth" | "api_key" | "proxy";
  queueMode?: QueueMode; // Effective gateway mode (defaults to "steer" in Durable and "queue" otherwise).
  durable?: boolean;
  canDelete?: boolean;
  /** The sidebar has no row for this agent, and it does not light the dot on Chats. */
  hiddenFromSidebar?: boolean;
  isDefaultProjectManager?: boolean;
  /** Name of the linked remote gateway that hosts this agent. Absent for a local agent. */
  gateway?: string;
};

export type Message = {
  id: string;
  role: "user" | "assistant";
  content: string;
  files?: FileBlock[];
  meta?: ModelMeta;
  timestamp: number;
};

export type SessionSummary = {
  agentId: string;
  sessionId: string;
  createdAt: number;
  lastActivity: number;
  messageCount: number;
  firstUserMessage: string;
  title?: string;
  pinned: number | null;
  archived: number | null;
  projectId?: string | null;
  avatar?: string;
  isMain: boolean;
  /** A Durable chat listed after a rollback: shown without a composer. */
  readOnly?: true;
  lastWebCompletion?: WebCompletion;
};

export type SessionSearchResult = SessionSummary & {
  match: "title" | "content";
  snippet?: string;
  legacy?: boolean;
  messageIndex?: number;
};

// History view mode
export type HistoryViewMode = "simple" | "full";

export type FullToolResultMessage = Extract<
  FullHistoryMessage,
  { role: "toolResult" }
>;

// Active tool call during streaming
export type ActiveToolCall = {
  id: string;
  toolName: string;
  status: "running" | "done" | "error";
};

export type RuntimeSubagentListResponse = {
  items: SubagentRun[];
};

export type SubagentLogEvent = SharedSubagentLogEvent;

export type SubagentLogsResponse = {
  cursor: number;
  events: SubagentLogEvent[];
  latestUsage?: ModelUsage;
  latestContextEstimate?: ContextEstimate;
};
