// The triggers of a project: the `project_trigger` tool, and the handoff that wakes the Lead in the project's thread.
import { createHash, randomBytes } from "node:crypto";
import { addHandoffJob, getScheduler, hasSchedulerContext } from "@mage/extension-scheduler";
import { getWebhookCallStore, manageWebhooks, webhookChangeRefusal } from "@mage/extension-webhooks";
import type {
  ExtensionAgentToolContext, ExtensionContext, ExtensionHandoff, HandoffInput, HandoffSource, ScheduleJob, WebhookSettings,
} from "@mage/shared";
import { z } from "zod";
import { projectAccount } from "./access.js";
import type { Project, ProjectStore, Trigger } from "./store.js";
import { shownText } from "./tasks.js";

const EXTENSION = "projects";
const MAX_LABEL = 60;
const MAX_ABOUT = 80;

export const TriggerInputSchema = z.object({
  action: z.enum(["add", "pause", "resume", "remove", "list"]),
  trigger: z.string().trim().optional(),
  kind: z.enum(["schedule", "webhook"]).optional(),
  label: z.string().trim().min(1).max(MAX_LABEL).optional(),
  instruction: z.string().trim().min(1).optional(),
  cron: z.string().trim().min(1).optional(),
  tz: z.string().trim().min(1).optional(),
  startAt: z.string().trim().min(1).optional(),
  runAt: z.string().trim().min(1).optional(),
  script: z.string().trim().min(1).optional(),
}).strict();
type TriggerInput = z.infer<typeof TriggerInputSchema>;

/** What the triggers need of the gateway. */
export type TriggerHost = { context: ExtensionContext; store: ProjectStore };

/** A tick can come before the record of its trigger is saved. It waits for the add. */
const adding = new Map<string, Promise<unknown>>();

const refOf = (project: Project, triggerId: string) => `${project.id}/${triggerId}`;
const multiUser = (context: ExtensionContext) => context.getConfig().extensions?.multiUser?.enabled === true;

async function jobsOf(project: Project): Promise<ScheduleJob[]> {
  return hasSchedulerContext() ? getScheduler().list(project.leadAgentId) : [];
}

const webhookOf = ({ context }: TriggerHost, project: Project, name: string) => {
  const webhooks = context.getAgent(project.leadAgentId)?.webhooks;
  return webhooks && Object.hasOwn(webhooks, name) ? webhooks[name] : undefined;
};

type ShownTrigger = Pick<Trigger, "id" | "kind" | "label"> &
  { state: "on" | "paused" | "waiting_for_approval" | "off"; schedule?: ScheduleJob["schedule"]; webhook?: string; lastRunAt?: string };

const jobOf = (jobs: ScheduleJob[], project: Project, { id, source }: Trigger) =>
  jobs.find((job) => job.id === source && job.handoff?.ref === refOf(project, id));

/** The webhook of a trigger. A webhook that somebody made again under the same name is not it. */
const hookOf = (host: TriggerHost, project: Project, { id, source }: Pick<Trigger, "id" | "source">) => {
  const webhook = webhookOf(host, project, source);
  return webhook?.handoff?.ref === refOf(project, id) ? webhook : undefined;
};

/** False when somebody changed the job or webhook, for example to Team: the owner's trigger has no say over it then. */
const ownedBy = ({ context }: TriggerHost, project: Project, { credentialMode, ownerUserId }: { credentialMode?: string; ownerUserId?: string }) =>
  !multiUser(context) || (credentialMode === "owner" && ownerUserId === project.owner);

async function sourceState(host: TriggerHost, project: Project, trigger: Trigger): Promise<"own" | "theirs" | "gone"> {
  const found = trigger.kind === "schedule" ? jobOf(await jobsOf(project), project, trigger) : hookOf(host, project, trigger);
  if (!found) return "gone";
  return ownedBy(host, project, found) ? "own" : "theirs";
}

/** One trigger as the Lead reads it, or nothing when its job or webhook was deleted elsewhere. */
function shownTrigger(host: TriggerHost, project: Project, trigger: Trigger, jobs: ScheduleJob[], paths: boolean): ShownTrigger[] {
  const { id, kind, source, paused } = trigger;
  const common = { id, kind, label: shownText(trigger.label, paths) };
  if (kind === "schedule") {
    const job = jobOf(jobs, project, trigger) as (ScheduleJob & { state?: { lastRunAtMs?: number } }) | undefined;
    if (!job) return [];
    const last = job.state?.lastRunAtMs;
    // A one-time job that ran is over. Nobody paused it.
    const state = !ownedBy(host, project, job) ? "off" : job.enabled ? "on" : job.schedule.runAt !== undefined && last ? "off" : "paused";
    return [{ ...common, state, schedule: job.schedule, ...(last && { lastRunAt: new Date(last).toISOString() }) }];
  }
  const webhook = hookOf(host, project, trigger);
  if (!webhook) return [];
  const state = !ownedBy(host, project, webhook) ? "off"
    : webhook.pendingApproval ? "waiting_for_approval" : webhook.enabled === false ? "off" : paused ? "paused" : "on";
  const last = getWebhookCallStore(host.context.getDataDir())?.readCall(project.leadAgentId, source)?.at;
  return [{ ...common, state, webhook: source, ...(last && { lastRunAt: last }) }];
}

