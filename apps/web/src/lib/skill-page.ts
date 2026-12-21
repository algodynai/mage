import type { GatewayName } from "../api/gateway";
import { skillsCategoryPath, type SkillDetail, type SkillRow, type SkillShare } from "../api/skills";
import type { IconName } from "../components/ui/Icon";

const CODE_EXTENSIONS = new Set([
  "js", "mjs", "cjs", "jsx", "ts", "mts", "cts", "tsx", "py", "sh", "bash", "zsh", "json", "yaml", "yml",
  "html", "htm", "css", "scss", "xml", "toml", "ini", "sql", "rb", "go", "rs", "java", "c", "h", "cpp", "cs",
]);

const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif", "svg", "webp"]);

/** The Files row glyph for one skill file path. */
export function skillFileIcon(path: string): IconName {
  const name = path.split("/").pop() ?? path;
  const dot = name.lastIndexOf(".");
  const extension = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
  if (extension === "md" || extension === "txt") return "file-text";
  if (CODE_EXTENSIONS.has(extension)) return "file-code";
  if (IMAGE_EXTENSIONS.has(extension)) return "image";
  return "file";
}

/** The list a skill page returns to, following the sidebar category rule. */
export function skillBackLink(skill: Pick<SkillRow, "kind" | "canManage" | "agentId" | "agentName">, gateway: GatewayName): { label: string; href: string } {
  if (skill.kind === "agent") {
    const label = skill.agentName ?? skill.agentId ?? "All agents";
    const href = skill.agentId ? skillsCategoryPath({ view: "agents", agent: skill.agentId }, gateway) : skillsCategoryPath({ view: "agents" }, gateway);
    return { label, href };
  }
  if (skill.kind === "user" && !skill.canManage) {
    return { label: "Shared with me", href: skillsCategoryPath({ view: "shared" }, gateway) };
  }
  return { label: "Your skills", href: skillsCategoryPath({ view: "yours" }, gateway) };
}

export function formatSkillSize(size: number): string {
  return size < 1024 ? `${size} bytes` : `${(size / 1024).toFixed(1)} KB`;
}

export function skillSize(files: ReadonlyArray<{ size: number }>): string {
  return formatSkillSize(files.reduce((total, file) => total + file.size, 0));
}

const dateFormat = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** Month short, day, hour:minute. The gateway sends epoch milliseconds, older answers may send an ISO string. */
export function formatSkillDate(value: string | number | null | undefined): string | undefined {
  if (value === null || value === undefined || value === "") return undefined;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return undefined;
  return dateFormat.format(date);
}

function shareNoun(shares: SkillShare[] | undefined, names: Map<string, string> | undefined, multiUser: boolean): string | undefined {
  if (!multiUser || !shares?.length) return undefined;
  if (shares.some((share) => share.kind === "all")) return "share with everyone";
  const users = shares.filter((share): share is Extract<SkillShare, { kind: "user" }> => share.kind === "user");
  if (!users.length) return undefined;
  const first = names?.get(users[0].id);
  if (!first || users.some((share) => !names?.get(share.id))) {
    return `share with ${users.length} ${users.length === 1 ? "person" : "people"}`;
  }
  if (users.length === 1) return `share with ${first}`;
  const others = users.length - 1;
  return `shares with ${first} and ${others} ${others === 1 ? "other" : "others"}`;
}

function stopUsingSentence(names: string[]): string | undefined {
  if (!names.length) return undefined;
  if (names.length === 1) return `${names[0]} stops using it.`;
  if (names.length === 2) return `${names[0]} and ${names[1]} stop using it.`;
  const others = names.length - 2;
  return `${names[0]}, ${names[1]} and ${others} ${others === 1 ? "other" : "others"} stop using it.`;
}

/** What goes with a deleted skill: versions, shares and the caller’s agents that stop using it. */
export function deleteSkillBody(input: {
  versions?: number;
  shares?: SkillShare[];
  shareNames?: Map<string, string>;
  multiUser: boolean;
  agents?: string[];
}): string {
  const versionNoun = input.versions !== undefined && input.versions > 1 ? `${input.versions} versions` : undefined;
  const share = shareNoun(input.shares, input.shareNames, input.multiUser);
  const gone = versionNoun && share
    ? `Its ${versionNoun} and its ${share} go too.`
    : versionNoun
      ? `Its ${versionNoun} go too.`
      : share
        ? `Its ${share} ${share.startsWith("shares ") ? "go" : "goes"} too.`
        : undefined;
  const agents = stopUsingSentence(input.agents ?? []);
  return [gone, agents, "This can’t be undone."].filter(Boolean).join(" ");
}

export function skillDetailAccess(skill: SkillDetail, multiUser: boolean): boolean {
  return multiUser && skill.kind === "user";
}
