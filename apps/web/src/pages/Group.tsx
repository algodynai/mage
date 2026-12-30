import { useLocation, useParams } from "@solidjs/router";
import { createSignal, onCleanup, Show } from "solid-js";
import { durableModeSettled, useDurableMode } from "../api/durable-mode";
import { relativeTime } from "../components/AgentSidebar";
import { GroupPage } from "../components/group/GroupPage";
import { sidebarSources } from "../components/sidebar/sources";
import { EmptyState } from "../components/ui/EmptyState";

export function Group() {
  const durable = useDurableMode();
  const params = useParams<{ groupId: string }>();
  return (
    <Show when={durable() || !durableModeSettled()} fallback={
      <EmptyState variant="page" icon="folder" title="Groups aren’t available"
        actions={[{ label: "Open Settings", href: "/settings/general" }]}>
        Turn on Natural conversations in Settings to use them.
      </EmptyState>
    }>
      <Show when={durable() && params.groupId} keyed>{(id) => <Page groupId={id} />}</Show>
    </Show>
  );
}

function Page(props: { groupId: string }) {
  const location = useLocation();
  const [now, setNow] = createSignal(Date.now());
  const clock = window.setInterval(() => setNow(Date.now()), 60_000);
  onCleanup(() => clearInterval(clock));
  const sources = sidebarSources({
    get selectedPath() { return location.pathname; },
    visible: true,
    screen: {},
    get now() { return now(); },
    relativeTime,
  });
  return <GroupPage groupId={props.groupId} sources={sources} />;
}
