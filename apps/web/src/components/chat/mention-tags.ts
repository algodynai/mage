import { listedMentions } from "@mage/shared/room-mentions";
import "../rooms/MentionPill.css";

/** An agent that a message can mention: `token` follows `@` in the text, `id` is the full ID. */
export type MentionAgent = { token: string; id: string; name: string };

/** Shows each mention of a listed agent in rendered message HTML as a pill with the name of the agent. */
export function tagMentions(html: string, agents: readonly MentionAgent[]): string {
  if (!agents.length || !html.includes("@")) return html;
  const byToken = new Map(agents.map((agent) => [agent.token, agent]));
  const tokens = [...byToken.keys()];
  const template = document.createElement("template");
  template.innerHTML = html;
  // Markdown turns an ID with a dot into an email link. The "@" before it stays as text.
  for (const link of template.content.querySelectorAll('a[href^="mailto:"]')) {
    const before = link.previousSibling?.textContent;
    const text = link.textContent ?? "";
    // Only an automatic link whose whole text is a listed ID. A link that the user wrote stays.
    const automatic = link.getAttribute("href") === "mailto:" + text;
    if (automatic && before?.endsWith("@") && listedMentions("@" + text, tokens)[0]?.length === text.length + 1) link.replaceWith(text);
  }
  template.content.normalize();
  const walker = document.createTreeWalker(template.content, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.parentElement?.closest("code, pre, a")) nodes.push(node as Text);
  }
  for (const node of nodes) {
    const mentions = listedMentions(node.data, tokens);
    if (!mentions.length) continue;
    const parts = document.createDocumentFragment();
    let end = 0;
    for (const { id, index, length } of mentions) {
      const agent = byToken.get(id)!;
      const pill = document.createElement("span");
      pill.className = "room-mention-tag";
      pill.title = agent.id;
      const at = document.createElement("span");
      at.className = "room-mention-at";
      at.textContent = "@";
      pill.append(at, agent.name);
      parts.append(node.data.slice(end, index), pill);
      end = index + length;
    }
    parts.append(node.data.slice(end));
    node.replaceWith(parts);
  }
  return template.innerHTML;
}
