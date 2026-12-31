import { fireEvent, within } from "@testing-library/dom";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { expect, it, vi } from "vitest";
import { ComposerAttachmentNotices } from "./PendingAttachments";
import { createFileDrop } from "./file-drop";

it("uses one banner across drop targets, hands over the files and reports a refusal when busy", () => {
  const root = document.body.appendChild(document.createElement("div"));
  const [busy, setBusy] = createSignal(false);
  const onFiles = vi.fn();
  const onRefusal = vi.fn();
  const dispose = render(() => {
    let host: HTMLElement | undefined;
    const drop = createFileDrop({
      root: () => host, canAttach: () => !busy(), onFiles, onRefusal,
      refusal: () => busy() ? "Wait for the current upload." : "",
    });
    return <main ref={host}><div class="messages" role="log" /><div class="input-pill"><textarea aria-label="Draft" /><button class="attach-btn">Attach files</button></div><ComposerAttachmentNotices drop={drop.isFileDragActive()} /></main>;
  }, root);
  try {
    const view = within(root);
    const history = view.getByRole("log");
    const file = new File(["Plan"], "plan.txt", { type: "text/plain" });
    const dataTransfer = { types: ["Files"], files: [file] };
    for (const target of [history, view.getByRole("textbox", { name: "Draft" }), view.getByRole("button", { name: "Attach files" })]) {
      fireEvent.dragEnter(target, { dataTransfer });
      expect(view.getByText("Drop files into the chat.")).toBeTruthy();
      fireEvent.drop(target, { dataTransfer });
      expect(view.queryByText("Drop files into the chat.")).toBeNull();
      expect(onFiles).toHaveBeenLastCalledWith([file]);
    }

    setBusy(true);
    fireEvent.dragEnter(history, { dataTransfer });
    expect(view.queryByText("Drop files into the chat.")).toBeNull();
    fireEvent.drop(history, { dataTransfer });
    expect(onFiles).toHaveBeenCalledTimes(3);
    expect(onRefusal).toHaveBeenCalledWith("Wait for the current upload.");
  } finally {
    dispose();
    root.remove();
  }
});

it("tells the element under the drag, and ends when the drag leaves the page", () => {
  const root = document.body.appendChild(document.createElement("div"));
  const dispose = render(() => {
    let host: HTMLElement | undefined;
    const drop = createFileDrop({ root: () => host, canAttach: () => true, onFiles: () => {}, onRefusal: () => {}, refusal: () => "" });
    return <main ref={host}>
      <textarea aria-label="Reply" /><textarea aria-label="Task" />
      <p role="status">{drop.isFileDragActive() ? "Over " + (drop.dragTarget() as HTMLElement).ariaLabel : "No drag"}</p>
    </main>;
  }, root);
  try {
    const view = within(root);
    const reply = root.querySelector("textarea")!;
    const task = root.querySelectorAll("textarea")[1]!;
    reply.ariaLabel = "Reply";
    task.ariaLabel = "Task";
    const dataTransfer = { types: ["Files"], files: [] };
    fireEvent.dragEnter(reply, { dataTransfer });
    expect(view.getByRole("status").textContent).toBe("Over Reply");
    // The browser enters the next element before it leaves the last one.
    fireEvent.dragEnter(task, { dataTransfer });
    fireEvent.dragLeave(reply, { dataTransfer });
    expect(view.getByRole("status").textContent).toBe("Over Task");
    fireEvent.dragOver(reply, { dataTransfer });
    expect(view.getByRole("status").textContent).toBe("Over Reply");
    fireEvent.dragLeave(task, { dataTransfer });
    expect(view.getByRole("status").textContent).toBe("No drag");
  } finally {
    dispose();
    root.remove();
  }
});
