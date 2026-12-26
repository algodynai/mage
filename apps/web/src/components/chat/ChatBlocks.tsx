import { Activity, type ActivityStep } from "./Activity";
import { tagMentions, type MentionAgent } from "./mention-tags";
import { Icon } from "../ui/Icon";
import { createSignal, createEffect, createContext, createRenderEffect, useContext, For, Show, on, Switch, Match } from "solid-js";
import type { FullToolResultMessage, ContentBlock, FileBlock, ModelMeta } from "../../api/types";
import type { CompactStatus } from "./createChatSession";
import { formatTimestamp } from "../../lib/format";
import { extractBlockText } from "../../lib/history";
import { renderMarkdownBlocks, renderMarkdownCached, type MarkdownBlock } from "../../lib/markdown";
import { formatFileSize, getFileIcon } from "../../lib/attachments";
import { McpAppView } from "./McpAppView";
import { CapturedFrameView } from "./FrameView";
import { appsAvailable } from "../../lib/capabilities";
import { groupActivityItems } from "../../lib/chat-activity";
import type { AppViews } from "./appViews";
import { Viewer } from "../viewer/Viewer";
import { isExtensionFrameView } from "./chat-history";

export const ChatReadOnlyContext = createContext(false);

export function CompactionSummary(props: { text: string; timestamp: number }) {
  return (
    <div class="message compaction-summary">
      <details>
        <summary>Compaction summary</summary>
        <AssistantText class="content compaction-summary-text markdown-content" text={props.text} />
      </details>
      <div class="message-time">{formatTimestamp(props.timestamp)}</div>
    </div>
  );
}


export function CompactStatusView(props: { status: CompactStatus | undefined }) {
  return (
    <Show when={props.status}>
      {(status) => (
        <div class={`message compact-status ${status().state}`}>
          <div class="content">{status().text}</div>
        </div>
      )}
    </Show>
  );
}

function getToolResultText(result?: FullToolResultMessage): string {
  return (result?.content ?? [])
    .filter((b) => b.type === "text")
    .map((b) => extractBlockText((b as { text: unknown }).text))
    .join("\n");
}

