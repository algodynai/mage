/** The only module that imports Mermaid. */
import { state } from "@mermaid-js/diagram-state";
import { sequence } from "@mermaid-js/diagram-sequence";
import mermaid from "@mermaid-js/mermaid-base";
import DOMPurify from "dompurify";

const ready = mermaid.registerPlugins([sequence, state]);
let renders = 0;

export type Drawing = { svg: string; width: number; kind: "Sequence diagram" | "State diagram" };

/** The drawing of a sequence or state diagram. Throws for wrong source and for each other type. */
export async function drawDiagram(source: string, fontFamily: string): Promise<Drawing> {
  await ready;
  // Mermaid measures the text with this font. The colors are CSS variables of the block.
  mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: "base", fontFamily, themeVariables: { fontFamily, fontSize: "13px" },
    // The message, note and actor texts have their own sizes.
    sequence: { actorFontSize: 13, messageFontSize: 13, noteFontSize: 13, actorFontFamily: fontFamily, messageFontFamily: fontFamily, noteFontFamily: fontFamily } });
  // One message can be on the page two times, so each render has its own ID.
  const { svg, width, diagramType } = await mermaid.render(`drawn-diagram-${++renders}`, source);
  return {
    // Strict mode still writes a link for `click … href`. A removed link keeps its text.
    svg: DOMPurify.sanitize(svg, { USE_PROFILES: { svg: true }, FORBID_TAGS: ["a", "image", "style", "foreignObject"] }),
    width: width!,
    kind: diagramType === "sequence" ? "Sequence diagram" : "State diagram",
  };
}
