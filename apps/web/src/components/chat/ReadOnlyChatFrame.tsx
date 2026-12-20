import { A } from "@solidjs/router";
import { onCleanup, Show, type JSX } from "solid-js";
import { AgentAvatarFill } from "../AgentAvatarFill";
import { PageToolbar } from "../PageToolbar";
import { Icon, type IconName } from "../ui/Icon";
import { Tooltip } from "../ui/Tooltip";
import chatViewStyles from "./ChatView.css?inline";

/**
 * The page around a read-only transcript: the top bar, a label strip, the
 * Loading / Not available / Error blocks, and the bar where the composer sits.
 * The two viewers (older chats, shared chats) differ only in what they pass in.
 */
export function ReadOnlyChatFrame(props: {
  label: string;
  /** Shown next to the label only when loaded and not empty. */
  title?: string;
  status: "loading" | "missing" | "error" | "ready";
  loadingText: string;
  missing: { title: string; text: string };
  backHref: string;
  onRetry: () => void;
  /** The top bar: name always, the avatar and subtitle when the viewer knows the agent. */
  toolbar: { name?: string; subtitle?: string; agent?: { id: string; avatar?: string } };
  /** The bar where the composer sits, shown when loaded. `barAction` sits at the right, `barError` under the bar. Flat props keep the action's DOM from being rebuilt when the error changes. */
  barIcon: IconName;
  barText: string;
  barAction?: JSX.Element;
  barError?: string;
  /** The transcript. */
  children: JSX.Element;
}) {
  // The transcript keeps clear of the floating bar, whatever height it wraps to.
  let stage: HTMLDivElement | undefined;
  const trackDock = (dock: HTMLDivElement) => {
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => stage?.style.setProperty("--composer-height", `${dock.offsetHeight}px`));
    observer.observe(dock);
    onCleanup(() => observer.disconnect());
  };
  const block = (icon: IconName, title: string, text: string, action: JSX.Element, role?: "alert") => (
    <div class="ro-chat-wrap">
      <div class="ro-chat-blank" role={role}>
        <div class="ro-chat-tile"><Icon name={icon} size={19} aria-hidden="true" /></div>
        <h2>{title}</h2>
        <p>{text}</p>
        {action}
      </div>
    </div>
  );
  return <>
    <PageToolbar>
      <style>{chatViewStyles}</style>
      <div class="chat-toolbar">
        <Tooltip label="Go back" placement="bottom">
          <A href="/agents" class="chat-toolbar-button" aria-label="Go back"><Icon name="arrow-left" /></A>
        </Tooltip>
        <div class="agent-info">
          <Show when={props.toolbar.agent}>
            {(agent) => <div class="agent-avatar-wrap">
              <div class="agent-avatar">
                <AgentAvatarFill avatar={agent().avatar} agentId={agent().id} class="avatar-img" emojiClass="avatar-emoji"
                  label={agent().avatar ? props.toolbar.name : undefined} />
              </div>
            </div>}
          </Show>
          <div class="agent-info-text">
            <span class="agent-name" title={props.toolbar.subtitle || undefined}>{props.toolbar.name}</span>
            <Show when={props.toolbar.subtitle}>
              {(subtitle) => <span class="agent-description-inline">{subtitle()}</span>}
            </Show>
          </div>
        </div>
      </div>
    </PageToolbar>
    <main class="chat-main ro-chat">
      <header class="ro-chat-label">
        <span>{props.label}</span>
        <Show when={props.status === "ready" && props.title}>{(title) => <h1>{title()}</h1>}</Show>
      </header>
      <Show when={props.status === "ready"} fallback={
        <Show when={props.status === "loading"} fallback={
          <Show when={props.status === "missing"} fallback={block(
            "cloud-off", "Couldn’t load this chat", "Check your connection, then try again.",
            <button type="button" class="ro-chat-line-button" onClick={() => props.onRetry()}>
              <Icon name="rotate-cw" size={15} aria-hidden="true" />Try again
            </button>, "alert",
          )}>
            {block(
              "message-square-off", props.missing.title, props.missing.text,
              <A href={props.backHref} class="ro-chat-line-button"><Icon name="arrow-left" size={15} aria-hidden="true" />Back to chats</A>,
            )}
          </Show>
        }>
          <div class="ro-chat-loading" role="status">
            <Icon name="loader-circle" size={12} aria-hidden="true" />{props.loadingText}
          </div>
        </Show>
      }>
        <div class="ro-chat-stage" ref={stage}>
          {props.children}
          <div class="ro-chat-dock" ref={trackDock}>
            <div class="ro-chat-bar">
              <Icon name={props.barIcon} size={16} aria-hidden="true" />
              <span>{props.barText}</span>
              {props.barAction}
            </div>
            <Show when={props.barError}>
              {(message) => <p class="ro-chat-bar-error" role="alert">
                <Icon name="circle-alert" size={15} aria-hidden="true" />{message()}
              </p>}
            </Show>
          </div>
        </div>
      </Show>
      <style>{`
        .ro-chat { position: relative; }
        .ro-chat .messages { transition: none; }
        .legacy-chat .message-time, .shared-chat .message-time { font: 400 12px/16px var(--font); }
        .ro-chat-label {
          display: flex; flex: none; align-items: baseline; gap: 10px; min-height: 40px;
          padding: 10px 20px 9px; border-bottom: 1px solid var(--line);
        }
        .ro-chat-label span { color: var(--ink-faint); font: 500 12px/16px var(--font); white-space: nowrap; }
        .ro-chat-label h1 {
          margin: 0; min-width: 0; overflow: hidden; color: var(--ink); text-overflow: ellipsis; white-space: nowrap;
          font: 600 14px/18px var(--font);
        }
        .ro-chat-loading {
          display: flex; align-items: center; justify-content: center; gap: 8px; padding: 80px 0;
          color: var(--ink-muted); font: 400 14px/20px var(--font);
        }
        .ro-chat-wrap { width: 100%; max-width: var(--prose); margin: 0 auto; padding: 24px 32px; box-sizing: border-box; }
        .ro-chat-blank { max-width: 440px; padding-top: 40px; }
        .ro-chat-tile {
          display: grid; place-items: center; width: 40px; height: 40px; margin-bottom: 14px;
          border-radius: var(--r-lg); background: var(--field); color: var(--ink-muted);
        }
        .ro-chat-blank h2 { margin: 0 0 4px; color: var(--ink); font: 600 16px/22px var(--font); }
        .ro-chat-blank p { margin: 0 0 16px; color: var(--ink-muted); font: 400 14px/21px var(--font); }
        .ro-chat-line-button {
          display: inline-flex; align-items: center; gap: 6px; height: 32px; padding: 0 12px;
          border: none; border-radius: var(--r-md); background: var(--raised); color: var(--ink);
          box-shadow: inset 0 0 0 1px var(--line-control); font: 500 13px/18px var(--font); text-decoration: none; cursor: pointer;
        }
        .ro-chat-line-button:hover { background: var(--hover); }
        .ro-chat-line-button:focus-visible { outline: 2px solid var(--accent-ink); outline-offset: 2px; }
        .ro-chat-stage { --composer-height: 108px; position: relative; flex: 1; min-height: 0; display: flex; flex-direction: column; }
        .ro-chat-dock { position: absolute; inset: auto 0 0; padding: 0 16px 16px; pointer-events: none; }
        .ro-chat-bar {
          display: flex; align-items: center; gap: 12px; box-sizing: border-box; max-width: calc(var(--prose) - 64px);
          margin: 0 auto; padding: 10px 10px 10px 16px; border-radius: 14px; background: var(--raised);
          box-shadow: inset 0 0 0 1px var(--line-control), var(--elev-2); color: var(--ink-muted);
          font: 400 14px/20px var(--font); pointer-events: auto;
        }
        .ro-chat-bar > svg { flex: none; color: var(--ink-faint); }
        .ro-chat-bar > .ui-button { margin-left: auto; flex: none; }
        .ro-chat-bar-error {
          display: flex; align-items: center; gap: 8px; max-width: calc(var(--prose) - 64px); margin: 8px auto 0;
          color: var(--danger); font: 400 13px/18px var(--font); pointer-events: auto;
        }
        @media (max-width: 760px) {
          .ro-chat-label { flex-wrap: wrap; padding: 10px 16px 9px; row-gap: 2px; }
          .ro-chat-wrap { padding: 20px 16px; }
          .ro-chat-dock { padding: 0 10px 10px; }
          .ro-chat-bar { flex-wrap: wrap; align-items: flex-start; padding: 12px; }
          .ro-chat-bar > svg { display: none; }
          .ro-chat-bar > .ui-button { width: 100%; height: 40px; justify-content: center; }
        }
      `}</style>
    </main>
  </>;
}
