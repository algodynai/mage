/** Shared styles for the scheduler and webhooks lists. */
export const SCHEDULES_STYLES = `
.schedules { max-width: 860px; margin-top: 28px; }
.schedules-head h2 { margin: 0 0 4px; color: var(--ink); font-size: 18px; font-weight: 650; letter-spacing: -0.01em; }
.schedules-head p { margin: 0 0 18px; color: var(--ink-muted); font-size: 13px; line-height: 1.5; }
.schedules-note { margin: 0 0 12px; color: var(--ink-muted); font-size: 13px; }
.schedules-hint { margin: 14px 2px 0; color: var(--ink-muted); font-size: 13px; }
.schedules-error { margin: 0 0 12px; color: var(--danger); font-size: 13px; }
.schedule-list {
  margin: 0; padding: 0; list-style: none; overflow: hidden;
  border: 1px solid var(--line-control); border-radius: 14px; background: var(--surface);
}
.schedule { display: flex; align-items: center; gap: 14px; padding: 14px 18px; transition: background-color .15s ease; }
.schedule + .schedule { border-top: 1px solid var(--line); }
.schedule:hover { background: color-mix(in srgb, var(--ink) 2.5%, transparent); }
.schedule-mark {
  flex: 0 0 auto; display: grid; place-items: center; width: 34px; height: 34px; border-radius: 10px;
  color: var(--ink); background: color-mix(in srgb, var(--ink) 10%, transparent);
}
.schedule[data-paused] .schedule-mark { color: var(--ink-muted); background: color-mix(in srgb, var(--ink-muted) 10%, transparent); }
.schedule-mark svg { width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; }
.schedule-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
.schedule-title { display: flex; align-items: center; gap: 8px; min-width: 0; }
.schedule-title strong { color: var(--ink); font-size: 14px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.schedule-title a { min-width: 0; overflow: hidden; text-overflow: ellipsis; color: inherit; text-decoration: none; }
.schedule-title a:hover { text-decoration: underline; }
.schedule[data-paused] .schedule-title strong { color: var(--ink-muted); }
.schedule-paused {
  flex: 0 0 auto; padding: 1px 7px; border-radius: 999px; font-size: 11px; font-weight: 600;
  color: var(--ink-muted); background: color-mix(in srgb, var(--ink-muted) 12%, transparent);
}
.schedule-running {
  flex: 0 0 auto; padding: 1px 7px; border-radius: 999px; font-size: 11px; font-weight: 600; font-variant-numeric: tabular-nums;
  color: var(--ink); background: color-mix(in srgb, var(--ink) 12%, transparent);
}
.schedule-running::before { content: ""; display: inline-block; width: 6px; height: 6px; margin-right: 5px; border-radius: 50%; background: currentColor; animation: schedule-running-pulse 1.5s ease-in-out infinite; }
@keyframes schedule-running-pulse { 50% { opacity: .3; } }
@media (prefers-reduced-motion: reduce) { .schedule-running::before { animation: none; } }
.schedule-when { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; color: var(--ink); font-size: 13px; }
.schedule-tz {
  padding: 1px 7px; border-radius: 6px; font-size: 11px; font-variant-numeric: tabular-nums;
  color: var(--ink-muted); background: var(--field);
}
.schedule-prompt {
  margin: 1px 0 0; color: var(--ink-faint); font-size: 12px;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.schedule-mode { flex: 0 0 auto; display: flex; flex-direction: column; align-items: flex-end; gap: 5px; }
.schedule-mode-label { color: var(--ink-muted); font-size: 11px; font-weight: 600; letter-spacing: .02em; text-transform: uppercase; }
.schedule-mode-switch {
  display: inline-flex; padding: 2px; gap: 2px; border-radius: 9px;
  background: var(--field);
  border: 1px solid var(--line);
}
.schedule-mode-switch button {
  display: inline-flex; align-items: center; gap: 5px; padding: 4px 10px 4px 7px; border: 0; border-radius: 7px;
  background: transparent; color: var(--ink-muted); font: inherit; font-size: 12px; font-weight: 500; cursor: pointer;
  transition: background-color .15s ease, color .15s ease, box-shadow .15s ease;
}
.schedule-mode-switch button:hover:not(:disabled):not([aria-checked="true"]) { color: var(--ink); }
.schedule-mode-switch button[aria-checked="true"] {
  background: var(--surface); color: var(--ink); font-weight: 600;
  box-shadow: 0 1px 2px color-mix(in srgb, var(--scrim) 30%, transparent);
}
.schedule-mode-switch button:focus-visible { outline: 2px solid color-mix(in srgb, var(--focus-ring) 55%, transparent); outline-offset: 1px; }
.schedule-mode-switch button:disabled { cursor: progress; }
.schedule[data-read-only] .schedule-mode-switch button:disabled { cursor: not-allowed; opacity: .55; }
.schedule-mode-icon { width: 15px; height: 15px; fill: none; stroke: currentColor; stroke-width: 1.7; stroke-linecap: round; }
.schedule-mode-switch button[aria-checked="true"] .schedule-mode-icon { color: var(--ink); }
.schedule[data-paused] .schedule-when, .schedule[data-paused] .schedule-prompt { opacity: .6; }
.schedule-toggle {
  flex: 0 0 auto; display: flex; flex-direction: column; align-items: center; gap: 5px;
  padding-left: 14px; border-left: 1px solid var(--line);
}
.schedule-toggle .schedule-mode-label { min-width: 3ch; text-align: center; }
.schedule-switch {
  position: relative; width: 36px; height: 22px; padding: 0; border: 0; border-radius: 999px; cursor: pointer;
  background: color-mix(in srgb, var(--ink-muted) 28%, transparent);
  transition: background-color .2s ease;
}
.schedule-switch[aria-checked="true"] { background: var(--ink); }
.schedule-switch-thumb {
  position: absolute; top: 3px; left: 3px; width: 16px; height: 16px; border-radius: 50%;
  display: grid; place-items: center; background: var(--surface); color: var(--ink-muted);
  box-shadow: 0 1px 2px color-mix(in srgb, var(--scrim) 55%, transparent);
  transition: transform .2s cubic-bezier(.3, .7, .4, 1);
}
.schedule-switch[aria-checked="true"] .schedule-switch-thumb { background: var(--on-ink); color: var(--ink); transform: translateX(14px); }
.schedule-switch-thumb svg { width: 10px; height: 10px; fill: none; stroke: currentColor; stroke-width: 1.3; stroke-linecap: round; }
.schedule-switch:focus-visible { outline: 2px solid color-mix(in srgb, var(--focus-ring) 55%, transparent); outline-offset: 2px; }
.schedule-switch[aria-busy="true"] { cursor: progress; }
.schedule-switch:disabled { cursor: not-allowed; opacity: .55; }
.schedule-delete {
  flex: 0 0 auto; display: grid; place-items: center; width: 30px; height: 30px; margin-left: -4px; padding: 0;
  border: 0; border-radius: 8px; background: transparent; color: var(--ink-muted); cursor: pointer;
  transition: background-color .15s ease, color .15s ease;
}
.schedule-delete svg { width: 17px; height: 17px; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; }
.schedule-delete:hover:not(:disabled) { color: var(--danger); background: color-mix(in srgb, var(--danger) 10%, transparent); }
.schedule-delete:focus-visible { outline: 2px solid color-mix(in srgb, var(--focus-ring) 55%, transparent); outline-offset: 1px; }
.schedule-delete:disabled { cursor: not-allowed; opacity: .35; }
.schedule-dialog-backdrop {
  position: fixed; inset: 0; z-index: 1000; display: grid; place-items: center; padding: 20px;
  background: var(--scrim); animation: schedule-fade .15s ease;
}
.schedule-dialog {
  width: min(420px, 100%); padding: 22px 22px 18px; border-radius: 14px;
  background: var(--surface); border: 1px solid var(--line-control);
  box-shadow: 0 18px 48px color-mix(in srgb, var(--scrim) 70%, transparent); animation: schedule-pop .18s cubic-bezier(.3, .7, .4, 1);
}
.schedule-dialog h3 { margin: 0 0 8px; color: var(--ink); font-size: 16px; font-weight: 650; overflow-wrap: anywhere; }
.schedule-dialog p { margin: 0 0 14px; color: var(--ink-muted); font-size: 13px; line-height: 1.55; }
.schedule-dialog-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 6px; }
.schedule-dialog-actions button {
  padding: 7px 14px; border-radius: 8px; font: inherit; font-size: 13px; font-weight: 600; cursor: pointer;
  transition: background-color .15s ease, filter .15s ease;
}
.schedule-dialog-actions button:focus-visible { outline: 2px solid color-mix(in srgb, var(--focus-ring) 55%, transparent); outline-offset: 2px; }
.schedule-dialog-actions button:disabled { cursor: progress; opacity: .7; }
.schedule-dialog-cancel { border: 1px solid var(--line-control); background: transparent; color: var(--ink); }
.schedule-dialog-cancel:hover:not(:disabled) { background: color-mix(in srgb, var(--ink) 5%, transparent); }
.schedule-dialog-danger { border: 1px solid transparent; background: var(--danger); color: var(--on-danger); }
.schedule-dialog-danger:hover:not(:disabled) { filter: brightness(.92); }
@keyframes schedule-fade { from { opacity: 0; } }
@keyframes schedule-pop { from { opacity: 0; transform: translateY(6px) scale(.98); } }
@media (max-width: 640px) {
  .schedule { flex-wrap: wrap; }
  .schedule-main { flex-basis: calc(100% - 48px); }
  .schedule-mode { flex-direction: row; align-items: center; margin-left: 48px; }
  .schedule-toggle { flex-direction: row; padding-left: 0; border-left: 0; margin-left: auto; }
  .schedule-delete { margin-left: 0; }
}
@media (prefers-reduced-motion: reduce) {
  .schedule, .schedule-mode-switch button, .schedule-switch, .schedule-switch-thumb, .schedule-delete { transition: none; }
  .schedule-dialog-backdrop, .schedule-dialog { animation: none; }
}
`;
