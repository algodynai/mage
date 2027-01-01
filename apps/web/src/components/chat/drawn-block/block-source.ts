import { autoClose, parseExpression, split, tokenize, type ASTNode } from "@openuidev/lang-core";

const MAX_BYTES = 51_200;
const MAX_DEPTH = 20;
const MAX_NODES = 20_000;
/** Characters of all texts, counted at each use and in each statement: four times the largest source. */
const MAX_CHARACTERS = 200_000;
/** `lang-core` does not export its token types. */
const STATE_VARIABLE_TOKEN = 18;
const BUILTIN_CALL_TOKEN = 35;
/** The runtime reads an object with one of these keys as an expression, an element or an action, and not as data. */
const RUNTIME_KEY = /^(k|type|steps|__.*)$/;
const ACTING_CALLS = new Set(["Query", "Mutation", "Action"]);
/** A list of these components holds data only, never a component. */
const DATA_COMPONENTS = new Set(["BarChart", "Compare", "Table"]);

type Measure = { nodes: number; depth: number; characters: number };

class Refused extends Error {}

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
    case "Ref": return node.n;
    case "Comp": return `${node.name}(${all(node.args)})`;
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

/** Throws for a source over a limit, with a name that refers to itself, or with anything computed or acting. */
function check(source: string): Map<string, ASTNode> {
  // All tokens, also the ones that are in no statement.
  const tokens = tokenize(autoClose(source).text);
  if (tokens.some(({ t }) => t === STATE_VARIABLE_TOKEN || t === BUILTIN_CALL_TOKEN)) throw new Refused();
  const statements = split(tokens);
  const expressions = new Map(statements.map(({ id, tokens }) => [id, parseExpression(tokens)]));
  // The parser does not always keep the last definition of a name, so a second one would pass this check unseen.
  if (expressions.size !== statements.length) throw new Refused();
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
    let parts: ASTNode[] = [];
    switch (node.k) {
      case "Str": return { nodes: 1, depth: 0, characters: node.v.length };
      case "Num": case "Bool": case "Null": break;
      case "Ref": {
        const expression = expressions.get(node.n);
        return expression ? measureName(node.n, expression) : { nodes: 1, depth: 0, characters: 0 };
      }
      case "Comp":
        if (ACTING_CALLS.has(node.name)) throw new Refused();
        parts = node.args;
        break;
      case "Arr": parts = node.els; break;
      case "Obj":
        if (node.entries.some(([key]) => RUNTIME_KEY.test(key))) throw new Refused();
        parts = node.entries.map(([, value]) => value);
        break;
      default: throw new Refused();
    }
    let nodes = 1;
    let depth = 0;
    let characters = 0;
    for (const part of parts) {
      const result = measure(part);
      nodes += result.nodes;
      depth = Math.max(depth, result.depth);
      characters += result.characters;
      if (nodes > MAX_NODES || characters > MAX_CHARACTERS) throw new Refused();
    }
    // A chart writes its unit, its third argument, beside each value.
    if (node.k === "Comp" && node.name === "BarChart" && node.args[2]) {
      characters += measure(node.args[2]).characters * measure(node.args[0]).nodes;
      if (characters > MAX_CHARACTERS) throw new Refused();
    }
    if (node.k === "Comp") depth++;
    if (depth > MAX_DEPTH) throw new Refused();
    return { nodes, depth, characters };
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
  /** The node that a name stands for, through other names. Nothing for a name without a statement. */
  const target = (node: ASTNode): ASTNode | undefined => node.k === "Ref" ? namedBy(node.n) : node;
  const namedBy = (name: string): ASTNode | undefined => {
    const expression = expressions.get(name);
    return expression && target(expression);
  };
  const walk = (node: ASTNode, data: boolean) => {
    if (seen[Number(data)].has(node)) return;
    seen[Number(data)].add(node);
    if (node.k === "Ref") {
      const expression = expressions.get(node.n);
      if (expression) walk(expression, data);
    } else if (node.k === "Comp") {
      for (const part of node.args) walk(part, data || DATA_COMPONENTS.has(node.name));
    } else if (node.k === "Obj") {
      for (const [, value] of node.entries) walk(value, data);
    } else if (node.k === "Arr") {
      node.els.forEach((element, index) => {
        const value = target(element);
        if (!value || (data && value.k === "Comp")) lost = true;
        else if (element.k !== "Ref" || value.k !== "Null") return walk(element, data);
        node.els[index] = { k: "Null" };
      });
    }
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
    check(stripped);
    const kept = block.live ? { program: stripped, cut: false } : withoutCutStatement(stripped, unterminated);
    const expressions = check(kept.program);
    const lost = keepPlaces(expressions);
    return { program: rewritten(kept.program, expressions), lost: kept.cut || lost };
  } catch (error) {
    // Deep brackets overflow the stack of this check and of the parser.
    if (error instanceof Refused || error instanceof RangeError) return null;
    throw error;
  }
}
