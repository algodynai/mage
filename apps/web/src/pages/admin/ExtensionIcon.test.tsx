// @vitest-environment jsdom
import { fireEvent } from "@testing-library/dom";
import { render } from "solid-js/web";
import { createSignal } from "solid-js";
import { afterEach, expect, it } from "vitest";
import { ExtensionIcon } from "./ExtensionIcon";

let dispose: (() => void) | undefined;
afterEach(() => { dispose?.(); document.body.replaceChildren(); });

it("replaces a logo that fails to load with the puzzle icon, and tries a new logo again", () => {
  const [src, setSrc] = createSignal("/missing.svg");
  dispose = render(() => <ExtensionIcon src={src()} />, document.body);
  fireEvent.error(document.body.querySelector("img")!);
  expect(document.body.querySelector("img")).toBeNull();
  expect(document.body.querySelector("svg")).not.toBeNull();
  setSrc("/present.svg");
  expect(document.body.querySelector("img")?.getAttribute("src")).toBe("/present.svg");
});
