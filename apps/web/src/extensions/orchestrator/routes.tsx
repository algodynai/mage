import { lazy, type Component } from "solid-js";

const OrchestratorDashboard = lazy(() => import("./OrchestratorRoute"));

export const webRouteExtension: {
  extensionId: string;
  routes: { path: string; component: Component }[];
} = {
  extensionId: "orchestrator",
  routes: [{ path: "/orchestrator", component: OrchestratorDashboard }],
};
