import { showToast } from "../../lib/toast";

/** Click handler of a transcript: copies the code of a "Copy" button inside a code block. */
export async function copyTranscriptCode(event: MouseEvent) {
  if (!(event.target instanceof Element)) return;
  const button = event.target.closest<HTMLButtonElement>("button[data-copy-code]");
  if (!button?.dataset.copyCode) return;
  try {
    await navigator.clipboard.writeText(JSON.parse(button.dataset.copyCode));
    showToast("Code copied", "success");
  } catch {
    showToast("Could not copy code. Try again.", "error");
  }
}
