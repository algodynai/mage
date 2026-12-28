import { lazy } from "solid-js";

const OAuthConnectPage = lazy(() => import("./OAuthConnectRoute"));

export const webRouteExtension = {
  extensionId: "googleDrive",
  routes: [{ path: "/connections", component: OAuthConnectPage }],
};
