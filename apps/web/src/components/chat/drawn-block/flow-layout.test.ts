import { describe, expect, it } from "vitest";
import { layoutFlow, type FlowBox, type FlowLayout } from "./flow-layout";

const part = (id: string, width = 150, height = 44) => ({ id, width, height });
const word = { width: 60, height: 16 };
const link = (from: string, to: string, back = false) => ({ from, to, label: word, back });
const chain = { nodes: [part("a"), part("b"), part("c")], links: [link("a", "b"), link("b", "c")] };
/** A route with an answer for two links, and one link that skips parts. */
const route = {
  nodes: [part("widget"), part("zendesk"), part("bot", 220), part("team")],
  links: [link("widget", "zendesk"), link("zendesk", "bot"), link("bot", "zendesk", true), link("zendesk", "widget", true),
    link("bot", "team"), link("team", "widget", true)],
};

const overlap = (a: FlowBox, b: FlowBox) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/** No part on another one, no label on a part or another label, and all of it inside the drawing. */
function expectClear({ nodes, links, width, height }: FlowLayout) {
  const labels = links.flatMap((entry) => entry.label ?? []);
  const boxes = [...nodes, ...labels];
  for (const [index, box] of boxes.entries()) {
    for (const other of boxes.slice(index + 1)) expect(overlap(box, other), JSON.stringify([box, other])).toBe(false);
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    expect(box.y + box.height).toBeLessThanOrEqual(height);
  }
}

const centers = (layout: FlowLayout, axis: "x" | "y") =>
  layout.nodes.map((node) => Math.round(axis === "x" ? node.x + node.width / 2 : node.y + node.height / 2));
/** The x of each point of a path. */
const xs = (path: string) => [...path.matchAll(/(-?[\d.]+),/g)].map((match) => Number(match[1]));

