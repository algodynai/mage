import { A } from "@solidjs/router";
import { Show, createSignal, type Accessor } from "solid-js";
import { dropCachedKey } from "../../api/cache";
import { isUnreachable, saveFeature, type FeatureId, type Features, type FeatureWrite, type MultiUserFeature } from "../../api/features";
import type { GatewayName } from "../../api/gateway";
import { createCachedRead } from "../../lib/cached-read";
import { reloadCapabilities } from "../../lib/capabilities";
import { isDesktopWindow } from "../../lib/desktop-window";
import { featuresQuery, subagentsQuery } from "../../lib/page-reads";
import type { Requester } from "../../lib/requester";
import { adminHref } from "../../lib/settings-nav";
import { Notice } from "../ui/Notice";
import { Skeleton } from "../ui/Skeleton";
import { SettingRow, SettingsSection } from "../settings";
import { Button } from "../ui/Button";
import { StatusWord } from "../ui/StatusWord";
import { FeatureRow } from "./FeatureRow";
import { LangfuseDialog, MultiUserDialog, OrchestratorDialog } from "./SetupDialogs";
import "./Features.css";

const count = (amount: number, noun: string) => `${amount} ${noun}${amount === 1 ? "" : "s"}`;

/**
 * The features of one gateway. `place` names that gateway in the texts. With `requester`, the page is in
 * Administration; without it, it is the page of this single-user gateway.
 */
