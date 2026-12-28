// @vitest-environment jsdom
import { expect, it } from "vitest";
import { captureFeedScroll, centerFeedMessage } from "./feed-scroll";

/** jsdom has no layout, so it reports no client rect for any element. */
function visible(element: HTMLElement) {
  element.getClientRects = () => [element.getBoundingClientRect()] as unknown as DOMRectList;
}

/** The screen-reader line of a direct chat: the last child, 1px tall, at the top of the transcript. */
function appendAnnounce(container: HTMLElement) {
  const announce = document.createElement("p");
  announce.getBoundingClientRect = () => new DOMRect(0, -container.scrollTop, 1, 1);
  visible(announce);
  container.append(announce);
}

/** Rows of 100px in a 200px view. `above` is content that joins before the first row. */
function feed(above: { height: number }) {
  const container = document.createElement("div");
  let scrollTop = 0;
  Object.defineProperties(container, {
    clientHeight: { value: 200 },
    scrollHeight: { get: () => 1000 + above.height },
    scrollTop: { get: () => scrollTop, set: (value: number) => { scrollTop = value; } },
  });
  for (let index = 0; index < 10; index++) {
    const row = document.createElement("div");
    row.dataset.feedMessage = `m_${index}`;
    row.getBoundingClientRect = () => new DOMRect(0, above.height + index * 100 - scrollTop, 100, 100);
    visible(row);
    container.append(row);
  }
  return container;
}

it("keeps the visible row in place, plus a scroll made before the restore", () => {
  const above = { height: 0 };
  const container = feed(above);
  container.scrollTop = 400;
  const restore = captureFeedScroll(container)!;
  above.height = 50;
  restore();
  expect(container.scrollTop).toBe(450);

  const again = captureFeedScroll(container)!;
  container.scrollTop -= 120;
  above.height = 90;
  again();
  expect(container.scrollTop).toBe(370);
});

it("adds no padding for a jump to a message with enough content below it", () => {
  const container = feed({ height: 0 });
  appendAnnounce(container);
  centerFeedMessage(container, "m_4");
  expect(container.scrollTop).toBe(350);
  expect(container.style.paddingBlockEnd).toBe("");
});

it("adds only the padding that centers a jump to the last message", () => {
  const container = feed({ height: 0 });
  appendAnnounce(container);
  centerFeedMessage(container, "m_9");
  expect(container.scrollTop).toBe(850);
  expect(container.style.paddingBlockEnd).toBe("50px");
});