export function McpAppToolRow(props: { agentId: string; gateway?: string; gatewayPending?: boolean; sessionId?: string | null; toolCallId: string; name: string; arguments?: unknown; result?: FullToolResultMessage; appViews: AppViews; onUserMessage?: (viewKey: string, text: string) => Promise<void> }) {
  if (useContext(ChatReadOnlyContext)) return <div class="mcp-app-tool-row"><Show when={getToolResultText(props.result)}><pre class="tool-code">{getToolResultText(props.result)}</pre></Show><p>Interactive view not available in a shared chat</p></div>;
  const view = () => props.appViews.viewOf(props.toolCallId);
  const file = () => {
    const current = view();
    return current ? props.appViews.shownFileOf(current.key) ?? current.latest.result?.view?.file : undefined;
  };
  const role = () => props.appViews.roleOf(props.toolCallId);
  const captured = () => !!view()?.calls.find((call) => call.id === props.toolCallId)?.result?.view;
  const dashboard = () => view()?.latest.result?.view?.resourceUri === "ui://yoplai/dashboard";
  const extensionFrame = () => isExtensionFrameView(view()?.latest.result?.view);
  const settled = () => !!props.result || captured();
  const inPanel = () => props.appViews.activeKey() === view()?.key;
  const hasTab = () => { const key = view()?.key; return !!key && props.appViews.isTab(key); };
  const title = () => {
    const latest = view()?.latest.result?.view;
    return latest?.title ?? latest?.file?.title ?? latest?.file?.filename ?? file()?.title ?? file()?.filename ?? (dashboard() ? "Dashboard" : latest?.server ?? "View");
  };
  const beforeUserOpen = (open: () => void) => props.appViews.beforeUserOpen ? props.appViews.beforeUserOpen(open) : open();
  function reveal() {
    const current = view();
    if (!current) return;
    const focus = (target: HTMLElement | null) => {
      target?.scrollIntoView({ block: "nearest", behavior: "smooth" });
      target?.focus();
    };
    if (props.appViews.isTab(current.key)) beforeUserOpen(() => {
      if (!props.appViews.isTab(current.key)) return;
      props.appViews.activate(current.key);
      focus(document.querySelector<HTMLElement>(".chat-side-panel"));
    });
    else focus(document.getElementById(`mcp-app-${current.host.id}`));
  }
  function expand() {
    const key = view()?.key;
    if (key) beforeUserOpen(() => props.appViews.open(key));
  }
  function beforeUserModeChange(change: () => void) {
    const key = view()?.key;
    if (key) beforeUserOpen(() => { if (view()?.key === key) change(); });
  }
  return <div class="mcp-app-tool-row" id={`mcp-app-${props.toolCallId}`} tabIndex={-1}>
    <Switch fallback={<p role="status">Loading view…</p>}>
      <Match when={(props.name === "dashboard_create" || props.name === "dashboard_update") && settled() && !captured()}>
        <pre class="tool-code">{getToolResultText(props.result)}</pre>
      </Match>
      <Match when={role() === "panel-card"}>
        <button type="button" class="mcp-app-panel-card" onClick={reveal}>
          <Show when={file()}><span class="file-icon" aria-hidden="true">{getFileIcon(file()!.mimeType)}</span></Show>
          <Show when={dashboard()}><Icon name="columns-2" aria-hidden="true" /></Show>
          <span>{title()} · {inPanel() ? "shown in the side panel" : "open in a side panel tab"}</span>
        </button>
      </Match>
      <Match when={role() === "link" && (!settled() || captured())}>
        <Show when={settled()} fallback={<p role="status">Updating view…</p>}>
          <button type="button" class="mcp-app-updated" disabled={inPanel()} onClick={reveal}><Icon name="eye" aria-hidden="true" />{title()} updated. {inPanel() ? "Displayed in side panel" : hasTab() ? "Show in side panel" : "Click to see it"}</button>
        </Show>
      </Match>
      <Match when={(dashboard() || extensionFrame()) && captured() && !!props.sessionId}>
        <CapturedFrameView kind={extensionFrame() ? "extension" : "dashboard"} agentId={props.agentId} gateway={props.gateway} gatewayPending={props.gatewayPending} sessionId={props.sessionId!} callId={() => view()!.latest.id} startCallId={props.appViews.shownCallOf(view()!.key)} onShown={(callId) => { const key = view()?.key; if (key) props.appViews.reportShown(key, callId); }} mode="inline" onExpand={expand} />
      </Match>
      <Match when={settled() && appsAvailable() !== undefined && (appsAvailable() === false || !captured() || props.sessionId !== undefined)}>
        <Show when={captured() && appsAvailable() === true && !!props.sessionId}
          fallback={<><pre class="tool-code">{getToolResultText(props.result)}</pre><p role="status">View unavailable</p></>}>
          <McpAppView agentId={props.agentId} sessionId={props.sessionId!} viewKey={view()!.key} callId={() => view()!.latest.id} text={view()?.latest.text ?? getToolResultText(props.result)} mode="inline" startCallId={props.appViews.shownCallOf(view()!.key)} fileOf={props.appViews.fileOf} onShown={(callId) => { const key = view()?.key; if (key) props.appViews.reportShown(key, callId); }} beforeUserModeChange={beforeUserModeChange} onDisplayMode={(mode) => {
            const key = view()?.key;
            if (mode === "fullscreen" && key) props.appViews.open(key);
          }} onUserMessage={props.onUserMessage ? (text) => props.onUserMessage!(view()!.key, text) : undefined} />
        </Show>
      </Match>
    </Switch>
  </div>;
}

