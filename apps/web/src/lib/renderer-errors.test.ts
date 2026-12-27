// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { reportPageError, watchRendererErrors, type RendererErrorRecord } from "./renderer-errors";

let records: RendererErrorRecord[];
let stop: (() => void) | undefined;

beforeEach(() => {
  records = [];
  window.mageDesktopErrorLog = { report: (record) => { records.push(record); } };
  history.replaceState({}, "", "/chat/demo?thread=secret-thread");
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  stop?.();
  delete window.mageDesktopErrorLog;
  vi.restoreAllMocks();
});

it("keeps the name and the stack frames of a TypeError, but not its message", () => {
  reportPageError(new TypeError("Cannot read properties of undefined (reading 'text')"));

  expect(records).toEqual([{
    source: "page", name: "TypeError", page: "chat",
    stack: expect.arrayContaining([expect.stringMatching(/^at .*renderer-errors\.test\.ts:\d+:\d+/)]),
  }]);
});

class ApiError extends Error {
  override name = "ApiError";
}

const parseError = () => {
  try {
    JSON.parse("private diary\n    at the orchard");
  } catch (error) {
    return error;
  }
};

it.each([
  ["a JSON parse error", parseError()],
  ["an API error with several lines", new ApiError("Server said:\n    at private diary")],
  ["a TypeError that quotes a value", new TypeError("Cannot create property 'a' on string 'private diary'")],
  ["a TypeError that names a one-word key", new TypeError("Cannot read properties of undefined (reading 'diary')")],
  ["a TypeError from the in operator", new TypeError("Cannot use 'in' operator to search for 'a' in private diary")],
])("leaves no private text of %s", (_name, error) => {
  reportPageError(error);

  expect(records).toHaveLength(1);
  expect(JSON.stringify(records[0])).not.toMatch(/diary|orchard|secret/);
  expect(records[0].stack?.length).toBeGreaterThan(0);
});

// Real engine messages: each one quotes a value.
const thrownBy = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    return error;
  }
};

it.each([
  ["a write to a draft string", () => { const draft: unknown = "private diary"; (draft as string[])[0] = "x"; }],
  ["a delete on a draft string", () => { const draft: unknown = "private diary"; delete (draft as string[])[0]; }],
  ["a draft used as a property key", () => { const notes: Record<string, { text: string }> = {}; return (notes.none as unknown as typeof notes)["private diary"]; }],
  ["a token used as a property key", () => { const tokens: Record<string, { user: string }> = {}; return (tokens.none as unknown as typeof tokens).sk_diary_4f9a2c; }],
  ["a draft used as a time zone", () => new Intl.DateTimeFormat("en", { timeZone: "private diary" })],
  ["a draft used as a prototype", () => Object.create("private diary" as unknown as object)],
])("leaves no private text of %s", (_name, run) => {
  reportPageError(thrownBy(run));

  expect(records).toHaveLength(1);
  expect(JSON.stringify(records[0])).not.toMatch(/diary/);
  expect(records[0].stack?.length).toBeGreaterThan(0);
});

it("leaves no private text when the message changed after the error was made", () => {
  const error = new Error("private diary\n    at private orchard");
  void error.stack;
  error.message = "";

  reportPageError(error);

  expect(JSON.stringify(records[0])).not.toMatch(/diary|orchard/);
});

it("removes the query from a frame address", () => {
  const error = new TypeError("x is not a function");
  error.stack = "TypeError: x is not a function\n    at input (http://127.0.0.1:7000/app.js?filter=(all)&token=abc:secret:1:2)";

  reportPageError(error);

  expect(records[0].stack).toEqual(["at http://127.0.0.1:7000/app.js:1:2"]);
});

it("keeps only the code location of a frame, because a function label can hold content", () => {
  const notes = {
    "private diary"() {
      throw new TypeError("x is not a function");
    },
  };

  reportPageError(thrownBy(() => notes["private diary"]()));

  expect(JSON.stringify(records[0])).not.toMatch(/diary/);
  expect(records[0].stack?.[0]).toMatch(/^at \/.*renderer-errors\.test\.ts:\d+:\d+$/);
});

it("leaves no private text when the message became shorter after the error was made", () => {
  const error = new Error("Failed\n    at private diary (app.js:1:2)\n    at diary:3:4");
  void error.stack;
  error.message = "Failed";

  reportPageError(error);

  expect(JSON.stringify(records[0])).not.toMatch(/diary/);
});

it("records a thrown value that is not an Error only as NonError", () => {
  reportPageError("private diary");

  expect(records).toEqual([{ source: "page", name: "NonError", page: "chat" }]);
});

it("reports uncaught errors and unhandled rejections without a second console line", () => {
  stop = watchRendererErrors();

  window.dispatchEvent(new ErrorEvent("error", { error: new RangeError("Invalid array length") }));
  window.dispatchEvent(new ErrorEvent("error", { message: "ResizeObserver loop completed with undelivered notifications." }));
  window.dispatchEvent(Object.assign(new Event("unhandledrejection"), { reason: new ReferenceError("pear is not defined") }));

  expect(records.map(({ source, name }) => [source, name])).toEqual([
    ["error", "RangeError"],
    ["rejection", "ReferenceError"],
  ]);
  expect(console.error).not.toHaveBeenCalled();
});
