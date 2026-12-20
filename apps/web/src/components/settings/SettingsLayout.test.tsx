// @vitest-environment jsdom
import { fireEvent, getByRole, queryByRole, within } from "@testing-library/dom";
import { render } from "solid-js/web";
import { afterEach, expect, it, vi } from "vitest";
import { ListGroupLabel, ListRow, ListRows, SettingRow, SettingsSection } from "./SettingsLayout";

let dispose: (() => void) | undefined;
afterEach(() => { dispose?.(); document.body.replaceChildren(); });
const mount = (view: () => unknown) => { dispose = render(view as () => never, document.body); return document.body; };

it("makes a section a region named by its heading, with a count, a control on the right and a help line", () => {
  const add = vi.fn();
  const body = mount(() => <SettingsSection title="Your teams" count={3} help="Teams you belong to on this gateway."
    right={<button type="button" onClick={add}>New team</button>}>Rows</SettingsSection>);
  const section = getByRole(body, "region", { name: "Your teams" });
  expect(getByRole(section, "heading", { level: 2 }).textContent).toBe("Your teams3");
  expect(section.textContent).toContain("Teams you belong to on this gateway.");
  expect(section.textContent).toContain("Rows");
  fireEvent.click(getByRole(section, "button", { name: "New team" }));
  expect(add).toHaveBeenCalledTimes(1);
});

it("shows a setting's label and help on the left and its control on the right", () => {
  const body = mount(() => <SettingRow label="Natural conversations" help="One ongoing conversation per agent."><button type="button" role="switch" aria-checked="true" aria-label="Natural conversations" /></SettingRow>);
  expect(body.textContent).toContain("Natural conversations");
  expect(body.textContent).toContain("One ongoing conversation per agent.");
  expect(getByRole(body, "switch", { name: "Natural conversations" })).toBeTruthy();
});

it("renders extra lines under a setting's help and keeps the ids its control points at", () => {
  const body = mount(() => <SettingRow top
    label={<span id="perm-title">Who can create and edit agents</span>}
    help={<span id="perm-help">Applies to the Agents page.</span>}
    below={<>
      <p id="perm-level" aria-live="polite">Nobody can create or edit agents in the app.</p>
      <p id="perm-lock">Set in mage.json.</p>
    </>}>
    <div role="radiogroup" aria-labelledby="perm-title" aria-describedby="perm-help perm-level perm-lock">
      <button type="button" role="radio" aria-checked="true">Off</button>
    </div>
  </SettingRow>);
  const group = getByRole(body, "radiogroup", { name: "Who can create and edit agents" });
  expect(group.getAttribute("aria-describedby")?.split(" ").map((id) => document.getElementById(id)?.textContent)).toEqual([
    "Applies to the Agents page.",
    "Nobody can create or edit agents in the app.",
    "Set in mage.json.",
  ]);
  const help = document.getElementById("perm-help")!;
  const level = document.getElementById("perm-level")!;
  expect(help.compareDocumentPosition(level) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it("lists rows with a name, version, description, meta line, actions and an extra block", () => {
  const configure = vi.fn();
  const body = mount(() => <ListRows>
    <ListRow icon="terminal" name="Claude Code" version="2.1.4" description="Anthropic’s coding agent." meta="/usr/local/bin/claude"
      actions={<button type="button" onClick={configure}>Configure</button>} extra={<p>Extra details</p>} />
    <ListRow logo="/logos/x-codex.svg" name="Codex" dimmed />
  </ListRows>);
  const rows = within(getByRole(body, "list")).getAllByRole("listitem");
  expect(rows).toHaveLength(2);
  const first = within(rows[0]!);
  expect(first.getByText("Claude Code")).toBeTruthy();
  for (const text of ["2.1.4", "Anthropic’s coding agent.", "/usr/local/bin/claude", "Extra details"]) expect(rows[0]!.textContent).toContain(text);
  fireEvent.click(first.getByRole("button", { name: "Configure" }));
  expect(configure).toHaveBeenCalledTimes(1);
  expect(rows[1]!.textContent).toBe("Codex");
  expect(queryByRole(rows[1]!, "button")).toBeNull();
});

it("replaces a logo that fails to load with the row's fallback icon", () => {
  const body = mount(() => <ListRows><ListRow logo="/missing.svg" icon="plug" name="Broken" /></ListRows>);
  const img = body.querySelector("img")!;
  fireEvent.error(img);
  expect(body.querySelector("img")).toBeNull();
  expect(body.querySelector("svg")?.getAttribute("class")).toContain("lucide-plug");
});

it("draws a custom tile in a row in place of a logo or icon", () => {
  const body = mount(() => <ListRows><ListRow tile={<span data-testid="tile">T</span>} name="Field Notes" /></ListRows>);
  expect(within(body).getByTestId("tile")).toBeTruthy();
});

it("labels a group of rows with an optional count and right-hand text", () => {
  const body = mount(() => <ListGroupLabel icon="server" count={2} right="Superadmin">Mac-Studio</ListGroupLabel>);
  expect(getByRole(body, "heading", { level: 3 }).textContent).toBe("Mac-Studio2Superadmin");
});
