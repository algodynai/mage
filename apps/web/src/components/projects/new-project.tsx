/* New project, for each place that offers it: who sees it, and the form with its step after the create. */
import { createMemo, createSignal, lazy, Show, Suspense } from "solid-js";
import { useNavigate } from "@solidjs/router";
import { Portal } from "solid-js/web";
import { answeredExtensions, awayGateways, extensionItemHref, findThreadItem, readExtensionItems } from "../../lib/extension-items";
import { putAtTopOfGroup } from "../../lib/sidebar-arrangement";
import { impersonationStatus } from "../ImpersonationBanner";

const LazyNewProjectDialog = lazy(async () => ({ default: (await import("./NewProjectDialog")).NewProjectDialog }));

/** Each place that calls this has its own open form. */
export function useNewProject(props: { onSelect?: () => void } = {}) {
  const navigate = useNavigate();
  /** The open form: its gateways as they were at the click, and the group that the project goes to. */
  const [creating, setCreating] = createSignal<{ gateways: (string | undefined)[]; group?: string }>();
  /** The gateways that let this person start a project, and the linked ones that did not answer. */
  const gateways = () => {
    const allowed = answeredExtensions().filter((extension) => extension.newProject).map((extension) => extension.gateway);
    // This computer comes first: the local answers are first in the list.
    return allowed.length ? [...allowed, ...awayGateways().filter((gateway) => !allowed.includes(gateway))] : [];
  };
  // The server refuses a change while a person is viewed as another one.
  const offered = createMemo(() => !impersonationStatus()?.active && answeredExtensions().some((extension) => extension.newProject));

  async function openProject(agentId: string, threadId: string) {
    const group = creating()?.group;
    // This read starts after the create, so it has the new item.
    await readExtensionItems();
    const item = findThreadItem(agentId, threadId);
    if (item && group) await putAtTopOfGroup(item.key, group, item.title);
    setCreating(undefined);
    navigate(extensionItemHref("projects", { type: "project", id: threadId, thread: { agentId, id: threadId } }));
    props.onSelect?.();
  }

  return {
    offered,
    open: (group?: string) => { setCreating({ gateways: gateways(), group }); },
    /** The open form. It stays open when a later read takes the right away: the server checks it again. */
    form: () => <Show when={creating()}>{(open) =>
      <Suspense>
        <Portal>
          <LazyNewProjectDialog gateways={open().gateways} onClose={() => setCreating(undefined)} onCreate={openProject} />
        </Portal>
      </Suspense>
    }</Show>,
  };
}
