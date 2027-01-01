import { createResource, Show, Suspense } from "solid-js";
import { shown } from "@mage/shared/ui-values";
import type { DrawnProps } from "./drawn-components";
import { DrawingNote } from "./drawn-notes";

/** The smallest text of a drawing: 11 of its 13 px. A diagram that is wider than this scrolls. */
const SMALLEST = 11 / 13;

/** Draws when the block is complete, so that Mermaid never reads half a source. */
export function Diagram(component: DrawnProps) {
  return <Show when={component.complete} fallback={<DrawingNote />}>{(_) => {
    const source = () => shown(component.props.mermaid);
    // The Mermaid library loads with the first Diagram. Its errors reach the boundary of this component.
    const [drawing] = createResource(source, async (code) => {
      const { drawDiagram } = await import("./diagram-mermaid");
      return drawDiagram(code, getComputedStyle(document.documentElement).getPropertyValue("--font").trim() || "sans-serif");
    });
    return <Suspense fallback={<DrawingNote />}>
      <Show when={drawing()}>{(current) => <>
        <div class="g-diagram" tabindex="0" role="group" aria-label={current().kind}>
          <div aria-hidden="true" innerHTML={current().svg}
            style={{ "--natural": `${current().width}px`, "--smallest": `${current().width * SMALLEST}px` }} />
        </div>
        <div class="g-hidden g-diagram-text">{current().kind}<pre>{source()}</pre></div>
      </>}</Show>
    </Suspense>;
  }}</Show>;
}
