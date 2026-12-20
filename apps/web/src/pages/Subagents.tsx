import { SettingsPage } from "../components/settings";
import { SubagentsSettings } from "../components/SubagentsSettings";

export default function Subagents() {
  return <SettingsPage title="Subagents" lead="Models your agents can hand work to. Agents see your profiles first, then the built-in models.">
    <SubagentsSettings place="this computer" />
  </SettingsPage>;
}
