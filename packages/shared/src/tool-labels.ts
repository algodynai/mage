/** Browser-safe helpers that turn raw tool calls into friendly one-line labels. */

export const TOOL_LABEL_MAX_LENGTH = 80;
const ARG_VALUE_MAX_LENGTH = 60;
const PLACEHOLDER_PATTERN = /\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

export type ToolLabelTemplates = Record<string, string>;

/** Core tools with built-in argument-aware labels; never templated. */
const BUILTIN_TOOLS = new Set(["bash", "read", "edit", "write", "grep", "find", "agent_update_instructions", "shared_update_system_file"]);

export function isBuiltinTool(name: string): boolean {
  return BUILTIN_TOOLS.has(name.toLowerCase());
}

const CLI_ALIASES = new Map([
  ["read_file", "read"], ["view_file", "read"],
  ["write_file", "write"], ["create_file", "write"],
  ["edit_file", "edit"],
  ["run_command", "bash"], ["shell", "bash"], ["exec", "bash"],
  ["rg", "grep"], ["grep_search", "grep"],
  ["glob", "find"], ["find_by_name", "find"],
  ["list", "ls"],
]);

export function normalizeToolName(name: string): string {
  const lower = name.toLowerCase();
  return lower.startsWith("str_replace") ? "edit" : CLI_ALIASES.get(lower) ?? lower;
}

function truncateText(value: string, max: number): string {
  const singleLine = value.replace(/\s+/g, " ").trim();
  return singleLine.length > max
    ? `${singleLine.slice(0, Math.max(0, max - 1))}…`
    : singleLine;
}

function words(value: string): string {
  return value
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_\-\s]+/g, " ")
    .trim()
    .toLowerCase();
}

