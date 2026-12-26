import { SettingsPage } from "../components/settings";
import { SubagentsSettings } from "../components/SubagentsSettings";

export default function Subagents() {
  return <SettingsPage title="Subagents" lead="Models and agents your agents can hand work to.">
    <SubagentsSettings place="this computer" />
  </SettingsPage>;
}