describe("layoutFlow", () => {
  it("goes from left to right when that fits the width, else from top to bottom", () => {
    const wide = layoutFlow(chain, 900);
    expect(wide.direction).toBe("LR");
    expect(new Set(centers(wide, "y")).size).toBe(1);
    expect(wide.width).toBeLessThanOrEqual(900);
    const narrow = layoutFlow(chain, 320);
    expect(narrow.direction).toBe("TB");
    expect(new Set(centers(narrow, "x")).size).toBe(1);
    expect(narrow.width).toBeLessThanOrEqual(320);
    expectClear(wide);
    expectClear(narrow);
  });

  it("keeps one column, runs an answer beside its link and a link that skips parts down the left side", () => {
    const layout = layoutFlow(route, 358);
    expectClear(layout);
    expect(new Set(centers(layout, "x")).size).toBe(1);
    const center = centers(layout, "x")[0];
    const [there, , , reply, , long] = layout.links;
    // Two straight lines, one on each side of the middle, with their labels outside.
    expect(new Set(xs(there.path)).size).toBe(1);
    expect(new Set(xs(reply.path)).size).toBe(1);
    expect(xs(reply.path)[0]).toBeLessThan(center);
    expect(xs(there.path)[0]).toBeGreaterThan(center);
    expect(reply.label!.x + reply.label!.width).toBeLessThan(xs(reply.path)[0]);
    expect(there.label!.x).toBeGreaterThan(xs(there.path)[0]);
    const left = Math.min(...layout.nodes.map((node) => node.x));
    expect(Math.min(...xs(long.path))).toBeLessThan(left);
    expect(long.path).toContain("Q");
  });

  it("gives the side lane more air when the width has room for it, with the parts still centred", () => {
    const tight = layoutFlow(route, 0);
    const roomy = layoutFlow(route, 900);
    expectClear(roomy);
    // From the label on the lane to the nearest other part or label.
    const clear = ({ nodes, links }: FlowLayout) => {
      const lane = links[5].label!;
      const others = [...nodes, ...links.slice(0, 5).flatMap((entry) => entry.label ?? [])];
      return Math.min(...others.map((box) => box.x)) - (lane.x + lane.width);
    };
    expect(Math.round(clear(tight))).toBe(8);
    expect(Math.round(clear(roomy))).toBe(28);
    // The same air on the right, so the column does not move in its block.
    expect(roomy.width).toBe(tight.width + 40);
    expect(centers(roomy, "x")[0]).toBe(centers(tight, "x")[0] + 20);
    // With less room, it takes only what there is.
    expect(layoutFlow(route, tight.width + 10).width).toBe(tight.width + 10);
  });

  it("draws a path for circles, for a link from a part to itself and for links of one pair", () => {
    const circle = {
      nodes: [part("a"), part("b"), part("c")],
      links: [link("a", "b"), link("b", "c"), link("c", "a"), link("b", "b"), link("a", "b"), link("a", "b")],
    };
    for (const width of [1_000, 320]) {
      const layout = layoutFlow(circle, width);
      expect(layout.links).toHaveLength(6);
      for (const entry of layout.links) expect(entry.path).toMatch(/^M-?[\d.]+,-?[\d.]+[LQ]/);
      expectClear(layout);
    }
  });

  it("draws a link from a part to itself as a small loop beside that part", () => {
    const input = { nodes: [part("a", 220, 88), part("b", 220, 80)], links: [link("a", "b"), link("b", "b")] };
    for (const width of [900, 320]) {
      const layout = layoutFlow(input, width);
      const node = layout.nodes[1];
      const points = [...layout.links[1].path.matchAll(/(-?[\d.]+),(-?[\d.]+)/g)].map(([, x, y]) => ({ x: Number(x), y: Number(y) }));
      for (const point of points) {
        expect(point.x).toBeGreaterThanOrEqual(node.x);
        expect(point.x).toBeLessThanOrEqual(node.x + node.width + 30);
        expect(point.y).toBeGreaterThanOrEqual(node.y - 30);
        expect(point.y).toBeLessThanOrEqual(node.y + node.height);
      }
      expect(points.length).toBeGreaterThan(2);
      expectClear(layout);
    }
  });

  it("keeps each part of a flow without links free", () => {
    const layout = layoutFlow({ nodes: [part("a"), part("b")], links: [] }, 900);
    expect(layout.direction).toBe("LR");
    expectClear(layout);
  });

  it("places 100 parts and 200 links in less than one second", () => {
    const nodes = Array.from({ length: 100 }, (_, i) => part(`p${i}`));
    const links = Array.from({ length: 200 }, (_, i) => link(`p${i % 100}`, `p${(i * 7 + 1) % 100}`, i % 5 === 0));
    const start = performance.now();
    const layout = layoutFlow({ nodes, links }, 656);
    expect(performance.now() - start).toBeLessThan(1_000);
    for (const [index, node] of layout.nodes.entries()) {
      for (const other of layout.nodes.slice(index + 1)) expect(overlap(node, other)).toBe(false);
    }
  });

  // A time limit would depend on the machine, so this compares two layouts of one graph. The best of three
  // runs leaves out the load of other test files.
  it("costs about one layout for a large flow that cannot fit from left to right", () => {
    const nodes = Array.from({ length: 60 }, (_, i) => part(`p${i}`));
    const links = [...Array.from({ length: 59 }, (_, i) => link(`p${i}`, `p${i + 1}`)), ...Array.from({ length: 101 }, () => link("p0", "p59"))];
    const best = (width: number, direction: string) => Math.min(...[1, 2, 3].map(() => {
      const start = performance.now();
      expect(layoutFlow({ nodes, links }, width).direction).toBe(direction);
      return performance.now() - start;
    }));
    // With no width limit, only the layout from left to right runs.
    const one = best(Number.POSITIVE_INFINITY, "LR");
    expect(best(656, "TB")).toBeLessThan(one * 1.6);
  });

  it("keeps a label of a straight line off a label that stands on a curved line", () => {
    const wide = { width: 132, height: 48 };
    const input = {
      nodes: [part("a", 100, 40), part("b", 100, 40), part("c", 100, 40)],
      links: [{ from: "a", to: "a", label: { width: 40, height: 16 } }, { from: "b", to: "a", label: wide }, { from: "c", to: "a", label: wide }],
    };
    for (const width of [1_000, 320]) expectClear(layoutFlow(input, width));
  });
});
