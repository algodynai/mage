import type { LeadDefault, LeadModel } from "@mage/shared/types";
import { reasoningLabel } from "../agent-management/ModelField";
import { cliTargets } from "../SubagentProfileDialog";

/**
 * What a project runs on, in one line: the model ID and the thinking level, with the name of a CLI first. It needs no
 * model list, because that read can start each CLI.
 */
export function leadModelText(own: LeadModel | undefined, lead: LeadDefault) {
  const { runtime, model } = own?.model ?? lead.model;
  const thinking = own?.thinking ?? lead.thinking;
  const cli = runtime && (Object.values(cliTargets).find((target) => target.runtime === runtime)?.label ?? runtime);
  const id = cli && model === "default" ? undefined : model.slice(model.lastIndexOf("/") + 1);
  const text = [cli, id, thinking && reasoningLabel(thinking)].filter(Boolean).join(" · ");
  return own?.model || own?.thinking ? text : `${text} (default)`;
}
