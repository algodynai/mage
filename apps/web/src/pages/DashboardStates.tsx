import { For, Show, createSignal } from "solid-js";
import type { DashboardRow } from "../api/dashboards";
import { Button, ButtonLink } from "../components/ui/Button";
import { EmptyState } from "../components/ui/EmptyState";
import { TextField } from "../components/ui/Field";

function paramLabel(name: string) {
  const words = name.replace(/[_-]/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function DashboardInputs(props: {
  dashboard: DashboardRow;
  query: string;
  onSubmit: (query: URLSearchParams) => void;
}) {
  const [values, setValues] = createSignal(new URLSearchParams(props.query));
  const params = () => props.dashboard.params;
  const single = () => params().length === 1;
  const value = (name: string) => values().getAll(name).at(-1) ?? "";
  const ready = () => params().every((name) => !!value(name).trim());

  return <div class="dashboard-state">
    <EmptyState icon="sliders-horizontal" title={single() ? `Pick the ${paramLabel(params()[0]).toLowerCase()}` : "Pick the inputs"}
      details={<form onSubmit={(event) => {
        event.preventDefault();
        if (!ready()) return;
        const query = new URLSearchParams(values());
        for (const name of params()) query.set(name, value(name).trim());
        props.onSubmit(query);
      }}>
        <For each={params()}>{(name) => <div class="dashboard-input">
          <TextField name={name} label={paramLabel(name)} value={value(name)}
            help={<>{props.dashboard.agentName} built it to take the <code>{name}</code> value.</>}
            onInput={(event) => {
              const next = new URLSearchParams(values());
              next.set(name, event.currentTarget.value);
              setValues(next);
            }} />
        </div>}</For>
        <Button type="submit" variant="primary" size="md" disabled={!ready()}>Show dashboard</Button>
      </form>}>
      {props.dashboard.title} needs {single() ? "a value" : "these values"} before it can show.
    </EmptyState>
  </div>;
}

export function DashboardError(props: {
  gateway: string;
  agent: string;
  askHref?: string | null;
  reason?: string;
  onReload: () => void;
}) {
  return <div class="dashboard-state" role="alert">
    <EmptyState icon="triangle-alert" tone="danger" title="This dashboard didn’t load"
      details={<>
        <Show when={props.reason}>{(reason) => <p class="dashboard-error-reason">{reason()}</p>}</Show>
        <div class="dashboard-state-actions">
          <Button variant="primary" size="md" icon="rotate-cw" onClick={props.onReload}>Reload</Button>
          <Show when={props.askHref}>{(href) =>
            <ButtonLink size="md" icon="message-circle" class="dashboard-button-link" href={href()}>Ask {props.agent}</ButtonLink>
          }</Show>
        </div>
      </>}>
      {props.gateway} couldn’t send this dashboard. {props.askHref ? `Reload, or ask ${props.agent} to publish it again.` : "Reload to try again."}
    </EmptyState>
  </div>;
}

export function DashboardLoading(props: { title: string }) {
  return <div class="dashboard-loading" role="progressbar" aria-label={`Loading ${props.title}`} />;
}
