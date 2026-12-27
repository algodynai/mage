import { stripBase } from "./path";

/** What the desktop log keeps about an error. It must hold no chat content and no secrets. */
export type RendererErrorRecord = {
  source: "page" | "error" | "rejection";
  name: string;
  stack?: string[];
  page: string;
};

declare global {
  interface Window {
    mageDesktopErrorLog?: { report(record: RendererErrorRecord): void };
  }
}

export function reportPageError(error: unknown): void {
  console.error(error);
  send("page", error);
}

/** The browser already prints these errors, so they only go to the desktop log. */
export function watchRendererErrors(): () => void {
  if (!window.mageDesktopErrorLog) return () => {};
  const onError = (event: ErrorEvent) => {
    // Browser notices such as the ResizeObserver loop warning have no thrown value.
    if (event.error != null) send("error", event.error);
  };
  const onRejection = (event: PromiseRejectionEvent) => send("rejection", event.reason);
  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onRejection);
  return () => {
    window.removeEventListener("error", onError);
    window.removeEventListener("unhandledrejection", onRejection);
  };
}

function send(source: RendererErrorRecord["source"], error: unknown): void {
  try {
    window.mageDesktopErrorLog?.report(safeRecord(source, error));
  } catch {
    // The report must not cause a second error.
  }
}

function safeRecord(source: RendererErrorRecord["source"], error: unknown): RendererErrorRecord {
  // The first path segment only: the others hold IDs.
  const page = stripBase(location.pathname).split("/")[1] ?? "";
  if (!(error instanceof Error)) return { source, name: "NonError", page };
  return { source, name: error.name, stack: frames(error), page };
}

/** The end of a frame line: an address, path or `<anonymous>`, then line and column. */
const CODE_LOCATION = /(?:^at (?:async )?|\()((?:[a-z][\w+.-]*:\/\/|\/|<anonymous>)[^\s()]*:\d+:\d+)\)?$/;

/**
 * The record holds no message, because a message can quote content.
 * The stack starts with "<name>: <message>", so only the lines after that header are safe.
 * A function label can hold content too, such as a computed method name, so a frame keeps its location only.
 */
function frames({ message, stack = "" }: Error): string[] | undefined {
  const header = message
    ? stack.match(/^[^:\n]*: /)?.[0] + message
    : stack.match(/^[^:\n]*(?=\n)/)?.[0];
  // A message that changed after the error was made can still be in the stack: keep nothing.
  if (header === undefined || !stack.startsWith(`${header}\n`)) return;
  return stack.slice(header.length).split("\n").flatMap((line) => {
    const location = CODE_LOCATION.exec(line.trim().replace(/(:\/\/[^\s?#]*)[?#]\S*?(?=:\d+:\d+\)?$)/, "$1"));
    return location ? [`at ${location[1]}`] : [];
  });
}
