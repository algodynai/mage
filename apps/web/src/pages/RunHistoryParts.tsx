import { A } from "@solidjs/router";
import { Show, type JSX } from "solid-js";
import type { Agent } from "../api/types";
import { AgentAvatarFill } from "../components/AgentAvatarFill";
import { PageToolbar } from "../components/PageToolbar";
import { Icon, type IconName } from "../components/ui/Icon";
import { Tooltip } from "../components/ui/Tooltip";
import "../components/chat/styles/chat-header.css";
import "./ScheduleRuns.css";

export type RunHistoryStatus =
  | "ok" | "error" | "interrupted" | "running"
  | "done" | "failed" | "stopped" | "skipped" | "refused" | "unknown";

const statusViews: Record<RunHistoryStatus, { word: string; icon?: IconName; tone: "ok" | "error" | "warning" | "muted" | "running" }> = {
  ok: { word: "Done", icon: "check", tone: "ok" },
  done: { word: "Done", icon: "check", tone: "ok" },
  error: { word: "Failed", icon: "circle-alert", tone: "error" },
  failed: { word: "Failed", icon: "circle-alert", tone: "error" },
  interrupted: { word: "Interrupted", icon: "circle-alert", tone: "warning" },
  running: { word: "Running", tone: "running" },
  stopped: { word: "Stopped", icon: "square", tone: "muted" },
  skipped: { word: "Skipped", icon: "skip-forward", tone: "muted" },
  refused: { word: "Refused", icon: "ban", tone: "muted" },
  unknown: { word: "Unknown", icon: "circle-help", tone: "muted" },
};

export function RunHistoryToolbar(props: { agentId: string; agentName: string; agent?: Agent; backHref: string; backLabel?: string }) {
  return <PageToolbar>
    <div class="chat-toolbar">
      <Tooltip label={props.backLabel ?? "Back"}>
        <A href={props.backHref} class="chat-toolbar-button" aria-label={props.backLabel ?? "Back"}><Icon name="arrow-left" /></A>
      </Tooltip>
      <div class="agent-info">
        <Show when={props.agent}>{(current) =>
          <div class="agent-avatar-wrap"><div class="agent-avatar">
            <AgentAvatarFill avatar={current().avatar} agentId={props.agentId} class="avatar-img" emojiClass="avatar-emoji" />
          </div></div>
        }</Show>
        <div class="agent-info-text">
          <span class="agent-name">{props.agentName}</span>
          <Show when={props.agent?.role?.trim() || props.agent?.description}>{(role) =>
            <span class="agent-description-inline">{role()}</span>
          }</Show>
        </div>
      </div>
    </div>
  </PageToolbar>;
}

export function RunHistoryHeader(props: {
  agentName: string;
  agentHref: string;
  sectionLabel: string;
  sectionHref: string;
  title: string;
  lead?: string;
  actions?: JSX.Element;
}) {
  return <header class="schedule-runs-header">
    <nav aria-label="Breadcrumb">
      <A href={props.agentHref}>{props.agentName}</A>
      <Icon name="chevron-right" aria-hidden="true" />
      <Tooltip label={`Opens the ${props.sectionLabel} panel`}>
        <A href={props.sectionHref}>{props.sectionLabel}</A>
      </Tooltip>
    </nav>
    <div class="schedule-runs-heading">
      <div>
        <h1>{props.title}</h1>
        <Show when={props.lead}><p>{props.lead}</p></Show>
      </div>
      {props.actions}
    </div>
  </header>;
}

export function RunHistoryRow(props: {
  started: string;
  dateTime: string;
  status: RunHistoryStatus;
  name: string;
  kind?: "run" | "call";
  text?: string;
  duration?: string;
  href?: string;
}) {
  const view = () => statusViews[props.status];
  const label = () => `${view().word} ${props.kind === "call" ? "call to" : "run of"} ${props.name}, ${props.started}`;
  const content = (): JSX.Element => <>
    <time datetime={props.dateTime}>{props.started}</time>
    <span class="schedule-run-result">
      <span class="schedule-run-status">
        <Show when={props.status !== "running"} fallback={<i aria-hidden="true" />}>
          <Icon name={view().icon!} aria-hidden="true" />
        </Show>
        {view().word}
      </span>
      <Show when={props.text}><span class="schedule-run-text">{props.text}</span></Show>
    </span>
    <span class="schedule-run-duration">{props.duration ?? ""}</span>
    <Show when={props.href}><Icon name="chevron-right" aria-hidden="true" /></Show>
  </>;
  return <Show when={props.href} fallback={
    <div class="schedule-run" role="listitem" aria-label={label()} data-status={props.status} data-tone={view().tone}>{content()}</div>
  }>{(href) =>
    <A class="schedule-run" href={href()} role="listitem" aria-label={label()} data-status={props.status} data-tone={view().tone}>{content()}</A>
  }</Show>;
}
