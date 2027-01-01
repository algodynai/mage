import {
  autoClose, isElementNode, parseExpression, split, tokenize, type ASTNode, type ElementNode, type ParseResult,
} from "@openuidev/lang-core";
import { uiLibrary } from "./ui-catalog.js";

const MAX_BYTES = 51_200;
const MAX_DEPTH = 20;
const MAX_NODES = 20_000;
/** Characters of all texts, counted at each use and in each statement: four times the largest source. */
const MAX_CHARACTERS = 200_000;
/** `lang-core` does not export its token types. */
const OPEN_BRACKET_TOKEN = 1;
const BUILTIN_CALL_TOKEN = 35;
/** The functions that a block can use. Their result is a number that is never larger than their input. */
export const OPEN_FUNCTIONS = new Set(["Count", "Sum", "Avg", "Min", "Max", "Round", "Abs", "Floor", "Ceil"]);
/** A number that an operator or a function gives, and a value without a length, count as this many characters. */
const NUMBER_CHARACTERS = 25;
const INPUT_CHARACTERS = 2_000;
/** The place of the variable and of the options in the arguments of each control. */
const CONTROLS: Record<string, { value: number; options?: number }> = {
  Tabs: { value: 1, options: 0 }, Choice: { value: 1, options: 0 }, Select: { value: 2, options: 1 },
  Toggle: { value: 1 }, Slider: { value: 3 }, Input: { value: 1 },
};
/** The runtime reads an object with one of these keys as an expression, an element or an action, and not as data. */
const RUNTIME_KEY = /^(k|type|steps|__.*)$/;
/** The one action that a block can use: the sentence that a `Button` sends. It does nothing before a press. */
const SENTENCE_CALL = "ToAssistant";
const ACTING_CALLS = new Set(["Query", "Mutation", "Action"]);
/** A list of these components holds data only, never a component. */
const DATA_COMPONENTS = new Set(["BarChart", "Compare", "Flow", "LineChart", "Table"]);

/** `text` is the length of the value when an operator turns it into a text. */
type Measure = { nodes: number; depth: number; characters: number; text: number };

class Refused extends Error {}
/** A refusal that a statement can also get when it is only half written. */
class Unfinished extends Refused {}

