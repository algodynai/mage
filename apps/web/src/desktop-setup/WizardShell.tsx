import type { JSX } from "solid-js";
import { AccessPage } from "../components/AccessPage";
import "./SetupShell.css";

/** The wizard shell: the access-page column, brand row and the wizard footer row under the scrolling column. */
export function WizardShell(props: { wide?: boolean; footer?: JSX.Element; children?: JSX.Element }) {
  return <AccessPage class="ui-access--wizard" wide={props.wide} footer={props.footer}>{props.children}</AccessPage>;
}
