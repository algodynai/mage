import { isElementNode, type ElementNode, type ParseResult } from "@openuidev/lang-core";
import { uiLibrary } from "@mage/shared/ui-catalog";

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
const LOST_PLACE = /^\/(options\/\d+|columns\/\d+|labels\/\d+|rows\/\d+\/values\/\d+)$/;

/** The statement of a component. An inline one has only its component ID, which starts with the statement. */
const statementOf = (element: ElementNode) => element.componentId?.split(".")[0] ?? element.statementId;

/** Whether the values of a Compare, Table or BarChart can stand at a wrong place, by the errors of the parser. */
export function movedPlaces(meta: ParseResult["meta"] | undefined): (element: ElementNode) => boolean {
  const moved = new Set(meta?.errors.filter((error) => LOST_PLACE.test(error.path))
    .map((error) => `${error.component}:${error.statementId}`));
  return (element) => moved.has(`${element.typeName}:${statementOf(element)}`);
}
