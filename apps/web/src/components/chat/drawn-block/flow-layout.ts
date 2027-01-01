/** Where the parts, labels and lines of a Flow go. The only module that imports dagre. */
import dagre from "@dagrejs/dagre";

type Size = { width: number; height: number };
type Point = { x: number; y: number };
export type FlowBox = Point & Size;
export type FlowInput = {
  nodes: (Size & { id: string })[];
  /** `label` is the size of the text on the link. */
  links: { from: string; to: string; label?: Size; back?: boolean }[];
};
export type FlowLayout = Size & {
  direction: "LR" | "TB";
  /** Parts and links in the order of the input. A box starts at its top left. */
  nodes: FlowBox[];
  links: { path: string; label?: FlowBox }[];
};

/** A path as its commands, each with its points, so that all of it can move. */
type Command = ["M" | "L" | "Q", ...Point[]];
type Route = { commands: Command[]; label?: FlowBox };

/** The round corner of a link that runs down the side. */
const CORNER = 12;
/** The most air that the lanes at the side get, on top of the least distance. */
const AIR = 20;
/** How far a link from a part to itself stands out. */
const LOOP = 24;

const overlaps = (a: FlowBox, b: FlowBox) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const centered = (at: Point, size: Size): FlowBox => ({ ...size, x: at.x - size.width / 2, y: at.y - size.height / 2 });

/** Smooth through the points that dagre gives. */
function curve(points: Point[]): Command[] {
  const commands: Command[] = [["M", points[0]]];
  if (points.length === 2) return [...commands, ["L", points[1]]];
  for (let index = 1; index < points.length - 1; index++) {
    const [at, next] = [points[index], points[index + 1]];
    commands.push(["Q", at, index === points.length - 2 ? next : { x: (at.x + next.x) / 2, y: (at.y + next.y) / 2 }]);
  }
  return commands;
}

