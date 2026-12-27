import type { GatewayName } from "../api/gateway";

/** Link of one skill page. The gateway stays in the address, so a link, a reload, and Back keep it. */
export const skillPath = (id: string, gateway?: GatewayName) => `/skills/${encodeURIComponent(id)}${gateway === undefined ? "" : `?gateway=${encodeURIComponent(gateway)}`}`;
export const skillsPath = (gateway?: GatewayName) => `/skills${gateway === undefined ? "" : `?gateway=${encodeURIComponent(gateway)}`}`;

export type SkillsCategory = { view: "yours" | "shared" } | { view: "agents"; agent?: string };

export function skillsCategory(search: URLSearchParams): SkillsCategory {
  const view = search.get("view");
  if (view === "agents") return { view, agent: search.get("agent") || undefined };
  return { view: view === "shared" ? view : "yours" };
}

export function skillsCategoryPath(category: SkillsCategory, gateway?: GatewayName): string {
  const query = new URLSearchParams();
  if (category.view !== "yours") query.set("view", category.view);
  if (category.view === "agents" && category.agent) query.set("agent", category.agent);
  if (gateway !== undefined) query.set("gateway", gateway);
  return query.size ? `/skills?${query}` : "/skills";
}
