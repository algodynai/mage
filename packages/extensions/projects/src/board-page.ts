// The one inline HTML page of the board. Its script only draws the data, counts the time and sends messages.
// A linked gateway gives this page through a proxy, so it loads nothing: all scripts, styles and icons are inside.
// Keep the colors the same as the tokens of the app (apps/web/index.html).
import type { Theme } from "@mage/shared";
import type { BoardData } from "./board.js";

const DARK = "--surface:#121212;--raised:#1a1a1a;--selected:#262626;--line:rgba(255,255,255,.07);--ink:#f5f5f3;" +
  "--ink-muted:#a8a8a3;--ink-faint:#8a8a85;--accent-ink:#ff8a4c;--accent-wash:#2a1a10;--danger:#f47c7c;--success:#7fcf9f;" +
  "--field:rgba(255,255,255,.06);--track:var(--field);--elev-1:0 .5px 1px rgba(0,0,0,.5),0 2px 8px -2px rgba(0,0,0,.4);--focus-ring:var(--accent);" +
  "color-scheme:dark";

const STYLE = `
:root{--surface:#ffffff;--raised:#ffffff;--selected:#e8e8e4;--line:rgba(11,11,11,.07);--ink:#0b0b0b;--ink-muted:#5c5c58;
--ink-faint:#6e6e69;--accent:#f2681c;--accent-ink:#b8470a;--accent-wash:#fdeee4;--danger:#b42318;--success:#1f6b45;
--field:rgba(11,11,11,.045);--track:var(--selected);--elev-1:0 .5px 1px rgba(11,11,11,.06),0 2px 8px -2px rgba(11,11,11,.06);--focus-ring:var(--accent-ink);
--font:-apple-system,BlinkMacSystemFont,"SF Pro Text","Instrument Sans","Segoe UI",system-ui,sans-serif;color-scheme:light}
[data-theme="dark"]{${DARK}}
@media (prefers-color-scheme:dark){:root:where(:not([data-theme])){${DARK}}}
*{box-sizing:border-box;margin:0;padding:0}
html,body{height:100%}
body{display:flex;flex-direction:column;background:var(--surface);color:var(--ink);font:400 13px/20px var(--font);-webkit-font-smoothing:antialiased;overflow:hidden}
button{font:inherit;color:inherit;background:none;border:0;cursor:pointer}
button:focus-visible,a:focus-visible{outline:2px solid var(--focus-ring);outline-offset:1px}
[hidden]{display:none!important}
svg{width:14px;height:14px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round;flex:none}
header{flex:none;display:flex;align-items:center;padding:12px 20px 10px;border-bottom:1px solid var(--line)}
.tabs{display:flex;padding:2px;border-radius:7px;background:var(--track)}
.tabs button{height:26px;padding:0 11px;border-radius:5px;color:var(--ink-muted);font:500 13px/18px var(--font)}
.tabs button[aria-selected="true"]{background:var(--raised);color:var(--ink);box-shadow:var(--elev-1)}
.listening{display:flex;align-items:center;gap:6px;min-width:0;height:24px;margin-left:auto;margin-right:-4px;padding:0 10px;border-radius:12px;background:var(--field);color:var(--ink-muted);font-size:12px;font-weight:500;white-space:nowrap}
.listening svg{width:12px;height:12px}
.listening .label{min-width:0;overflow:hidden;text-overflow:ellipsis}
header .tabs{flex:none;margin-right:12px}
main{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:16px 20px 24px;overflow-wrap:anywhere}
.status{flex:none;padding:8px 20px;background:var(--field);color:var(--ink-muted);font-size:12px;line-height:18px}
.quiet{color:var(--ink-muted)}
section+section{margin-top:20px}
h2{margin-bottom:2px;font:600 13px/18px var(--font)}
h2 span{margin-left:5px;color:var(--ink-faint);font-weight:400}
p+section{margin-top:20px}
.row{position:relative;display:flex;gap:12px;padding:10px 0 9px;border-bottom:1px solid var(--line)}
.mark{display:flex;align-items:center;justify-content:center;flex:none;width:14px;height:20px}
.mark svg{width:16px;height:16px}
.trigger .mark{color:var(--ink-muted)}
.deaf h2,.deaf .title,.deaf .sub{color:var(--ink-faint)}
.deaf .mark{color:var(--ink-faint)}
.body{flex:1;min-width:0}
.head{display:flex;align-items:flex-start;gap:8px}
.title{flex:1;min-width:0;font:500 14px/20px var(--font)}
.meta{flex:none;color:var(--ink-faint);font-size:12px;line-height:20px;font-variant-numeric:tabular-nums}
.meta b{color:var(--danger);font-weight:500}
.sub{color:var(--ink-muted);font-size:12px;line-height:18px}
.sub a{position:relative;z-index:1;color:inherit;text-decoration:none}
.sub a:hover{text-decoration:underline}
.todo{color:var(--ink-faint)}.failed{color:var(--danger)}.stopped{color:var(--ink-muted)}.done{color:var(--success)}
.open{position:absolute;inset:0;width:100%;border-radius:5px}
.open:hover{background:var(--field)}
.card{position:relative;display:flex;gap:10px;margin-top:6px;padding:12px 16px;border-radius:8px;background:var(--accent-wash)}
.card .sub{color:var(--ink);font-size:13px;line-height:20px}
.dot{width:8px;height:8px;border-radius:50%;background:var(--accent)}
.answer{position:relative;z-index:1;display:flex;align-items:center;gap:4px;min-height:32px;margin-top:6px;margin-bottom:-6px;color:var(--accent-ink);font:500 14px/20px var(--font)}
.sign{width:12px;height:12px;border-radius:46% 54% 52% 48%;--e2:oklch(from var(--accent) calc(l + .1) calc(c * .75) h);--e3:oklch(from var(--accent) calc(l + .04) calc(c * .9) h);
background:conic-gradient(var(--accent),var(--e2),var(--surface),var(--e3),var(--accent));animation:sign 1.8s linear infinite}
@keyframes sign{50%{border-radius:56% 44% 42% 58%}to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:reduce){.sign{animation:none}}
.file{display:flex;align-items:center;gap:10px;width:100%;height:34px;padding:0 12px 0 12px;border-radius:7px;text-align:left}
.file[aria-pressed="true"]{background:var(--selected)}
.file svg{color:var(--ink-muted)}
.file span{flex:1;font-weight:500}
.file time{color:var(--ink-faint);font-size:12px}
.text{margin-top:18px;padding-top:18px;border-top:1px solid var(--line)}
.text h2{margin-bottom:16px;font-size:15px;line-height:20px}
.text p{margin-bottom:14px;font-size:14px}
.text .notes{white-space:pre-wrap}
.text .new{margin:-6px -10px 8px;padding:6px 10px;border-radius:7px;background:var(--accent-wash)}
.new small{display:block;color:var(--accent-ink);font-size:12px;line-height:18px}
.phone header{height:40px;padding:0 48px 0 8px}
.phone .tabs{padding:0;background:none;gap:4px}
.phone .tabs button{height:30px;padding:0 10px;border-radius:7px}
.phone .tabs button[aria-selected="true"]{background:var(--selected);box-shadow:none}
.phone main{padding:20px 16px 32px}
.phone .status{padding-inline:16px}
.phone section+section{margin-top:24px}
.phone .row{padding:11px 0}
.phone .card{margin-top:6px;padding-block:12px 15px}
.phone .card .title{line-height:23px}
.phone .card .mark{height:23px}
.phone .card .answer{margin-block:7px -7px}
.phone .mark svg{width:17px;height:17px}
.phone .title{font-size:15px}
.phone .sub{font-size:13px}
.phone .card .sub{font-size:14px}
`;

