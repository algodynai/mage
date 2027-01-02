import type { AnswerValues } from "@mage/shared/types";
import { batch, createEffect, createRoot, createSignal } from "solid-js";
import { setOpenLoopHandled, type OpenLoop, type OpenLoopExchange } from "../../api/open-loops";
import { createChatAttachmentRuntime, type PendingFile } from "../../lib/chat-runtime";
import { showToast } from "../../lib/toast";
import { attempt, sendPageAnswer, sendRedirect, sendReply, type Recipient, type Sending } from "./reply";

/**
 * The drafts of the rows, and their sends. They live outside the page, so a send that runs and one that failed
 * stay over a page change. A reload clears them.
 */

export type Section = "waiting" | "replies";
/** A row and the section that it shows in. */
export type Open = { item: OpenLoop; section: Section };
/** The unsent reply to one item. */
export type Draft = Open & Sending & {
  text: string;
  /** The unsent files, and why a file was refused. */
  files: ReturnType<typeof createChatAttachmentRuntime>;
  /** Set when the draft starts. A later draft of the same item has another one, also with the same text. */
  born: object;
  /** The agent of the row when the text started. A room row can change its agent while the user types. */
  agent: OpenLoop["agent"];
  /** Where the item was when the person last typed. */
  typed?: OpenLoop["place"];
  /** Another agent than that of the item: the send starts a new thread with it. */
  to?: Recipient;
  /** A send of it failed: it stays when the page goes. */
  failed?: boolean;
  /** The send is a press on this button of the page. Its error shows below that button. */
  button?: string;
};

/** A draft with something to send. Unsent files count as unsent text. */
export const unsent = (draft: Draft) => draft.text !== "" || draft.files.pendingFiles().length > 0;

export const threadKey = ({ agent, place }: OpenLoop) =>
  place.thread && `${place.room?.id ?? agent.id}/${place.thread.id}`;

/** What the open page hears about a send. */
type Page = {
  /** Also the handled mark ended: the item is done. */
  sent: (item: OpenLoop) => void;
  failed: (id: string, agent: OpenLoop["agent"], why: string) => void;
  /** The page of a reply has an answer already: the press sent no message. */
  answered: (item: OpenLoop) => void;
};

const [drafts, setDrafts] = createSignal<ReadonlyMap<string, Draft>>(new Map());
export { drafts, setDrafts };
type Files = Draft["files"];
const allFiles = new Set<Files>();
/** The files of a new draft. */
export function createDraftFiles(): Files {
  const files = createChatAttachmentRuntime();
  allFiles.add(files);
  return files;
}
// The files that rows of the page still show while they leave.
const [leaving, keepFiles] = createSignal<readonly Files[]>([]);
export { keepFiles };
// The preview URLs end when no draft and no leaving row holds the files.
createRoot(() => createEffect(() => {
  const held = new Set([...[...drafts().values()].map(({ files }) => files), ...leaving()]);
  for (const files of allFiles) {
    if (held.has(files)) continue;
    allFiles.delete(files);
    files.clearFiles();
  }
}));

export const patch = (id: string, change: Partial<Draft>) => setDrafts((current) => {
  const draft = current.get(id);
  return draft ? new Map(current).set(id, { ...draft, ...change }) : current;
});
export const drop = (ids: string[]) =>
  setDrafts((current) => new Map([...current].filter(([id]) => !ids.includes(id))));

let page: Page | undefined;
const runs = new Map<string, { item: OpenLoop; done: Promise<boolean> }>();

/** Connects the open page. The returned call takes it away, with all unsent text that no send holds or lost. */
export function connect(next: Page) {
  page = next;
  return () => {
    page = undefined;
    setDrafts((current) => new Map([...current].filter(([, draft]) =>
      draft.sending || (draft.failed && (unsent(draft) || draft.button !== undefined)))));
    // As the drafts: only a send that runs or failed keeps them.
    for (const id of choices.keys()) if (!drafts().has(id)) choices.delete(id);
  };
}

/** The sends that run for these items. Each is true when the gateway took the message. */
export const running = (match: (item: OpenLoop) => boolean) =>
  [...runs.values()].filter(({ item }) => match(item)).map(({ done }) => done);

/**
 * The last exchange of each item. A loop that another person closed has none on the gateway any more, so this
 * stays as long as its draft can: over page changes.
 */
export const seen = new Map<string, OpenLoopExchange>();

/** What the person chose and opened in the page of an item. It is of one source: a new source has its own. */
type Choices = { source: string; values: Map<string, unknown>; disclosures: Map<string, boolean> };
const choices = new Map<string, Choices>();

export function choicesOf(id: string, source: string): Choices {
  let kept = choices.get(id);
  if (kept?.source !== source) choices.set(id, kept = { source, values: new Map(), disclosures: new Map() });
  return kept;
}

export const forgetChoices = (id: string) => choices.delete(id);

export function forgetOutbox() {
  choices.clear();
  seen.clear();
  setDrafts(new Map());
  runs.clear();
}

/** A message that goes out: the draft of a row, and where its text goes. */
type Post = {
  text: string;
  files: PendingFile[];
  agent: OpenLoop["agent"];
  to?: Recipient;
  /** The exchange that the open row shows. Without one, a quote reads it first. */
  shown?: OpenLoopExchange;
  /** The values of the page, when the message is a press on its button. */
  values?: AnswerValues;
};

/** Sends one draft, and then marks the item handled. It goes on also when the page goes. */
export function post(draft: Draft, message: Post) {
  const { item } = draft;
  const done = deliver(draft, message);
  runs.set(item.id, { item, done });
  void done.finally(() => { if (runs.get(item.id)?.done === done) runs.delete(item.id); });
}

async function deliver(draft: Draft, { text, files, agent, to, shown, values }: Post): Promise<boolean> {
  const { item } = draft;
  setDrafts((current) => new Map(current).set(item.id, { ...draft, failed: false }));
  // The new thread of a posted item without a chat. A redirect has none: its thread is of another agent.
  let started: string | undefined;
  let why = "";
  let answered = false;
  // A posted item has no reply to answer: its press goes out as a typed reply.
  const answers = values && shown?.reply?.message;
  const sent = await attempt(draft, (change) => {
    why = change.error ?? "";
    patch(item.id, change);
  }, agent.id, text, (id) => {
    if (to) return sendRedirect({ ...item, agent: draft.agent }, to, text, id, shown, files);
    if (item.place.kind === "none") started = id;
    if (answers) return sendPageAnswer(item, text, id, answers, values).then((had) => { answered = had; });
    return sendReply({ ...item, agent }, text, id, shown, files);
  }, values ? [JSON.stringify(values)] : files.map((file) => file.id));
  if (!sent) {
    patch(item.id, { failed: true });
    if (page) page.failed(item.id, agent, why);
    else showToast(`Couldn’t send to ${agent.name}. Try again in Open loops.`, "error");
    return false;
  }
  // The message is sent: a mark that fails is no error. The item can come back at a later read.
  // A redirect leaves the source thread open, so also a thread item is handled.
  // A handled memory loop is closed: a reply closes only one that waited for me.
  const handled = to || (item.place.kind === "memory" ? item.status === "waiting" : item.type !== "thread");
  const reply = !to && item.place.kind === "memory" ? true : undefined;
  if (handled) await setOpenLoopHandled(item, true, started, reply).catch(() => {});
  forgetChoices(item.id);
  batch(() => {
    if (answered) page?.answered(item);
    page?.sent(item);
    drop([item.id]);
  });
  return true;
}
