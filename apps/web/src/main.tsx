import { render } from "solid-js/web";
import App from "./App";
import { fadeInDesktopWindow } from "./lib/desktop-window";
import { watchRendererErrors } from "./lib/renderer-errors";

const root = document.getElementById("root")!;
watchRendererErrors();
fadeInDesktopWindow(root);
render(() => <App />, root);
