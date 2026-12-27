/** Renders the Markdown window page. The source arrives as inert JSON data. */
import { followLinks, markdownBody, mountMermaid } from "./markdown.js";

const main = document.querySelector("main")!;
try {
  main.innerHTML = markdownBody(JSON.parse(document.getElementById("markdown-source")!.textContent!) as string);
  followLinks((url) => window.open(url, "_blank", "noopener,noreferrer"));
  if (main.querySelector("pre > code.language-mermaid")) mountMermaid();
} catch {
  main.textContent = "Could not show this file";
}