function lay(input: FlowInput, direction: "LR" | "TB", air = 0) {
  const across = direction === "LR";
  const labelled = input.links.some((entry) => entry.label);
  const graph = new dagre.graphlib.Graph({ multigraph: true });
  // With labels, dagre makes room for them between two ranks, on top of this distance.
  graph.setGraph({ rankdir: direction, nodesep: across ? 28 : 36, ranksep: labelled ? (across ? 16 : 13) : 28, edgesep: 14 });
  graph.setDefaultEdgeLabel(() => ({}));
  // A part is known to dagre by its place: an ID of the agent can be a name that an object already has.
  const index = new Map(input.nodes.map((node, at) => [node.id, at]));
  const ends = input.links.map((entry) => [index.get(entry.from)!, index.get(entry.to)!] as const);
  // A link from a part to itself is a loop beside that part, or above it from left to right. The part gets that room.
  const loops = input.nodes.map((_, node) => input.links.filter((__, at) => ends[at][0] === node && ends[at][1] === node));
  const room = loops.map((links) => {
    const labels = links.flatMap((entry) => entry.label ?? []);
    if (!links.length) return { width: 0, height: 0 };
    const width = Math.max(0, ...labels.map((label) => label.width));
    const height = labels.reduce((sum, label) => sum + label.height, 0);
    return across ? { width, height: LOOP + height } : { width: LOOP + width + 6, height };
  });
  input.nodes.forEach((node, at) => graph.setNode(String(at), across
    ? { width: Math.max(node.width, room[at].width), height: node.height + room[at].height }
    : { width: node.width + room[at].width, height: Math.max(node.height, room[at].height) }));
  ends.forEach(([from, to], at) => {
    if (from === to) return;
    const label = input.links[at].label;
    graph.setEdge(String(from), String(to), { width: label ? label.width + 10 : 0, height: label?.height ?? 0, labelpos: "c" }, String(at));
  });
  dagre.layout(graph);
  const nodes = input.nodes.map((node, at) => {
    const { x, y } = graph.node(String(at)) as Point;
    return { x: across ? x : x - room[at].width / 2, y: across ? y + room[at].height / 2 : y, width: node.width, height: node.height };
  });
  const edges = ends.map(([from, to], at) => graph.edge({ v: String(from), w: String(to), name: String(at) }) as Point & { points: Point[] });

  // Links between the same two parts, in both directions.
  const pairs = new Map<string, number[]>();
  ends.forEach(([from, to], at) => {
    if (from === to) return;
    const key = `${Math.min(from, to)}:${Math.max(from, to)}`;
    pairs.set(key, [...pairs.get(key) ?? [], at]);
  });
  const pairOf = ([from, to]: readonly [number, number]) => pairs.get(`${Math.min(from, to)}:${Math.max(from, to)}`)!;

  // One column when each rank has one part. Links that skip a part then run down the left side.
  const ranks = [...new Set(nodes.map((node) => Math.round(node.y)))].sort((a, b) => a - b);
  const column = !across && nodes.length > 1 && ranks.length === nodes.length && [...pairs.values()].every((pair) => pair.length <= 2);
  const skips = ([from, to]: readonly [number, number]) =>
    column && Math.abs(ranks.indexOf(Math.round(nodes[from].y)) - ranks.indexOf(Math.round(nodes[to].y))) > 1;
  if (column) nodes.forEach((node) => { node.x = 0; });

  /** The loop of a link from a part to itself. The labels of one part stand one below the other. */
  const loop = (at: number): Route => {
    const [node] = ends[at];
    const { x, y, width, height } = nodes[node];
    const own = input.links.map((_, other) => other).filter((other) => ends[other][0] === node && ends[other][1] === node);
    const size = input.links[at].label;
    const before = own.slice(0, own.indexOf(at)).reduce((sum, other) => sum + (input.links[other].label?.height ?? 0), 0);
    const total = own.reduce((sum, other) => sum + (input.links[other].label?.height ?? 0), 0);
    if (across) {
      const top = y - height / 2;
      return {
        commands: [["M", { x: x - 8, y: top }], ["Q", { x: x - 16, y: top - LOOP }, { x, y: top - LOOP }],
          ["Q", { x: x + 16, y: top - LOOP }, { x: x + 8, y: top }]],
        label: size && { ...size, x: x - size.width / 2, y: top - LOOP - total + before },
      };
    }
    const right = x + width / 2;
    return {
      commands: [["M", { x: right, y: y - 8 }], ["Q", { x: right + LOOP, y: y - 16 }, { x: right + LOOP, y }],
        ["Q", { x: right + LOOP, y: y + 16 }, { x: right, y: y + 8 }]],
      label: size && { ...size, x: right + LOOP + 4, y: y - total / 2 + before },
    };
  };
  /** A straight line between two parts that face each other, with its label beside it. */
  const straight = (at: number): Route | undefined => {
    const [from, to] = ends[at];
    const pair = pairOf(ends[at]);
    if (pair.length > 2) return;
    const a = nodes[from];
    const b = nodes[to];
    const [main, cross] = across ? ["x", "y"] as const : ["y", "x"] as const;
    const [long, short] = across ? ["width", "height"] as const : ["height", "width"] as const;
    const low = Math.max(a[cross] - a[short] / 2, b[cross] - b[short] / 2) + CORNER;
    const high = Math.min(a[cross] + a[short] / 2, b[cross] + b[short] / 2) - CORNER;
    const between = nodes.some((node, other) => other !== from && other !== to &&
      node[main] > Math.min(a[main], b[main]) && node[main] < Math.max(a[main], b[main]));
    if (low > high || between) return;
    // The two links of one pair run side by side. The answer takes the first place, with its label on that side.
    const answer = pair.find((other) => input.links[other].back) ?? pair[1];
    const first = pair.length === 2 && at === answer;
    const offset = pair.length === 2 ? Math.min(across ? 9 : 14, (high - low) / 2) * (first ? -1 : 1) : 0;
    const line = (low + high) / 2 + offset;
    const direction = Math.sign(b[main] - a[main]);
    const start = a[main] + (direction * a[long]) / 2;
    const end = b[main] - (direction * b[long]) / 2;
    const point = (along: number) => (across ? { x: along, y: line } : { x: line, y: along });
    const size = input.links[at].label;
    let label: FlowBox | undefined;
    if (size) {
      const middle = (start + end) / 2;
      label = across
        ? { ...size, x: middle - size.width / 2, y: pair.length === 2 && !first ? line + 2 : line - 2 - size.height }
        : { ...size, x: first ? line - 6 - size.width : line + 6, y: middle - size.height / 2 };
      // A label that would cover something keeps the place that dagre found. In a column there is no such place.
      if (!column && taken.some((box) => overlaps(box, label!))) return;
    }
    return { commands: [["M", point(start)], ["L", point(end)]], label };
  };

  const loopRoutes = new Map(ends.flatMap(([from, to], at) => (from === to ? [[at, loop(at)] as const] : [])));
  // A link that cannot be straight keeps its curve. Its label then takes room, so the straight ones are placed again.
  const curved = new Set<number>();
  let routes: (Route | undefined)[];
  let taken: FlowBox[];
  for (;;) {
    taken = [...nodes.map((node) => centered(node, node)), ...[...loopRoutes.values()].flatMap((route) => route.label ?? []),
      ...[...curved].flatMap((at) => (input.links[at].label ? centered(edges[at], input.links[at].label!) : []))];
    routes = ends.map((end, at) => {
      if (skips(end) || curved.has(at)) return;
      const route = loopRoutes.get(at) ?? straight(at);
      if (route?.label && !loopRoutes.has(at)) taken.push(route.label);
      return route;
    });
    const failed = ends.flatMap((end, at) => (routes[at] || skips(end) || curved.has(at) ? [] : [at]));
    if (!failed.length) break;
    failed.forEach((at) => curved.add(at));
  }
  // The lanes of the links that skip parts, left of the parts and the labels.
  const far = ends.map((end, at) => [end, at] as const).filter(([end]) => skips(end));
  const side = Math.max(0, ...far.map(([, at]) => input.links[at].label?.width ?? 0)) / 2;
  const edge = Math.min(...taken.map((box) => box.x));
  far.forEach(([[from, to], at], lane) => {
    const a = nodes[from];
    const b = nodes[to];
    const x = edge - 8 - air - Math.max(side, CORNER) - lane * (2 * side + 14);
    const turn = Math.sign(b.y - a.y) * CORNER;
    const size = input.links[at].label;
    routes[at] = {
      commands: [["M", { x: a.x - a.width / 2, y: a.y }], ["L", { x: x + CORNER, y: a.y }], ["Q", { x, y: a.y }, { x, y: a.y + turn }],
        ["L", { x, y: b.y - turn }], ["Q", { x, y: b.y }, { x: x + CORNER, y: b.y }], ["L", { x: b.x - b.width / 2, y: b.y }]],
      label: size && centered({ x, y: (a.y + b.y) / 2 }, size),
    };
  });
  const links = routes.map((route, at): Route => {
    if (route) return route;
    const size = input.links[at].label;
    return { commands: curve(edges[at].points), label: size && centered(edges[at], size) };
  });
  return { nodes: nodes.map((node) => centered(node, node)), links, lanes: far.length > 0 };
}

