import { describe, expect, it } from "vitest";
import { goToResults, recentResults, type PaletteResult, type ResultSource } from "./results";

const result = (name: string, more: Partial<PaletteResult> = {}): PaletteResult => ({
  key: name, name, what: "Room", face: "hash", large: false, unread: false, needsYou: false, open: false, first: false,
  href: "/x", ...more,
});
const source = (results: PaletteResult[], typedOnly?: boolean): ResultSource => ({ results: () => results, typedOnly });
const names = (results: PaletteResult[]) => results.map((item) => item.name);

describe("recentResults", () => {
  it("lists all chats but the open one, newest message first, without a message last", () => {
    const list = recentResults([
      source([result("quiet"), result("old", { at: 10 })]),
      source([result("open", { at: 99, open: true }), result("new", { at: 50 })]),
    ]);
    expect(names(list)).toEqual(["new", "old", "quiet"]);
  });

  it("leaves out a source that shows only when the person types", () => {
    const command = source([result("New room", { at: 100 })], true);
    expect(names(recentResults([command, source([result("web", { at: 1 })])]))).toEqual(["web"]);
    expect(names(goToResults([command], "new"))).toEqual(["New room"]);
  });
});

describe("goToResults", () => {
  const agent = (name: string, at?: number) => result(name, { at, first: true });
  const thread = (name: string, owner: string, at?: number) => result(name, { at, owner });
  const chats = [source([
    thread("New sidebar", "Jony", 90), thread("Jony notes", "Grug", 20), thread("Pill colors", "Jony", 95),
    agent("Jony", 5), result("jony-room", { at: 80 }), agent("Jonas Jonyson", 1), agent("Grug", 100),
  ])];

  it("puts agents by name first, then other names, then threads of a matching agent, newest first in each step", () => {
    expect(names(goToResults(chats, "jony"))).toEqual(
      ["Jony", "Jonas Jonyson", "jony-room", "Jony notes", "Pill colors", "New sidebar"]);
  });

  it("needs every word, and takes the name of the agent or room into account for threads", () => {
    expect(names(goToResults(chats, "  JONY sidebar "))).toEqual(["New sidebar"]);
    expect(names(goToResults(chats, "jony zzz"))).toEqual([]);
  });

  it("matches the start of a word, and inside a word only from 3 letters", () => {
    expect(names(goToResults(chats, "ru"))).toEqual([]);
    expect(names(goToResults(chats, "rug"))).toEqual(["Grug", "Jony notes"]);
    expect(names(goToResults(chats, "s"))).toEqual(["New sidebar"]);
  });
});