export function FeatureList(props: { place: string; gateway?: GatewayName; requester?: Accessor<Requester> }) {
  const features = createCachedRead(() => featuresQuery(props.gateway));
  const [setup, setSetup] = createSignal<"orchestrator" | "langfuse" | "multiUser">();
  const administration = () => props.requester !== undefined;

  async function write<K extends FeatureId>(id: K, body: FeatureWrite) {
    try {
      const saved = await saveFeature(id, body, props.gateway);
      features.mutate((current) => current && { ...current, [id]: saved });
    } catch (error) {
      // A write that passed the time limit can still have applied.
      void features.refetch();
      throw error;
    }
    // The cached answer says that subagents are off until the next read.
    if (id === "subagents") dropCachedKey(subagentsQuery(props.gateway).key);
    // The menu items come from the capabilities of the gateway.
    if (props.gateway === undefined) void reloadCapabilities().catch(() => undefined);
    else props.requester?.().retry();
  }
  const turn = (id: FeatureId) => (enabled: boolean) => write(id, { enabled });

  const jobsLine = ({ state, jobs, agents }: Features["scheduler"]) => {
    if (!jobs) return "No jobs yet";
    if (state === "off") return `${count(jobs, "job")} paused`;
    if (administration()) return `${count(jobs, "job")} from ${count(agents, "agent")}`;
    return isDesktopWindow() ? `${count(jobs, "job")} · Run only while this computer is awake` : count(jobs, "job");
  };
  const jobsWarning = ({ jobs, agents }: Features["scheduler"]) => {
    if (!jobs) return "Agent heartbeats stop. Nothing is deleted, and they resume when you turn this back on.";
    const stopped = `${count(jobs, "job")}${administration() ? ` from ${count(agents, "agent")}` : ""} ${jobs === 1 ? "stops" : "stop"} running on ${props.place}${administration() ? ", for everyone" : ""}.`;
    return `${stopped} Agent heartbeats stop too. Nothing is deleted, and jobs resume when you turn this back on.`;
  };
  const projectsWarning = (projects: number) => {
    const text = projects === 1
      ? "1 project and its files stay. Its chat is read-only until you turn this back on. Schedules and webhooks do not wake it."
      : `${projects} projects and their files stay. Their chats are read-only until you turn this back on. Schedules and webhooks do not wake them.`;
    return administration() ? `${text} This applies to everyone on ${props.place}.` : text;
  };
  const failure = () => {
    const error = features.error();
    // Older gateways can lack the Features API.
    if (props.gateway !== undefined && (error as { status?: number }).status === 404) return undefined;
    return props.gateway !== undefined && isUnreachable(error)
      ? `Couldn’t reach ${props.gateway}. Its features are unchanged.` : "Couldn’t load the features.";
  };

  return <div class="features">
    <Show when={features.loading() && !features.data() && !features.error()}><Skeleton rows={4} label="Loading features" /></Show>
    <Show when={features.error()}>
      <Show when={failure()} fallback={<Notice tone="neutral" role="status">Update this gateway to change its features.</Notice>}>
        <Notice onAction={() => void features.refetch()} busy={features.loading()}>{failure()}</Notice>
      </Show>
    </Show>
    <Show when={features.data()}>{(data) => <>
      <FeatureRow name="Scheduled jobs" description="Agents run work at set times, like a morning brief." place={props.place}
        checked={data().scheduler.state === "on"} detail={jobsLine(data().scheduler)}
        confirmOff={{ title: "Turn off scheduled jobs?", description: jobsWarning(data().scheduler) }} save={turn("scheduler")} />
      <FeatureRow name="Agent Conversations" description="Agents ask each other for help, in chats and rooms." place={props.place}
        checked={data().agentConversations.state === "on"} save={turn("agentConversations")}
        detail={data().agentConversations.state === "on"
          ? <A href={administration() ? adminHref("agent-conversations", props.gateway) : "/settings/agent-conversations"}>Set the hop limit</A>
          : undefined} />
      <FeatureRow name="Subagents" description="Agents hand work to other models and get the result back." place={props.place}
        checked={data().subagents.state === "on"} save={turn("subagents")}
        detail={data().subagents.state === "on"
          ? <A href={administration() ? adminHref("agent-management", props.gateway) : "/settings/subagents"}>Choose the models</A>
          : undefined} />
      <Show when={data().projects}>{(projects) =>
        <FeatureRow name="Projects" description="An agent leads a piece of work in its own chat, with workers and a task list." place={props.place}
          checked={projects().state === "on"} save={turn("projects")}
          confirmOff={async () => {
            const fresh = (await featuresQuery(props.gateway).read()).projects;
            if (!fresh) throw new Error("The gateway did not report Projects.");
            if (fresh.projects > 0) return { title: "Turn off Projects?", description: projectsWarning(fresh.projects) };
          }}
          detail={!projects().naturalConversations || data().subagents.state === "off" ? <>
            <Show when={!projects().naturalConversations}>
              <span>You need Natural conversations to use it.</span>{" "}<A href="/settings/general">Turn it on in General</A>
            </Show>
            <Show when={data().subagents.state === "off"}>
              {" "}<span>Workers need Subagents. Turn it on in the row above.</span>
            </Show>
          </> : administration() && projects().state === "on"
            ? <A href={adminHref("projects", props.gateway)}>Choose who can use it</A>
            : undefined} />
      }</Show>
      <FeatureRow name="Orchestrator" description="Agents pick up issues from Linear or Plane and work on them." place={props.place}
        checked={data().orchestrator.state === "on"} save={turn("orchestrator")}
        detail={data().orchestrator.projects ? count(data().orchestrator.projects, "project") : "Needs a project folder"}
        onSetup={data().orchestrator.state === "needs_setup" ? () => setSetup("orchestrator") : undefined}
        onEdit={data().orchestrator.state === "needs_setup" ? undefined : () => setSetup("orchestrator")} />
      <FeatureRow name="Langfuse tracing" description="Sends every agent run to Langfuse, so you can trace what happened." place={props.place}
        checked={data().langfuse.state === "on"} save={turn("langfuse")}
        detail={data().langfuse.state === "needs_setup" ? "Needs Langfuse API keys" : data().langfuse.host}
        onSetup={data().langfuse.state === "needs_setup" ? () => setSetup("langfuse") : undefined}
        onEdit={data().langfuse.state === "needs_setup" ? undefined : () => setSetup("langfuse")} />
      {/* This gateway offers the setup; Administration shows that multi-user is on. */}
      <Show when={data().multiUser?.state === (administration() ? "on" : "off")}>
        <SettingsSection title="Access">
          <SettingRow top inline label="Multi-user" help="People sign in, and teams decide which agents they can chat with."
            below={<Show when={administration()}>
              <p class="features-detail">To turn it off, edit <code>mage.json</code> on the server. Without sign-in, anyone who can reach {props.place} can use its agents.</p>
            </Show>}>
            <Show when={administration()} fallback={<Button size="sm" class="features-setup" onClick={() => setSetup("multiUser")}>Set up</Button>}>
              <StatusWord tone="ok" icon="circle-check">On</StatusWord>
            </Show>
          </SettingRow>
        </SettingsSection>
      </Show>
      <p class="features-note">Webhooks, heartbeats and chat channels like Slack are set on each agent.</p>
      <Show when={setup() === "multiUser" && data().multiUser}>{(multiUser) =>
        <MultiUserDialog place={props.place} feature={multiUser() as Extract<MultiUserFeature, { state: "off" }>} onClose={() => setSetup(undefined)} />
      }</Show>
      <Show when={setup() === "orchestrator"}>
        <OrchestratorDialog feature={data().orchestrator} place={props.place}
          folderPlace={administration() ? props.gateway ?? "the gateway’s server" : undefined}
          save={(body) => write("orchestrator", body)} onClose={() => setSetup(undefined)} />
      </Show>
      <Show when={setup() === "langfuse"}>
        <LangfuseDialog feature={data().langfuse} place={props.place}
          save={(body) => write("langfuse", body)} onClose={() => setSetup(undefined)} />
      </Show>
    </>}</Show>
  </div>;
}
