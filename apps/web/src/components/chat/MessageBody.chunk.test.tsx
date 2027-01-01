// @vitest-environment jsdom
import { getByText, waitFor } from "@testing-library/dom";
import { render } from "solid-js/web";
import { afterEach, expect, it, vi } from "vitest";
import { MessageBody } from "./MessageBody";

// The chunk of the renderer cannot load.
vi.mock("./drawn-block/DrawnBlock", () => { throw new Error("Failed to fetch dynamically imported module"); });

let dispose: (() => void) | undefined;
afterEach(() => { dispose?.(); document.body.replaceChildren(); });

it("shows the fallback and keeps the text when the renderer does not load", async () => {
  dispose = render(() => <MessageBody class="answer" text={"Before.\n\n```openui-lang\nroot = Heading(\"Seed order\")\n```\n\nAfter."}
    drawing={{ live: true }} />, document.body);
  await waitFor(() => getByText(document.body, "This visual could not be drawn."));
  expect(getByText(document.body, "Before.")).toBeTruthy();
  expect(getByText(document.body, "After.")).toBeTruthy();
});