export type ActivityItem =
  | {
      type: "thinking";
      content: string;
      startedAt?: number;
      endedAt?: number;
      active?: boolean;
    }
  | {
      type: "tool";
      id?: string;
      parentToolCallId?: string;
      name: string;
      arguments?: unknown;
      result?: FullToolResultMessage;
      status?: "running" | "done" | "error";
      /** When the tool was called (epoch ms). */
      at?: number;
    };

export function legacyActivitySteps(items: readonly ActivityItem[]): ActivityStep[] {
  return items.map((item) => {
    if (item.type === "thinking") return item;
    const { at, result, ...call } = item;
    return {
      ...call,
      startedAt: at,
      endedAt: result?.timestamp,
      result: result ? { text: getToolResultText(result), diff: result.details?.diff, isError: result.isError } : undefined,
    };
  });
}

export function ContentBlocks(props: {
  blocks: ContentBlock[];
  timestamp?: number;
  toolResultsMap?: Map<string, FullToolResultMessage>;
  hidesFileCard?: (fileId: string) => boolean;
}) {
  const segments = () =>
    groupActivityItems(
      props.blocks,
      (block) => block.type === "thinking" || block.type === "toolCall"
    );
  return (
    <div class="content-blocks">
      <For each={segments()}>
        {(segment) => {
          if (segment.kind === "activity") {
            return (
              <Activity mode="full"
                steps={legacyActivitySteps(segment.items.map((block) =>
                  block.type === "thinking"
                    ? { type: "thinking" as const, content: block.thinking }
                    : (() => {
                        const tool = block as Extract<
                          ContentBlock,
                          { type: "toolCall" }
                        >;
                        return {
                          type: "tool" as const,
                          id: tool.id,
                          parentToolCallId: tool.parentToolCallId,
                          name: tool.name,
                          arguments: tool.arguments,
                          result: props.toolResultsMap?.get(tool.id),
                        };
                      })()
                ))}
              />
            );
          }
          const block = segment.item;
          if (block.type === "text")
            return (
              <AssistantText class="block-text markdown-content" text={block.text} />
            );
          if (block.type === "file") return <TranscriptFileCard file={block} hidesFileCard={props.hidesFileCard} />;
          return null;
        }}
      </For>
    </div>
  );
}

export function FileAttachmentList(props: { files?: FileBlock[] }) {
  const readOnly = useContext(ChatReadOnlyContext);
  return (
    <Show when={props.files && props.files.length > 0}>
      <div class="message-files">
        <For each={props.files ?? []}>
          {(file) => (
            <div class="message-file-pill">
              <span class="file-icon">{getFileIcon(file.mimeType)}</span>
              <span class="file-name" title={file.filename}>
                {file.filename}
              </span>
              <Show when={!readOnly && formatFileSize(file.size)}>
                {(size) => <span class="file-size">{size()}</span>}
              </Show>
            </div>
          )}
        </For>
      </div>
    </Show>
  );
}

function isInlineImage(file: FileBlock): boolean {
  return file.direction === "outbound" &&
    ["image/png", "image/jpeg", "image/gif", "image/webp"].includes(file.mimeType.toLowerCase());
}

export function TranscriptFileCard(props: { file: FileBlock; hidesFileCard?: (fileId: string) => boolean }) {
  const readOnly = useContext(ChatReadOnlyContext);
  return <Show when={readOnly || props.file.direction !== "outbound" || !props.hidesFileCard?.(props.file.fileId)}><FileCard file={props.file} /></Show>;
}

