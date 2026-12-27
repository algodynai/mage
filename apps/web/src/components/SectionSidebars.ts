import { lazy, type Accessor, type Component } from "solid-js";
import type { Location } from "@solidjs/router";
import type { SectionId } from "../lib/sections";
import { AgentSidebar } from "./AgentSidebar";

const LazySkillsSidebar = lazy(async () => ({ default: (await import("./SkillsSidebar")).SkillsSidebar }));
const LazyDashboardsSidebar = lazy(async () => ({ default: (await import("./DashboardsSidebar")).DashboardsSidebar }));
const LazyArtifactsSidebar = lazy(async () => ({ default: (await import("./ArtifactsSidebar")).ArtifactsSidebar }));
const LazySettingsSidebar = lazy(async () => ({ default: (await import("./SettingsSidebar")).SettingsSidebar }));

export type SectionSidebarProps = {
  /** True while the sidebar is hidden (collapsed and not peeking). */
  collapsed: Accessor<boolean>;
  /** False when this sidebar is peeking over another section's page. */
  isCurrentSection: boolean;
  pendingLocation?: Accessor<Pick<Location, "pathname" | "search"> | undefined>;
  /** Call after the user picks an item, so the shell can close a drawer or peek. */
  onSelect?: () => void;
};

/**
 * The sidebar each section shows next to the rail. A section without an entry has none and its page
 * uses the full width. A later slice adds its sidebar here and touches nothing else.
 */
export const sectionSidebars: Partial<Record<SectionId, Component<SectionSidebarProps>>> = {
  chats: AgentSidebar,
  skills: LazySkillsSidebar,
  dashboards: LazyDashboardsSidebar,
  artifacts: LazyArtifactsSidebar,
  settings: LazySettingsSidebar,
};
