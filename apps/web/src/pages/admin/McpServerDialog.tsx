import { Show, createUniqueId } from "solid-js";
import { mcpDisplayName, type McpCatalogServer } from "../../api/mcp-servers";
import { Button } from "../../components/ui/Button";
import { TextField } from "../../components/ui/Field";
import { Modal } from "../../components/ui/Modal";
import { Notice } from "../../components/ui/Notice";
import "./McpServerDialog.css";

export const unknownServerList = "Couldn’t read the server list after the last change. It may have gone through.";

export type McpServerDraft = { url: string; displayName: string; description: string };

export function McpServerDialog(props: {
  server?: McpCatalogServer;
  where: string;
  singleUser: boolean;
  busy: boolean;
  disabled: boolean;
  error?: string;
  recovery: () => void;
  listUnknown: boolean;
  onClose: () => void;
  onSave: (draft: McpServerDraft) => void;
}) {
  const formId = createUniqueId();
  const urlHelp = createUniqueId();
  const descriptionHelp = createUniqueId();
  let firstField: HTMLInputElement | undefined;
  const title = () => props.server ? `Edit ${mcpDisplayName(props.server.name, props.server.displayName)}` : "Add MCP server";

  return <Modal title={title()} class="mcp-server-dialog" sheet closeButton dismissible={!props.busy}
    onClose={props.onClose} initialFocus={() => firstField}
    footer={<>
      <Button size="md" disabled={props.busy} onClick={props.onClose}>Cancel</Button>
      <Button size="md" type="submit" form={formId} variant="primary" disabled={props.disabled}>
        {props.server ? props.busy ? "Saving…" : "Save" : props.busy ? "Adding…" : "Add server"}
      </Button>
    </>}>
    <Show when={!props.server}>
      <p class="mcp-server-dialog-lead">Every agent on {props.where} can turn it on. {props.singleUser ? "Each one connects its account from its Extensions panel." : "People connect their own account."}</p>
    </Show>
    <form id={formId} onSubmit={(event) => {
      event.preventDefault();
      if (props.disabled) return;
      const values = new FormData(event.currentTarget);
      props.onSave({
        url: String(values.get("url") ?? "").trim(),
        displayName: String(values.get("name") ?? ""),
        description: String(values.get("description") ?? ""),
      });
    }}>
      <div>
        <TextField label="Server URL" ref={(input) => { if (!props.server) firstField = input; }} name="url" type="url" required
          placeholder="https://mcp.example.com/mcp" value={props.server?.url} readOnly={!!props.server}
          aria-describedby={props.server ? urlHelp : undefined} />
        <Show when={props.server}><p id={urlHelp} class="mcp-server-dialog-help">To change the URL, remove the server and add it again.</p></Show>
      </div>
      <TextField label={props.server ? "Name" : <>Name <span class="mcp-server-dialog-optional">· optional</span></>}
        ref={(input) => { if (props.server) firstField = input; }}
        name="name" maxLength={100} placeholder="Atlassian" value={props.server?.displayName} />
      <div>
        <TextField label={props.server ? "Description" : <>Description <span class="mcp-server-dialog-optional">· optional</span></>}
          name="description" maxLength={500} placeholder="What it gives agents access to"
          aria-describedby={props.server ? undefined : descriptionHelp} value={props.server?.description} />
        <Show when={!props.server}><p id={descriptionHelp} class="mcp-server-dialog-help">Agents read it to decide when to use the server.</p></Show>
      </div>
      <Show when={props.error}>{(error) => <Notice>{error()}</Notice>}</Show>
      <Show when={props.listUnknown}>
        <Notice busy={props.busy} actionLabel="Read list" onAction={props.recovery}>{unknownServerList}</Notice>
      </Show>
    </form>
  </Modal>;
}