export async function triggerList(host: TriggerHost, project: Project, paths: boolean) {
  const triggers = await host.store.triggers(project.owner, project.id);
  const jobs = triggers.some((trigger) => trigger.kind === "schedule") ? await jobsOf(project) : [];
  return triggers.flatMap((trigger) => shownTrigger(host, project, trigger, jobs, paths));
}

const managed = (project: Project, call: ExtensionAgentToolContext) => ({
  userId: call.userId ?? (project.owner === "local" ? undefined : project.owner),
  conversation: call.run?.reportConversationRef,
  source: call.run?.source,
});

async function removeSource(
  host: TriggerHost, project: Project, call: ExtensionAgentToolContext, { id, kind, source }: Pick<Trigger, "id" | "kind" | "source">,
) {
  if (kind === "schedule") await getScheduler().remove(project.leadAgentId, source);
  else await manageWebhooks(project.leadAgentId, managed(project, call), {
    action: "delete", name: source, handoff: { to: EXTENSION, ref: refOf(project, id) },
  });
}

async function addTrigger(host: TriggerHost, project: Project, input: TriggerInput, call: ExtensionAgentToolContext, paths: boolean) {
  const { context, store } = host;
  const { kind, label, instruction, cron, tz, startAt, runAt, script } = input;
  if (!kind || !label || !instruction) throw new Error("add needs kind, label and instruction.");
  const agent = context.getAgent(project.leadAgentId)!;
  const id = `tr-${randomBytes(4).toString("hex")}`;
  const handoff = { to: EXTENSION, ref: refOf(project, id) };
  // Mine on a multi-user gateway. A single-user gateway has Team jobs and webhooks only.
  const owner = multiUser(context) ? project.owner : undefined;

  if (kind === "webhook") {
    if (cron || tz || startAt || runAt || script) throw new Error("A webhook takes no cron, tz, startAt, runAt or script. Name a filter script in a prompt file.");
    const refused = webhookChangeRefusal(call);
    if (refused) throw new Error(refused);
    if ((call.config.extensions?.webhooks as { enabled?: boolean } | undefined)?.enabled === false) {
      throw new Error("Webhooks are turned off on this gateway.");
    }
  } else if (runAt !== undefined ? cron !== undefined : !cron || !tz) {
    throw new Error("A schedule needs cron and tz, or runAt.");
  }

  let webhook: WebhookSettings | undefined;
  const add = (async () => {
    let source: string;
    if (kind === "schedule") {
      const job = await addHandoffJob(agent, { name: label, message: instruction, cron, tz, startAt, runAt, script }, owner, handoff);
      source = job.id;
    } else {
      // Other people can see the name, and a name of a service would pick its signature rule.
      source = `project-${randomBytes(4).toString("hex")}`;
      webhook = await manageWebhooks(agent.id, managed(project, call), {
        action: "create", handoff,
        input: { name: source, prompt: instruction, ...(owner && { credentialMode: "owner" }) },
      }) as WebhookSettings;
    }
    try {
      const trigger: Trigger = { id, kind, label, source, createdAt: new Date().toISOString() };
      await store.changeTriggers(project.owner, project.id, (triggers) => [...triggers, trigger]);
    } catch (error) {
      await removeSource(host, project, call, { id, kind, source });
      throw error;
    }
  })();
  adding.set(handoff.ref, add.catch(() => undefined));
  try {
    await add;
  } finally {
    adding.delete(handoff.ref);
  }

  const added = (await triggerList(host, project, paths)).find((trigger) => trigger.id === id);
  if (!webhook) return { trigger: added };
  return {
    trigger: added,
    url: webhook.url,
    link: `/chat/${project.leadAgentId}?panel=webhooks`,
    note: "The webhook is off. Ask the person to: put the URL in the sending service; set the signing secret on the " +
      "Webhooks page (the link), not in this chat; turn the webhook on there.",
  };
}