/** The source without comments, which the parser also removes. A fence line would make the parser drop other lines. */
function withoutComments(source: string): string {
  let quote = "";
  return source.split("\n").map((line) => {
    if (!quote && /^\s*```/.test(line)) throw new Refused();
    for (let index = 0; index < line.length; index++) {
      const character = line[index];
      if (quote) {
        if (character === "\\") index++;
        else if (character === quote) quote = "";
      } else if (character === "\"" || character === "'") quote = character;
      else if (character === "#" || line.startsWith("//", index)) return line.slice(0, index).trimEnd();
    }
    return line;
  }).join("\n");
}

/** The text of a value. A backquote or ">" as an escape cannot start a fence or a message marker in the runtime. */
const quoted = (text: string) => JSON.stringify(text).replace(/[`>]/g, (c) => `\\u00${c.charCodeAt(0).toString(16)}`);

function written(node: ASTNode): string {
  const all = (nodes: ASTNode[]) => nodes.map(written).join(",");
  switch (node.k) {
    case "Str": return quoted(node.v);
    // `Infinity` would read as a name.
    case "Num": return Number.isFinite(node.v) ? String(node.v) : "null";
    case "Bool": return String(node.v);
    case "Ref": case "StateRef": return node.n;
    // Brackets around each operator keep the order that the source had.
    case "BinOp": return `(${written(node.left)} ${node.op} ${written(node.right)})`;
    case "UnaryOp": return `${node.op}(${written(node.operand)})`;
    case "Ternary": return `(${written(node.cond)} ? ${written(node.then)} : ${written(node.else)})`;
    case "Comp": return `${OPEN_FUNCTIONS.has(node.name) || node.name === SENTENCE_CALL ? "@" : ""}${node.name}(${all(node.args)})`;
    case "Arr": return `[${all(node.els)}]`;
    case "Obj": return `{${node.entries.map(([key, value]) => `${quoted(key)}:${written(value)}`).join(",")}}`;
    default: return "null";
  }
}

/**
 * The source without a token at its end that more text can complete: a lone minus sign, a number that stops at its
 * point or exponent, or the first slash of a comment. As they are, the check reads them as something computed.
 */
function withoutHalfToken(source: string): string {
  if (/["']/.test(autoClose(source).text.slice(source.length))) return source;
  return source.replace(/(?<=[[(,:=]\s*)-$|\/$/, "").replace(/(?<![\w.])(-?\d+(?:\.\d+)?)(?:\.|[eE][+-]?)$/, "$1");
}

/** The direct parts of a node. */
function partsOf(node: ASTNode): ASTNode[] {
  switch (node.k) {
    case "Comp": return node.args;
    case "Arr": return node.els;
    case "Obj": return node.entries.map(([, value]) => value);
    case "BinOp": return [node.left, node.right];
    case "UnaryOp": return [node.operand];
    case "Ternary": return [node.cond, node.then, node.else];
    default: return [];
  }
}

/**
 * The node that a name stands for, through other names. Nothing for a name without a statement. `known` keeps the
 * answer for each name, so that many uses of a long chain of names stay fast.
 */
function named(expressions: Map<string, ASTNode>, node: ASTNode | undefined, known: Map<string, ASTNode | undefined>): ASTNode | undefined {
  const chain: string[] = [];
  while (node?.k === "Ref" && !known.has(node.n)) {
    chain.push(node.n);
    // A circle of names ends here. The measure refuses it.
    known.set(node.n, undefined);
    node = expressions.get(node.n);
  }
  const target = node?.k === "Ref" ? known.get(node.n) : node;
  for (const name of chain) known.set(name, target);
  return target;
}

/** A plain value as the start of a variable, also a number with a minus sign. */
const isPlain = (node: ASTNode) => ["Str", "Num", "Bool", "Null"].includes(node.k) ||
  (node.k === "UnaryOp" && node.op === "-" && node.operand.k === "Num");

/**
 * Checks the start values and the option values, and gives the longest text that each variable can hold.
 */
function variables(expressions: Map<string, ASTNode>): Map<string, number> {
  const longest = new Map<string, number>();
  const holds = (name: string, characters: number) =>
    longest.set(name, Math.max(characters, longest.get(name) ?? NUMBER_CHARACTERS));
  const known = new Map<string, ASTNode | undefined>();
  const resolve = (node: ASTNode | undefined) => named(expressions, node, known);
  const seen = new Map<ASTNode, number>();
  /** The longest value of the options that a list, an option or a condition can give. */
  const optionCharacters = (node: ASTNode | undefined): number => {
    const target = resolve(node);
    if (!target) return 0;
    const before = seen.get(target);
    if (before !== undefined) return before;
    seen.set(target, 0);
    let characters = 0;
    if (target.k === "Obj") {
      // Each entry with this key, because the runtime keeps the last one.
      for (const [key, entry] of target.entries) {
        const value = key === "value" ? resolve(entry) : undefined;
        // The control compares and stores these, so they must be known before anything runs.
        if (value && !isPlain(value)) throw new Unfinished();
        if (value?.k === "Str") characters = Math.max(characters, value.v.length);
      }
    } else {
      const parts = target.k === "Arr" ? target.els : target.k === "Ternary" ? [target.then, target.else]
        : target.k === "BinOp" ? [target.left, target.right] : [];
      for (const part of parts) characters = Math.max(characters, optionCharacters(part));
    }
    seen.set(target, characters);
    return characters;
  };
  const walk = (node: ASTNode) => {
    const control = node.k === "Comp" ? CONTROLS[node.name] : undefined;
    if (node.k === "Comp" && control) {
      const options = control.options === undefined ? 0 : optionCharacters(node.args[control.options]);
      const bound = resolve(node.args[control.value]);
      if (bound?.k === "StateRef") {
        holds(bound.n, node.name === "Input" ? INPUT_CHARACTERS : Math.max(options, NUMBER_CHARACTERS));
      }
    }
    partsOf(node).forEach(walk);
  };
  for (const [name, expression] of expressions) {
    if (name.startsWith("$")) {
      // The runtime computes a start value once, so a computed one would show a wrong value later.
      if (!isPlain(expression)) throw new Unfinished();
      holds(name, expression.k === "Str" ? expression.v.length : NUMBER_CHARACTERS);
    }
    walk(expression);
  }
  return longest;
}

/** Throws for a source over a limit, with a name that refers to itself, or with anything that a block cannot do. */
function check(source: string): Map<string, ASTNode> {
  // All tokens, also the ones that are in no statement.
  const tokens = tokenize(autoClose(source).text);
  tokens.forEach((token, index) => {
    if (token.t === BUILTIN_CALL_TOKEN && !((OPEN_FUNCTIONS.has(String(token.v)) || token.v === SENTENCE_CALL) && tokens[index + 1]?.t === OPEN_BRACKET_TOKEN)) {
      throw new Unfinished();
    }
  });
  const statements = split(tokens);
  const expressions = new Map(statements.map(({ id, tokens }) => [id, parseExpression(tokens)]));
  // The parser does not always keep the last definition of a name, so a second one would pass this check unseen.
  if (expressions.size !== statements.length) throw new Refused();
  // A function outside each statement is not written again, so it would pass unseen.
  const calls = (all: { t: number }[]) => all.filter(({ t }) => t === BUILTIN_CALL_TOKEN).length;
  if (calls(tokens) !== statements.reduce((count, statement) => count + calls(statement.tokens), 0)) throw new Unfinished();
  const longest = variables(expressions);
  const measured = new Map<string, Measure | "measuring">();
  const measureName = (name: string, expression: ASTNode): Measure => {
    const known = measured.get(name);
    if (known === "measuring") throw new Refused();
    if (known) return known;
    measured.set(name, "measuring");
    const inner = measure(expression);
    // A name for a name costs one step more at each use.
    const result = expression.k === "Ref" ? { ...inner, nodes: inner.nodes + 1 } : inner;
    measured.set(name, result);
    return result;
  };
  const measure = (node: ASTNode): Measure => {
    const parts = partsOf(node);
    const computed = node.k === "BinOp" || node.k === "UnaryOp" || node.k === "Ternary" ||
      (node.k === "Comp" && (OPEN_FUNCTIONS.has(node.name) || node.name === SENTENCE_CALL));
    switch (node.k) {
      case "Str": return { nodes: 1, depth: 0, characters: node.v.length, text: node.v.length };
      case "Num": case "Bool": case "Null": case "Arr": case "BinOp": case "UnaryOp": case "Ternary": break;
      case "StateRef": {
        const characters = longest.get(node.n) ?? NUMBER_CHARACTERS;
        return { nodes: 1, depth: 0, characters, text: characters };
      }
      case "Ref": {
        const expression = expressions.get(node.n);
        return expression ? measureName(node.n, expression) : { nodes: 1, depth: 0, characters: 0, text: NUMBER_CHARACTERS };
      }
      case "Comp":
        if (ACTING_CALLS.has(node.name) || node.fn) throw new Refused();
        break;
      case "Obj":
        if (node.entries.some(([key]) => RUNTIME_KEY.test(key))) throw new Refused();
        break;
      // A field or an index of a name, and an assignment.
      default: throw new Unfinished();
    }
    let nodes = 1;
    let depth = 0;
    let characters = 0;
    // Each entry of a list and its comma.
    let text = 0;
    for (const part of parts) {
      const result = measure(part);
      nodes += result.nodes;
      depth = Math.max(depth, result.depth);
      // Both sides of a condition count, and each part as at least one number. This counts a little too much.
      // A part of a condition can be a component, which holds more than its size as a text.
      characters += computed ? Math.max(result.text, result.characters) : result.characters;
      text += result.text + 1;
      if (nodes > MAX_NODES || characters > MAX_CHARACTERS) throw new Refused();
    }
    // A chart writes its unit, its third argument, beside each value.
    if (node.k === "Comp" && node.name === "BarChart" && node.args[2]) {
      characters += measure(node.args[2]).text * measure(node.args[0]).nodes;
      if (characters > MAX_CHARACTERS) throw new Refused();
    }
    if (node.k === "Comp") depth++;
    if (depth > MAX_DEPTH) throw new Refused();
    const size = node.k === "Arr" ? text : computed ? characters : NUMBER_CHARACTERS;
    return { nodes, depth, characters, text: size };
  };
  let nodes = 0;
  let characters = 0;
  for (const [name, expression] of expressions) {
    const result = measureName(name, expression);
    nodes += result.nodes;
    characters += result.characters;
  }
  if (nodes > MAX_NODES || characters > MAX_CHARACTERS) throw new Refused();
  return expressions;
}

/** The program without the statement that the end of a finished reply cuts, and whether it left one out. */
function withoutCutStatement(program: string, unterminated: boolean): { program: string; cut: boolean } {
  const { text, wasIncomplete } = autoClose(program);
  const end = program.trimEnd();
  // A last line that is only a name, or a name and "=", is no statement yet. The closing fence does not change that.
  if (!wasIncomplete && /(^|\n)[ \t]*\w+[ \t]*(=[ \t]*)?$/.test(end)) {
    return { program: end.slice(0, end.lastIndexOf("\n") + 1), cut: true };
  }
  // A call, list or object that closed is complete. A number, name or text at the end can be half.
  if (!wasIncomplete && (!unterminated || /[)\]}]$/.test(end))) return { program, cut: false };
  const last = split(tokenize(text)).at(-1);
  return { program: program.slice(0, last?.start ?? 0), cut: true };
}

/**
 * The parser leaves out a list entry that is a name for nothing, or a component that it cannot build, and the entries
 * after it move. This writes `null` at that place. Returns whether the drawing loses something by this.
 */
function keepPlaces(expressions: Map<string, ASTNode>): boolean {
  const seen = [new Set<ASTNode>(), new Set<ASTNode>()];
  let lost = false;
  const known = new Map<string, ASTNode | undefined>();
  const walk = (node: ASTNode, data: boolean) => {
    if (seen[Number(data)].has(node)) return;
    seen[Number(data)].add(node);
    if (node.k === "Ref") {
      const expression = expressions.get(node.n);
      if (expression) walk(expression, data);
    } else if (node.k === "Comp") {
      for (const part of node.args) walk(part, data || DATA_COMPONENTS.has(node.name));
    } else if (node.k === "Arr") {
      node.els.forEach((element, index) => {
        const value = named(expressions, element, known);
        if (!value || (data && value.k === "Comp" && !OPEN_FUNCTIONS.has(value.name))) lost = true;
        else if (element.k !== "Ref" || value.k !== "Null") return walk(element, data);
        node.els[index] = { k: "Null" };
      });
    } else partsOf(node).forEach((part) => walk(part, data));
  };
  // The parser reads only what the root uses.
  const root = expressions.get("root") ??
    [...expressions.values()].find((expression) => expression.k === "Comp" && expression.name === "Stack");
  if (root) walk(root, false);
  return lost;
}

/**
 * The statements written again, one on each line, so that the runtime reads exactly what the check read. A statement
 * that is still open stays open: the parser allows an unfinished value there.
 */
function rewritten(source: string, expressions: Map<string, ASTNode>): string {
  const program = [...expressions].map(([name, expression]) => `${name} = ${written(expression)}`).join("\n");
  const open = autoClose(source).text.slice(source.length).replace("\\", "").replace("'", '"');
  return open && program.endsWith(open) ? program.slice(0, -open.length) : program;
}

/**
 * The program for the runtime, or null when this slice does not draw the source. The check does not expand
 * a name: the parser does that at each use, so a small source can freeze the page.
 */
export function drawableProgram(source: string, block: { live: boolean; closed: boolean }): { program: string; lost: boolean } | null {
  if (new TextEncoder().encode(source).length > MAX_BYTES) return null;
  try {
    // A finished reply without the closing fence and without a last line break stops inside a line.
    const unterminated = !block.closed && !source.endsWith("\n");
    const whole = withoutComments(source);
    const stripped = block.live || unterminated ? withoutHalfToken(whole) : whole;
    let kept: { program: string; cut: boolean };
    try {
      check(stripped);
      kept = block.live ? { program: stripped, cut: false } : withoutCutStatement(stripped, unterminated);
    } catch (error) {
      // While the reply is written, a half statement at the end waits and is not judged.
      const half = block.live && error instanceof Unfinished && (!stripped.endsWith("\n") || autoClose(stripped).wasIncomplete);
      if (!half) throw error;
      kept = withoutCutStatement(stripped, true);
      if (kept.program === stripped) throw error;
    }
    const expressions = check(kept.program);
    const lost = keepPlaces(expressions);
    return { program: rewritten(kept.program, expressions), lost: kept.cut || lost };
  } catch (error) {
    // Deep brackets overflow the stack of this check and of the parser.
    if (error instanceof Refused || error instanceof RangeError) return null;
    throw error;
  }
}

type Schema = { $ref?: string; items?: Schema; properties?: Record<string, Schema>; required?: string[] };

const definitions = (uiLibrary.toJSONSchema().$defs ?? {}) as Record<string, Schema>;
/** These only hold or set apart other components. */
const CONTAINERS = new Set(["Stack", "Grid", "Panel", "Details"]);

export function childElements(element: ElementNode): ElementNode[] {
  const children = element.props.children;
  return Array.isArray(children) ? children.filter(isElementNode) : [];
}

/**
 * The children by a key that stays when more text arrives: the parser leaves out a part that is not written yet, so
 * positions move. A name that is used twice gives the same ID twice, so the key counts the uses.
 */
export function keyedChildren(element: ElementNode): Map<string, ElementNode> {
  const keyed = new Map<string, ElementNode>();
  const uses = new Map<string, number>();
  for (const child of childElements(element)) {
    const id = `${child.componentId ?? child.statementId}:${child.typeName}`;
    const use = (uses.get(id) ?? 0) + 1;
    uses.set(id, use);
    keyed.set(`${id}:${use}`, child);
  }
  return keyed;
}

export function countParts(element: ElementNode): number {
  if (!CONTAINERS.has(element.typeName)) return 1;
  return childElements(element).reduce((count, child) => count + countParts(child), 0);
}

/** Whether the parser left out an optional prop only, also one of a list entry, so the default is right. */
function isOptionalProp({ component, path }: ParseResult["meta"]["errors"][number]): boolean {
  let schema: Schema | undefined = definitions[component];
  const segments = path.split("/").filter(Boolean);
  for (const [index, segment] of segments.entries()) {
    const resolved: Schema | undefined = schema?.$ref ? definitions[schema.$ref.replace("#/$defs/", "")] : schema;
    if (/^\d+$/.test(segment)) schema = resolved?.items;
    else if (index === segments.length - 1) return !!resolved?.properties?.[segment] && !resolved.required?.includes(segment);
    else schema = resolved?.properties?.[segment];
  }
  return false;
}

/** Whether the parser could not give all that the source says. */
export function lostParts(meta: ParseResult["meta"] | undefined): boolean {
  return !!meta && (meta.unresolved.length > 0 || meta.errors.some((error) => !isOptionalProp(error)));
}

/** An entry that the parser left out moves values: one of the list that gives them their places, or a value of a row. */
const LOST_PLACE = /^\/(options\/\d+|columns\/\d+|labels\/\d+|rows\/\d+\/values\/\d+|series\/\d+(\/(name|values)(\/\d+)?)?|links\/\d+(\/(from|to))?)$/;

/** The statement of a component. An inline one has only its component ID, which starts with the statement. */
const statementOf = (element: ElementNode) => element.componentId?.split(".")[0] ?? element.statementId;

/** Whether the entries of a Compare, Table, BarChart, LineChart or Flow can stand at a wrong place, by the errors of the parser. */
export function movedPlaces(meta: ParseResult["meta"] | undefined): (element: ElementNode) => boolean {
  const moved = new Set(meta?.errors.filter((error) => LOST_PLACE.test(error.path))
    .map((error) => `${error.component}:${error.statementId}`));
  return (element) => moved.has(`${element.typeName}:${statementOf(element)}`);
}
