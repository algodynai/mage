/** Shared styles for the scheduler and webhooks lists. */
export const SCHEDULES_STYLES = `
.schedules-error { margin: 0 0 12px; color: var(--danger); font-size: 13px; }
.schedule-mode-switch {
  display: inline-flex; padding: 2px; gap: 2px; border-radius: 9px;
  background: var(--field);
  border: 1px solid var(--line);
}
.schedule-mode-switch button {
  display: inline-flex; align-items: center; gap: 5px; padding: 4px 10px 4px 7px; border: 0; border-radius: 7px;
  background: transparent; color: var(--ink-muted); font: inherit; font-size: 12px; font-weight: 500; cursor: pointer;
}
.schedule-mode-switch button:hover:not(:disabled):not([aria-checked="true"]) { color: var(--ink); }
.schedule-mode-switch button[aria-checked="true"] {
  background: var(--surface); color: var(--ink); font-weight: 600;
  box-shadow: 0 1px 2px color-mix(in srgb, var(--scrim) 30%, transparent);
}
.schedule-mode-switch button:focus-visible { outline: 2px solid color-mix(in srgb, var(--focus-ring) 55%, transparent); outline-offset: 1px; }
.schedule-mode-switch button:disabled { cursor: progress; }
.schedule-mode-icon { width: 15px; height: 15px; fill: none; stroke: currentColor; stroke-width: 1.7; stroke-linecap: round; }
.schedule-mode-switch button[aria-checked="true"] .schedule-mode-icon { color: var(--ink); }
.schedule-dialog-backdrop {
  position: fixed; inset: 0; z-index: 1000; display: grid; place-items: center; padding: 20px;
  background: var(--scrim); animation: schedule-fade var(--dur-2) var(--ease);
}
.schedule-dialog {
  width: min(420px, 100%); padding: 22px 22px 18px; border-radius: 14px;
  background: var(--surface); border: 1px solid var(--line-control);
  box-shadow: 0 18px 48px color-mix(in srgb, var(--scrim) 70%, transparent); animation: schedule-pop var(--dur-2) var(--ease);
}
.schedule-dialog h3 { margin: 0 0 8px; color: var(--ink); font-size: 16px; font-weight: 650; overflow-wrap: anywhere; }
.schedule-dialog p { margin: 0 0 14px; color: var(--ink-muted); font-size: 13px; line-height: 1.55; }
.schedule-dialog-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 6px; }
.schedule-dialog-actions button {
  padding: 7px 14px; border-radius: 8px; font: inherit; font-size: 13px; font-weight: 600; cursor: pointer;
}
.schedule-dialog-actions button:focus-visible { outline: 2px solid color-mix(in srgb, var(--focus-ring) 55%, transparent); outline-offset: 2px; }
.schedule-dialog-actions button:disabled { cursor: progress; opacity: .7; }
.schedule-dialog-cancel { border: 1px solid var(--line-control); background: transparent; color: var(--ink); }
.schedule-dialog-cancel:hover:not(:disabled) { background: color-mix(in srgb, var(--ink) 5%, transparent); }
.schedule-dialog-danger { border: 1px solid transparent; background: var(--danger); color: var(--on-danger); }
.schedule-dialog-danger:hover:not(:disabled) { filter: brightness(.92); }
@keyframes schedule-fade { from { opacity: 0; } }
@keyframes schedule-pop { from { opacity: 0; transform: translateY(6px) scale(.98); } }
`;
