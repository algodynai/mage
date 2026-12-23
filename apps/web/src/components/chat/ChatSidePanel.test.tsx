// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { fireEvent, getByRole } from "@testing-library/dom";
import { render } from "solid-js/web";
import { ChatSidePanel } from "./ChatSidePanel";

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

it("holds the transcript out of view while the panel edge moves, and frees it at the end", () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  dispose = render(() => <div data-testid="row">
    <div class="messages">
      <div data-feed-message="old" /><div data-feed-message="long"><div class="markdown-content"><p /><p /></div></div>
    </div>
    <ChatSidePanel>Panel</ChatSidePanel>
  </div>, document.body);
  const place = (selector: string, top: number, height: number) => {
    document.querySelector<HTMLElement>(selector)!.getBoundingClientRect = () => new DOMRect(0, top, 1200, height);
  };
  place("[data-testid=row]", 0, 800);
  place(".messages", 0, 800);
  place("[data-feed-message=old]", -9000, 1000);
  place("[data-feed-message=long]", -8000, 8800);
  place("p:first-child", -8000, 6000);
  place("p:last-child", 0, 800);
  window.dispatchEvent(new Event("resize"));
  const held = () => Array.from(document.querySelectorAll<HTMLElement>(".messages *"))
    .filter((element) => element.style.containIntrinsicHeight || element.style.contentVisibility);
  const edge = getByRole(document.body, "separator");
  edge.setPointerCapture = () => {};
  edge.releasePointerCapture = () => {};
  const panel = getByRole(document.body, "complementary");

  fireEvent(edge, new MouseEvent("pointerdown", { bubbles: true, clientX: 600 }));
  expect(held()).toEqual([document.querySelector("[data-feed-message=old]"), document.querySelector("p:first-child")]);
  fireEvent(edge, new MouseEvent("pointermove", { bubbles: true, clientX: 700 }));
  expect(panel.style.width).toBe("500px");
  fireEvent(edge, new MouseEvent("pointerup", { bubbles: true }));
  expect(held()).toEqual([]);
  fireEvent(edge, new MouseEvent("pointermove", { bubbles: true, clientX: 800 }));
  expect(panel.style.width).toBe("500px");
});