export async function runTriggerTool(
  host: TriggerHost, project: Project, input: TriggerInput, call: ExtensionAgentToolContext, paths: boolean,
) {
  if (input.action === "list") return { triggers: await triggerList(host, project, paths) };
  if (input.action === "add") return addTrigger(host, project, input, call, paths);
  const found = (await host.store.triggers(project.owner, project.id)).find((trigger) => trigger.id === input.trigger);
  if (!found) throw new Error("This project has no trigger with this ID. Use the action list.");
  const change = (next: (trigger: Trigger) => Trigger[]) => host.store.changeTriggers(project.owner, project.id,
    (triggers) => triggers.flatMap((trigger) => trigger.id === found.id ? next(trigger) : [trigger]));
  const state = await sourceState(host, project, found);
  if (input.action === "remove") {
    // A source that is gone or changed elsewhere stays as it is. It can wake nothing through a removed record.
    if (state === "own") await removeSource(host, project, call, found);
    await change(() => []);
    return { removed: found.id };
  }
  if (state !== "own") {
    throw new Error("The job or webhook of this trigger was changed outside this project. Remove the trigger and add a new one.");
  }
  const paused = input.action === "pause";
  if (found.kind === "schedule") await getScheduler().update(project.leadAgentId, found.source, { enabled: !paused });
  else await change(({ paused: _before, ...trigger }) => [{ ...trigger, ...(paused && { paused }) }]);
  return { trigger: (await triggerList(host, project, paths)).find((trigger) => trigger.id === found.id) };
}

/** The project and trigger that a tick or call wakes now, or nothing. */
async function woken({ context, store }: TriggerHost, source: HandoffSource, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const owner = multiUser(context) ? source.ownerUserId : "local";
  if (!owner || !await projectAccount(context.getConfig(), owner)) return undefined;
  signal?.throwIfAborted();
  await adding.get(source.ref);
  signal?.throwIfAborted();
  const [projectId, triggerId] = source.ref.split("/");
  const project = (await store.list(owner)).find((item) => item.id === projectId);
  signal?.throwIfAborted();
  if (!project || project.leadAgentId !== source.agentId || project.status !== "active") return undefined;
  const lead = context.getAgent(project.leadAgentId);
  if (!lead || lead.extensions?.projects?.enabled === false) return undefined;
  if (!await context.canUserAccessAgent!(owner, project.leadAgentId)) return undefined;
  signal?.throwIfAborted();
  const trigger = (await store.triggers(owner, project.id))
    .find((item) => item.id === triggerId && item.kind === source.kind && item.source === source.id);
  if (!trigger || trigger.paused) return undefined;
  signal?.throwIfAborted();
  // Read again here: somebody can change the job or webhook to Team while its script runs.
  if (await sourceState({ context, store }, project, trigger) !== "own") return undefined;
  signal?.throwIfAborted();
  // A paused schedule is a job that is off. "Run now" of the Jobs panel must wake nothing either.
  if (trigger.kind === "schedule" && !jobOf(await jobsOf(project), project, trigger)?.enabled) return undefined;
  return { project, trigger };
}

/** The instruction first, then the outside text in one block. The random ID keeps that text inside its block. */
function wakeMessage(trigger: Trigger, { instruction, call, scriptResult }: HandoffInput): string {
  const outside = [
    ...(call ? [`Headers:\n${call.headers}`, `Body:\n${call.body}`] : []),
    ...(scriptResult !== undefined ? [`Script result:\n${scriptResult}`] : []),
  ];
  const mark = randomBytes(8).toString("hex");
  return [
    instruction.trim(),
    `(Mage: the ${trigger.kind} trigger "${trigger.label}" woke this project. This message is not from the person.)`,
    ...(outside.length ? [`<<<outside text ${mark}>>>\n${outside.join("\n\n")}\n<<<end of outside text ${mark}>>>`] : []),
  ].join("\n\n");
}

/** The first line of a text `context` of a script. Nothing else, and never the body of a call. */
function aboutOf(scriptResult: string | undefined): string | undefined {
  let context: unknown;
  try {
    context = JSON.parse(scriptResult ?? "null");
  } catch {
    return undefined;
  }
  if (typeof context !== "string") return undefined;
  const line = context.split(/[\r\n\u2028\u2029]/, 1)[0]!.trim();
  return [...line].slice(0, MAX_ABOUT).join("").trim() || undefined;
}

export function triggerHandoff(host: () => TriggerHost): ExtensionHandoff {
  return {
    accepts: async (source, signal) => !!await woken(host(), source, signal),
    async deliver(input, signal) {
      const current = host();
      const found = await woken(current, input, signal);
      signal?.throwIfAborted();
      if (!found) throw new Error("This trigger cannot wake its project now.");
      const { project, trigger } = found;
      const requestId = "project-trigger:" + createHash("sha256").update(JSON.stringify([trigger.id, input.key])).digest("hex");
      const about = aboutOf(input.scriptResult);
      const sent = await current.context.submitExtensionInput!({
        agentId: project.leadAgentId, owner: project.owner, target: { threadId: project.threadId }, mainFallback: false,
        label: trigger.label, requestId, text: wakeMessage(trigger, input), fromTrigger: { kind: trigger.kind, ...(about && { about }) },
      });
      if (sent.status !== "admitted") throw new Error("The lead of this project is not available. Nothing was stored.");
      return { duplicate: sent.duplicate };
    },
  };
}