/** `mcp__claap__list_workspaces` → "Claap · list workspaces". */
export function humanizeToolName(name: string): string {
  const mcp = /^mcp__(.+?)__(.+)$/.exec(name);
  if (mcp) {
    const server = words(mcp[1]);
    const tool = words(mcp[2]);
    return `${server.charAt(0).toUpperCase()}${server.slice(1)} · ${tool}`;
  }
  const text = words(name);
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function stringArg(args: unknown, key: string): string | undefined {
  if (!args || typeof args !== "object") return undefined;
  const value = (args as Record<string, unknown>)[key];
  return typeof value === "string" && value.trim() ? value : undefined;
}

function stringifyArg(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  let text: string;
  if (typeof value === "string") text = value;
  else if (typeof value === "number" || typeof value === "boolean") {
    text = String(value);
  } else {
    try {
      text = JSON.stringify(value) ?? "";
    } catch {
      return undefined;
    }
  }
  text = truncateText(text, ARG_VALUE_MAX_LENGTH);
  return text || undefined;
}

/** Instant label with no stored template: key args for common tools, else humanized name. */
export function fallbackToolLabel(name: string, args: unknown): string {
  const lower = name.toLowerCase();
  if (lower === "agent_update_instructions") return "Updated its instructions";
  if (lower === "shared_update_system_file") {
    const sharedFile = stringArg(args, "file");
    return sharedFile ? `Updated shared file ${truncateText(sharedFile, ARG_VALUE_MAX_LENGTH)}` : "Updated shared file";
  }
  const file = stringArg(args, "path") ?? stringArg(args, "file_path");
  const fileName = file ? (file.split("/").filter(Boolean).at(-1) ?? file) : undefined;
  const command = stringArg(args, "command");
  const pattern = stringArg(args, "pattern") ?? stringArg(args, "query");
  if (lower === "bash" && command) {
    return `Ran \`${truncateText(command, ARG_VALUE_MAX_LENGTH)}\``;
  }
  if (lower === "read" && fileName) return `Read ${fileName}`;
  if (lower === "edit" && fileName) return `Edited ${fileName}`;
  if (lower === "write" && fileName) return `Wrote ${fileName}`;
  if ((lower === "grep" || lower === "find") && pattern) {
    return `Searched for ${truncateText(pattern, ARG_VALUE_MAX_LENGTH)}`;
  }
  return `Called tool: ${humanizeToolName(name)}`;
}

/**
 * Clean a model-produced template. Returns null when it is unusable: empty, too
 * long, or referencing placeholders that are not known top-level argument keys.
 */
export function validateToolLabelTemplate(
  raw: string,
  argKeys: readonly string[]
): string | null {
  const template = raw
    .trim()
    .replace(/^["'`]+|["'`]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!template || template.length > TOOL_LABEL_MAX_LENGTH) return null;
  for (const match of template.matchAll(PLACEHOLDER_PATTERN)) {
    if (!argKeys.includes(match[1])) return null;
  }
  return template;
}

/** Fill `{arg}` placeholders; null when any referenced arg is missing. */
export function fillToolLabelTemplate(
  template: string,
  args: unknown
): string | null {
  const record =
    args && typeof args === "object" ? (args as Record<string, unknown>) : {};
  let missing = false;
  const filled = template.replace(PLACEHOLDER_PATTERN, (_all, key: string) => {
    const value = stringifyArg(record[key]);
    if (value === undefined) missing = true;
    return value ?? "";
  });
  return missing ? null : filled;
}

const PRIMARY_ARGUMENTS: Record<string, readonly string[]> = {
  bash: ["command", "cmd"],
  grep: ["pattern", "query"],
  find: ["pattern", "query"],
  ls: ["path", "directory", "dir", "cwd"],
};
const TARGET_ARGUMENTS = ["path", "file_path", "file", "command", "cmd", "pattern", "query", "directory"];

export function toolTarget(args: unknown, name?: string): string | undefined {
  const keys = name && Object.hasOwn(PRIMARY_ARGUMENTS, normalizeToolName(name))
    ? [...PRIMARY_ARGUMENTS[normalizeToolName(name)], ...TARGET_ARGUMENTS] : TARGET_ARGUMENTS;
  for (const key of keys) {
    const value = stringArg(args, key);
    if (value) return value.trim();
  }
  if (!args || typeof args !== "object") return undefined;
  return Object.values(args).find((value): value is string =>
    typeof value === "string" && !!value.trim() && value.length <= ARG_VALUE_MAX_LENGTH)?.trim();
}

function presentBuiltinLabel(name: string, args: unknown): string | undefined {
  const file = stringArg(args, "path") ?? stringArg(args, "file_path") ?? stringArg(args, "file");
  const basename = file?.split("/").filter(Boolean).at(-1);
  const target = toolTarget(args, name);
  switch (name) {
    case "read": return basename ? `Reading ${basename}` : "Reading";
    case "edit": return basename ? `Editing ${basename}` : "Editing";
    case "write": return basename ? `Writing ${basename}` : "Writing";
    case "bash": return target ? `Running ${truncateText(target, ARG_VALUE_MAX_LENGTH)}` : "Running a command";
    case "grep": return target ? `Searching for ${truncateText(target, ARG_VALUE_MAX_LENGTH)}` : "Searching";
    case "find": return target ? `Finding ${truncateText(target, ARG_VALUE_MAX_LENGTH)}` : "Finding files";
    case "ls": return target ? `Listing ${truncateText(target, ARG_VALUE_MAX_LENGTH)}` : "Listing files";
    case "agent_update_instructions": return "Updating instructions";
    case "shared_update_system_file": return file ? `Updating ${truncateText(file, ARG_VALUE_MAX_LENGTH)}` : "Updating shared file";
  }
}

export function toolLabel(
  name: string,
  args: unknown,
  templates?: ToolLabelTemplates,
  options?: { tense?: "past" | "present" }
): string {
  if (options?.tense === "present") {
    const builtIn = presentBuiltinLabel(normalizeToolName(name), args);
    if (builtIn) return builtIn;
  }
  if (isBuiltinTool(name)) return fallbackToolLabel(name, args);
  const template = templates?.[name];
  const filled = template ? fillToolLabelTemplate(template, args) : null;
  if (filled) return filled;
  if (options?.tense !== "present") return fallbackToolLabel(name, args);
  const target = toolTarget(args);
  return [humanizeToolName(name), target && truncateText(target, ARG_VALUE_MAX_LENGTH)].filter(Boolean).join(" · ");
}