/** Moves the drawing so that all of it starts at 0, and gives its size. */
function framed({ nodes, links }: ReturnType<typeof lay>, direction: "LR" | "TB", right = 0): FlowLayout {
  const points = [
    ...[...nodes, ...links.flatMap((link) => link.label ?? [])].flatMap((box) => [box, { x: box.x + box.width, y: box.y + box.height }]),
    ...links.flatMap((link) => link.commands.flatMap(([, ...at]) => at)),
  ];
  const left = Math.min(...points.map((point) => point.x)) - 1;
  const top = Math.min(...points.map((point) => point.y)) - 1;
  const round = (value: number) => Math.round(value * 10) / 10;
  const move = <T extends Point>(at: T): T => ({ ...at, x: round(at.x - left), y: round(at.y - top) });
  return {
    direction,
    width: Math.ceil(Math.max(...points.map((point) => point.x)) - left + 1) + right,
    height: Math.ceil(Math.max(...points.map((point) => point.y)) - top + 1),
    nodes: nodes.map(move),
    links: links.map(({ commands, label }) => ({
      path: commands.map(([command, ...at]) => command + at.map(move).map((point) => `${point.x},${point.y}`).join(" ")).join(""),
      label: label && move(label),
    })),
  };
}

/**
 * The least width from left to right: the longest chain of parts. As dagre does, a search from the first part turns
 * each link that closes a circle.
 */
function chainWidth({ nodes, links }: FlowInput): number {
  const index = new Map(nodes.map((node, at) => [node.id, at]));
  const next = nodes.map(() => new Set<number>());
  for (const link of links) if (link.from !== link.to) next[index.get(link.from)!].add(index.get(link.to)!);
  /** The width of the longest chain that starts at a part. Zero while the search is in that part. */
  const widths = new Map<number, number>();
  const from = (at: number): number => {
    const known = widths.get(at);
    if (known !== undefined) return known;
    widths.set(at, 0);
    let after = 0;
    for (const to of next[at]) after = Math.max(after, from(to));
    widths.set(at, nodes[at].width + after);
    return nodes[at].width + after;
  };
  return Math.max(0, ...nodes.map((_, at) => from(at)));
}

/** Left to right when that fits the width, else top to bottom. */
export function layoutFlow(input: FlowInput, width: number): FlowLayout {
  // A large graph takes half a second for each layout, so one that cannot fit is not laid out from left to right.
  if (chainWidth(input) <= width) {
    const across = framed(lay(input, "LR"), "LR");
    if (across.width <= width) return across;
  }
  const column = lay(input, "TB");
  const tight = framed(column, "TB");
  // Room to spare goes to both sides: the lanes move out, and the parts stay centred.
  const air = column.lanes ? Math.min(AIR, Math.floor((width - tight.width) / 2)) : 0;
  return air > 0 ? framed(lay(input, "TB", air), "TB", air) : tight;
}
