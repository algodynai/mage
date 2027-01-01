// @vitest-environment jsdom
import { getByRole, getByText, waitFor } from "@testing-library/dom";
import { render } from "solid-js/web";
import { afterEach, expect, it, vi } from "vitest";
import { MessageBody } from "./MessageBody";

// The layout library of a Flow cannot load, and the library of a Diagram never arrives.
vi.mock("./drawn-block/flow-layout", () => { throw new Error("Failed to fetch dynamically imported module"); });
vi.mock("./drawn-block/diagram-mermaid", () => new Promise(() => {}));

let dispose: (() => void) | undefined;
afterEach(() => { dispose?.(); document.body.replaceChildren(); });

it("keeps the other parts while a library loads, and leaves out only a component whose library does not load", async () => {
  const source = 'root = Stack([h, f, d])\nh = Heading("Seed order")\nf = Flow([{id: "a", label: "Shed"}], [])\nd = Diagram("sequenceDiagram\\n A->>B: hi")';
  dispose = render(() => <MessageBody class="answer" text={"```openui-lang\n" + source + "\n```"} drawing={{ live: false }} />, document.body);
  await waitFor(() => getByText(document.body, "A part of this visual could not be drawn."));
  expect(getByRole(document.body, "heading", { name: "Seed order" })).toBeTruthy();
  expect(getByText(document.body, "Drawing…")).toBeTruthy();
  expect(document.body.textContent).not.toContain("Shed");
});
