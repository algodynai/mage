import { stripBase } from "./path";

/** What the desktop log keeps about an error. It must hold no chat content and no secrets. */
export type RendererErrorRecord = {
  source: "page" | "error" | "rejection";
  name: string;
  message?: string;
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
  return { source, name: error.name, message: safeMessage(error), stack: frames(error), page };
}

/**
 * Engine messages can quote a value, such as a draft in "Cannot assign to read only property '0' of string '...'".
 * So keep only the shapes that name code. All other messages are dropped.
 * A property key stays only when it is a plain word or an index, so a token used as a key is dropped.
 */
const SAFE_MESSAGES = [
  /^Cannot (read|set) properties of (undefined|null)( \((reading|setting) '([A-Za-z_$]{1,30}|\d+)'\))?$/,
  /^[\w$.?()]+ is not (a function|a constructor|iterable|defined)$/,
  /^Cannot access '[\w$]+' before initialization$/,
  /^Cannot convert undefined or null to object$/,
  /^(Maximum call stack size exceeded|Invalid array length|Invalid string length|Invalid time value)$/,
];

function safeMessage({ name, message }: Error): string | undefined {
  if (!["TypeError", "ReferenceError", "RangeError"].includes(name)) return;
  return SAFE_MESSAGES.some((shape) => shape.test(message)) ? message : undefined;
}

/** The stack starts with "<name>: <message>", so only the lines after that header are safe. */
function frames({ message, stack = "" }: Error): string[] | undefined {
  const header = message
    ? stack.match(/^[^:\n]*: /)?.[0] + message
    : stack.match(/^[^:\n]*(?=\n)/)?.[0];
  // A message that changed after the error was made can still be in the stack: keep nothing.
  if (header === undefined || !stack.startsWith(`${header}\n`)) return;
  return stack.slice(header.length).split("\n")
    .map((line) => line.trim())
    .filter((line) => /^at .*(:\d+:\d+\)?|\((<anonymous>|native|index \d+)\))$/.test(line))
    .map((line) => line.replace(/(:\/\/[^\s?#]*)[?#]\S*?(?=:\d+:\d+\)?$)/, "$1"));
}
