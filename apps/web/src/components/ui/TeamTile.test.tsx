// @vitest-environment jsdom
import { render } from "solid-js/web";
import { afterEach, expect, it } from "vitest";
import { TeamTile } from "./TeamTile";

let dispose: (() => void) | undefined;
afterEach(() => { dispose?.(); document.body.replaceChildren(); });

function tile(props: Parameters<typeof TeamTile>[0], theme?: "dark") {
  const host = document.createElement("div");
  if (theme) host.dataset.theme = theme;
  document.body.append(host);
  dispose = render(() => <TeamTile {...props} />, host);
  return host.firstElementChild as HTMLElement;
}

it("is decorative: hidden from screen readers, with the team's icon inside", () => {
  const el = tile({ color: "#3b82f6", icon: "fa-rocket" });
  expect(el.getAttribute("aria-hidden")).toBe("true");
  expect(el.querySelectorAll("svg")).toHaveLength(1);
});

it("passes the team's hue to the CSS, the same in light and dark", () => {
  const light = Number(tile({ color: "#3b82f6", icon: null }).style.getPropertyValue("--team-hue"));
  expect(light).toBeCloseTo(259.8, 0);
  dispose?.();
  expect(Number(tile({ color: "#3b82f6", icon: null }, "dark").style.getPropertyValue("--team-hue"))).toBe(light);
});

it.each([null, "#6b7280", "gray"])("gives a team with color %s no hue, so it draws gray", (color) => {
  expect(tile({ color, icon: "fa-users" }).style.getPropertyValue("--team-hue")).toBe("");
});

it("supports the 44 px size used by the team preview", () => {
  const el = tile({ color: "#3b82f6", icon: "rocket", size: 44 });
  expect(el.style.width).toBe("44px");
  expect(el.style.height).toBe("44px");
  expect(el.style.getPropertyValue("--team-glyph")).toBe("20px");
});

it("draws the 16 px glyph in the 20 px picker tile, like the mockup", () => {
  const el = tile({ color: "#3b82f6", icon: "rocket", size: 20 });
  expect(el.style.width).toBe("20px");
  expect(el.style.height).toBe("20px");
  expect(el.style.getPropertyValue("--team-glyph")).toBe("16px");
});