export function FileCard(props: { file: FileBlock }) {
  if (useContext(ChatReadOnlyContext)) return <FileAttachmentList files={[props.file]} />;
  const href = () => `/api/media/download/${props.file.fileId}`;
  const [imageFailed, setImageFailed] = createSignal(false);
  const [lightboxOpen, setLightboxOpen] = createSignal(false);
  createEffect(on(href, () => setImageFailed(false)));
  return (
    <div class="file-output">
      <Show when={isInlineImage(props.file) && !imageFailed()}>
        <button type="button" class="file-image-preview" aria-label={`Open ${props.file.filename}`} onClick={(event) => {
          event.currentTarget.focus();
          setLightboxOpen(true);
        }}>
          <img src={href()} alt={props.file.filename} loading="lazy" onError={() => setImageFailed(true)} />
        </button>
      </Show>
      <Show when={lightboxOpen()}>
        <Viewer items={[{ url: href(), name: props.file.filename, kind: "image" }]} onClose={() => setLightboxOpen(false)} />
      </Show>
      <div class={`file-card ${props.file.direction}`}>
        <span class="file-icon">{getFileIcon(props.file.mimeType)}</span>
        <div class="file-card-body">
          <div class="file-card-name" title={props.file.filename}>
            {props.file.filename}
          </div>
          <div class="file-card-meta">
            {[props.file.mimeType, formatFileSize(props.file.size)]
              .filter(Boolean)
              .join(" · ")}
          </div>
        </div>
        <Show when={props.file.direction === "outbound"}>
          <a class="file-download" href={href()} download="">
            Download
          </a>
        </Show>
      </div>
    </div>
  );
}

// Model meta display
export function ModelMetaDisplay(props: { meta: ModelMeta }) {
  const usage = props.meta.usage;
  const cacheTokens =
    usage &&
    (typeof usage.cacheRead === "number" ? usage.cacheRead : 0) +
      (typeof usage.cacheWrite === "number" ? usage.cacheWrite : 0);
  return (
    <div class="model-meta">
      <span class="meta-model">{props.meta.model ?? "unknown"}</span>
      {usage && (
        <span class="meta-tokens">
          {usage.input}
          {cacheTokens ? `+${cacheTokens} cache` : ""}→{usage.output} tok
        </span>
      )}
    </div>
  );
}

type ShownBlock = MarkdownBlock & { nodes: ChildNode[] };

/** Replaces only the blocks that changed, so a selection or a pressed copy button in the others survives. */
function updateBlocks(element: HTMLElement, shown: ShownBlock[], next: MarkdownBlock[]): ShownBlock[] {
  let cursor = element.firstChild;
  const result = next.map((block, index): ShownBlock => {
    const old = shown[index];
    cursor = old?.nodes.length ? old.nodes.at(-1)!.nextSibling : cursor;
    if (old?.html === block.html) return { ...block, nodes: old.nodes };
    const template = document.createElement("template");
    template.innerHTML = block.html;
    const nodes = [...template.content.childNodes];
    element.insertBefore(template.content, cursor);
    old?.nodes.forEach((node) => node.remove());
    return { ...block, nodes };
  });
  shown.slice(next.length).forEach(({ nodes }) => nodes.forEach((node) => node.remove()));
  return result;
}

export function AssistantText(props: { text: string; class: string; options?: Parameters<typeof renderMarkdownCached>[1] }) {
  const readOnly = useContext(ChatReadOnlyContext);
  const follow = (element: HTMLElement) => {
    let blocks: ShownBlock[] | undefined;
    createRenderEffect(on(() => props.text, (text, previous) => {
      const options = { ...props.options, filesAsText: readOnly };
      if (previous === undefined) {
        element.innerHTML = renderMarkdownCached(text, options);
        return;
      }
      // Most messages never change. Split into blocks only when the text starts to grow.
      if (!blocks) element.replaceChildren();
      blocks = updateBlocks(element, blocks ?? [], renderMarkdownBlocks(text, options, blocks));
    }));
  };
  return <div class={props.class} ref={follow} />;
}

export function renderUserMarkdown(text: string) {
  return renderMarkdownCached(text, { copyCode: true, filesAsText: true });
}

export function UserText(props: { text: string; mentions?: readonly MentionAgent[] }) {
  return <div class="content markdown-content" innerHTML={tagMentions(renderUserMarkdown(props.text), props.mentions ?? [])} />;
}
