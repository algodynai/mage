// @vitest-environment jsdom
import { expect, it } from "vitest";
import { captureFeedScroll } from "./feed-scroll";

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