const SCRIPT = String.raw`
"use strict";
const first = JSON.parse(document.getElementById("board").textContent);
const phone = window.name === "phone";
document.documentElement.classList.toggle("phone", phone);
const view = document.querySelector("main");
const status = document.querySelector(".status");
const pill = document.querySelector("[data-listening]");
let data, offset = 0, tab = "board", file = "preferences.md", drawn = "", stopped = !first.token, reading = false;
/** The page became visible during a read, so one more read follows it. */
let again = false;

const ICONS = {
  todo: '<circle cx="12" cy="12" r="10"/>',
  failed: '<circle cx="12" cy="12" r="10"/><path d="m15 9-6 6"/><path d="m9 9 6 6"/>',
  stopped: '<circle cx="12" cy="12" r="10"/><rect x="9" y="9" width="6" height="6" rx="1"/>',
  done: '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
  next: '<path d="m9 18 6-6-6-6"/>',
  webhook: '<path d="M18 16.98h-5.99c-1.1 0-1.95.94-2.48 1.9A4 4 0 0 1 2 17c.01-.7.2-1.4.57-2"/><path d="m6 17 3.13-5.78c.53-.97.1-2.18-.5-3.1a4 4 0 1 1 6.89-4.06"/><path d="m12 6 3.13 5.73C15.66 12.7 16.9 13 18 13a4 4 0 0 1 0 8"/>',
  schedule: '<path d="M16 2v3"/><path d="M17 15.5v1.7l1 .625"/><path d="M21 8.936V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h3.935"/><path d="M3 9h9.873"/><path d="M8 2v3"/><circle cx="17" cy="17" r="5"/>',
  file: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/>',
};
const DEAF = { paused: "Paused", off: "Off", waiting_for_approval: "Waits for your approval" };
const GROUPS = { needs_you: "Needs you", not_running: "Not running", working: "Working", todo: "To do", done: "Done" };

/** An element. Texts of the data go in as text, never as HTML. */
function el(tag, attributes, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes || {})) node.setAttribute(name, value);
  node.append(...children.filter((child) => child || child === 0));
  return node;
}
function icon(name, className) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  if (className) svg.setAttribute("class", className);
  svg.innerHTML = ICONS[name];
  return svg;
}

/** The time of the gateway. */
const now = () => Date.now() + offset;
function elapsed(since) {
  const seconds = Math.max(0, Math.floor((now() - Date.parse(since)) / 1000));
  if (seconds < 600) return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
  if (seconds < 3600) return Math.floor(seconds / 60) + "m";
  return Math.floor(seconds / 3600) + "h " + Math.floor(seconds / 60) % 60 + "m";
}
function ago(at) {
  const minutes = Math.floor((now() - Date.parse(at)) / 60000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return minutes + " min ago";
  if (minutes < 1440) return Math.floor(minutes / 60) + " h ago";
  return new Date(at).toLocaleDateString([], { month: "short", day: "numeric" });
}
function clock(at) {
  const date = new Date(at);
  const time = date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return date.toDateString() === new Date(now()).toDateString() ? time
    : date.toLocaleDateString([], { month: "short", day: "numeric" }) + " " + time;
}
/** The text of a time that changes while the page is open. */
function addedText(at) {
  return "Added " + ago(at).replace("Just now", "just now");
}
function tick() {
  for (const node of view.querySelectorAll("[data-since]")) node.textContent = elapsed(node.dataset.since);
  for (const node of view.querySelectorAll("[data-ago]")) node.textContent = ago(node.dataset.ago);
  for (const node of view.querySelectorAll("[data-added]")) {
    // The mark of a new rule stays for one hour.
    if (now() - Date.parse(node.dataset.added) < 3600000) node.textContent = addedText(node.dataset.added);
    else { node.parentNode.classList.remove("new"); node.remove(); }
  }
}

function openButton(task) {
  if (!task.runId) return null;
  const button = el("button", { type: "button", class: "open", "aria-label": "Open the log: " + task.title, "data-key": "log " + task.runId });
  button.onclick = () => parent.postMessage({ type: "mage:open-log", run: task.runId }, "*");
  return button;
}

function card(task) {
  let answer = null;
  if (phone) {
    answer = el("button", { type: "button", class: "answer", "data-key": "answer " + task.title }, "Answer in chat", icon("next"));
    answer.onclick = () => parent.postMessage({ type: "mage:answer" }, "*");
  }
  return el("div", { class: "card" },
    el("span", { class: "mark" }, el("span", { class: "dot" })),
    el("div", { class: "body" }, el("div", { class: "title" }, task.title), el("div", { class: "sub" }, task.text), answer),
    openButton(task));
}

function row(group, task) {
  const kind = task.ended ? task.ended.how : group;
  const mark = group === "working" ? el("span", { class: "sign" }) : icon(kind, kind);
  let meta = null;
  if (task.since) meta = el("span", { class: "meta", "data-since": task.since }, elapsed(task.since));
  if (task.ended) {
    const how = task.ended.how === "failed" ? el("b", null, "Failed") : "Stopped";
    meta = el("span", { class: "meta" }, how, task.ended.at ? " " + clock(task.ended.at) : "");
  }
  let sub = null;
  if (task.pr) {
    const link = el("a", { href: task.pr.url, target: "_blank", rel: "noopener noreferrer", "data-key": "pr " + task.pr.url }, task.pr.label);
    sub = el("div", { class: "sub" }, link, task.text ? " · " + task.text : "");
  } else if (task.text) sub = el("div", { class: "sub" }, task.text);
  return el("div", { class: "row" }, el("span", { class: "mark" }, mark),
    el("div", { class: "body" }, el("div", { class: "head" }, el("span", { class: "title" }, task.title), meta), sub),
    openButton(task));
}

function triggerRow(trigger) {
  let approve = null;
  if (trigger.state === "waiting_for_approval") {
    approve = el("button", { type: "button", class: "answer", "data-key": "approve " + trigger.label }, "Open Webhooks", icon("next"));
    approve.onclick = () => parent.postMessage({ type: "mage:open-webhooks" }, "*");
  }
  return el("div", { class: "row trigger" }, el("span", { class: "mark" }, icon(trigger.kind)),
    el("div", { class: "body" }, el("div", { class: "head" }, el("span", { class: "title" }, trigger.label)),
      el("div", { class: "sub" }, DEAF[trigger.state] || "Wakes this project"), approve));
}

/** On the desktop, one trigger that is on has no group: the pill says all. */
function triggerGroups() {
  const on = data.triggers.filter((trigger) => trigger.state === "on");
  const deaf = data.triggers.filter((trigger) => trigger.state !== "on");
  if (!phone && data.triggers.length < 2 && !deaf.length) return [];
  return [["Listening", on, null], ["Not listening", deaf, { class: "deaf" }]].filter(([, list]) => list.length)
    .map(([title, list, attributes]) => el("section", attributes, el("h2", null, title, el("span", null, list.length)), ...list.map(triggerRow)));
}

function tasks() {
  if (data.tasksFailed) return [el("p", { class: "quiet" }, "The tasks cannot be read.")];
  if (!data.groups.length) return [el("p", { class: "quiet" }, "No tasks yet. The Lead adds them when it starts the work.")];
  return data.groups.map((group) => el("section", null,
    el("h2", null, GROUPS[group.id], el("span", null, group.count)),
    ...group.tasks.map((task) => group.id === "needs_you" ? card(task) : row(group.id, task))));
}

/** Beside the tabs, on the desktop: the oldest trigger that is on, and how many more are. */
function drawPill() {
  const labels = (data?.triggers ?? []).filter((trigger) => trigger.state === "on");
  pill.hidden = phone || !labels.length;
  if (pill.hidden) return;
  const name = "Listening: " + labels.map((trigger) => trigger.label).join(", ");
  pill.title = name;
  pill.setAttribute("aria-label", name);
  pill.replaceChildren(icon(labels[0].kind), el("span", { class: "label" }, "Listening: " + labels[0].label),
    ...(labels.length > 1 ? [el("span", null, "+" + (labels.length - 1))] : []));
}

function fileRow(name, changed) {
  const button = el("button", { type: "button", class: "file", "aria-pressed": String(file === name), "data-key": name },
    icon("file"), el("span", null, name), changed ? el("time", { "data-ago": changed }, ago(changed)) : null);
  button.onclick = () => { file = name; draw(); };
  return button;
}

function rule(text) {
  const added = data.newRule;
  if (!added || added.text !== text || now() - Date.parse(added.addedAt) >= 3600000) return el("p", null, text);
  return el("p", { class: "new" }, text, el("small", { "data-added": added.addedAt }, addedText(added.addedAt)));
}

function files() {
  const rules = file === "preferences.md";
  return [
    fileRow("preferences.md", data.changed.rules),
    fileRow("notes.md", data.changed.notes),
    el("div", { class: "text" }, el("h2", null, rules ? "Rules for this project" : "Notes"),
      ...(rules
        ? data.rules.length ? data.rules.map(rule) : [el("p", { class: "quiet" }, "No rules yet.")]
        : [el("p", { class: data.notes ? "notes" : "quiet" }, data.notes || "No notes yet.")])),
  ];
}

function draw() {
  for (const button of document.querySelectorAll("[role=tab]")) button.setAttribute("aria-selected", String(button.dataset.tab === tab));
  // The new node of the control that had the focus takes it again. Two tasks can have the same key, so count.
  const key = document.activeElement?.dataset.key;
  const same = () => [...view.querySelectorAll("[data-key]")].filter((node) => node.dataset.key === key);
  const at = key ? same().indexOf(document.activeElement) : -1;
  view.replaceChildren(...(data ? tab === "board" ? [...tasks(), ...triggerGroups()] : files() : []));
  drawPill();
  if (at >= 0) same()[at]?.focus({ preventScroll: true });
}

function take(next) {
  data = next;
  offset = Date.parse(next.now) - Date.now();
  // A redraw only for a change, so a tap or a selection is not lost at each read.
  const text = JSON.stringify({ ...next, now: undefined });
  if (text !== drawn) { drawn = text; draw(); }
}

function say(text) {
  status.textContent = text;
  status.hidden = !text;
}

async function read() {
  if (stopped || reading || document.visibilityState !== "visible") return;
  reading = true;
  try {
    const response = await fetch(location.pathname.replace(/\/+$/, "") + "/data", {
      // text/plain needs no preflight request.
      method: "POST", headers: { "Content-Type": "text/plain" }, body: JSON.stringify({ token: first.token }),
      signal: AbortSignal.timeout(15000),
    });
    if (response.status === 401 || response.status === 410) {
      stopped = true;
      say("This board stopped updating. Close it and open it again.");
    } else if (response.status === 404) {
      stopped = true;
      data = undefined;
      draw();
      say("This project is not available.");
    } else if (response.ok) {
      take(await response.json());
      say("");
    } else throw new Error(String(response.status));
  } catch {
    say("Not up to date. Trying again…");
  } finally {
    reading = false;
    if (again) { again = false; read(); }
  }
}

for (const button of document.querySelectorAll("[role=tab]")) button.onclick = () => { tab = button.dataset.tab; view.scrollTop = 0; draw(); };
take(first.data);
setInterval(tick, 1000);
setInterval(read, 5000);
document.addEventListener("visibilitychange", () => {
  again = reading && document.visibilityState === "visible";
  read();
});
`;

export function boardPage({ data, token, theme }: { data: BoardData; token?: string; theme?: Theme | null }): string {
  // `<` in a title must not end the script element.
  const first = JSON.stringify({ data, token }).replace(/</g, "\\u003c");
  return `<!doctype html><html lang="en"${theme ? ` data-theme="${theme}"` : ""}><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1"><title>Board</title><style>${STYLE}</style></head><body>` +
    `<header><div class="tabs" role="tablist"><button type="button" role="tab" data-tab="board">Board</button>` +
    `<button type="button" role="tab" data-tab="files">Files</button></div>` +
    `<div class="listening" role="img" data-listening hidden></div></header>` +
    `<p class="status" role="status" hidden></p><main></main>` +
    `<script type="application/json" id="board">${first}</script><script>${SCRIPT}</script></body></html>`;
}
