import { createEffect, createSignal, onCleanup } from "solid-js";

export function createFileDrop(options: {
  root: () => HTMLElement | undefined;
  canAttach: () => boolean;
  ignore?: (target: EventTarget | null) => boolean;
  onFiles: (files: FileList) => void;
  refusal: () => string;
  onRefusal: (message: string) => void;
}) {
  const [isFileDragActive, setIsFileDragActive] = createSignal(false);
  // The element under the drag or the drop, for a page with more than one place for files.
  const [dragTarget, setDragTarget] = createSignal<EventTarget | null>(null);
  let fileDragDepth = 0;

  const isFileDragEvent = (event: DragEvent) =>
    Array.from(event.dataTransfer?.types ?? []).includes("Files");

  const resetFileDragState = () => {
    fileDragDepth = 0;
    setIsFileDragActive(false);
  };

  createEffect(() => {
    if (options.canAttach()) return;
    resetFileDragState();
  });

  createEffect(() => {
    const root = options.root();
    if (!root) return;

    const handleRootDragEnter = (event: Event) => {
      const dragEvent = event as DragEvent;
      if (!isFileDragEvent(dragEvent) || !options.canAttach() || options.ignore?.(event.target)) return;
      dragEvent.preventDefault();
      fileDragDepth += 1;
      setDragTarget(event.target);
      setIsFileDragActive(true);
    };

    const handleRootDragOver = (event: Event) => {
      const dragEvent = event as DragEvent;
      if (!isFileDragEvent(dragEvent)) return;
      if (options.ignore?.(event.target)) { resetFileDragState(); return; }
      if (!options.canAttach()) return;
      dragEvent.preventDefault();
      if (dragEvent.dataTransfer) dragEvent.dataTransfer.dropEffect = "copy";
      setDragTarget(event.target);
      setIsFileDragActive(true);
    };

    const handleRootDragLeave = (event: Event) => {
      const dragEvent = event as DragEvent;
      if (!isFileDragEvent(dragEvent) || fileDragDepth === 0) return;
      fileDragDepth = Math.max(0, fileDragDepth - 1);
      if (fileDragDepth === 0) resetFileDragState();
    };

    const handleRootDrop = (event: Event) => {
      const dragEvent = event as DragEvent;
      if (!isFileDragEvent(dragEvent)) return;
      dragEvent.preventDefault();
      resetFileDragState();
      setDragTarget(event.target);
      if (options.ignore?.(event.target)) return;
      const files = dragEvent.dataTransfer?.files;
      const dropError = options.refusal();
      if (dropError) {
        options.onRefusal(dropError);
        return;
      }
      if (!options.canAttach() || !files?.length) return;
      options.onFiles(files);
    };

    root.addEventListener("dragenter", handleRootDragEnter, true);
    root.addEventListener("dragover", handleRootDragOver, true);
    root.addEventListener("dragleave", handleRootDragLeave, true);
    root.addEventListener("drop", handleRootDrop, true);
    onCleanup(() => {
      root.removeEventListener("dragenter", handleRootDragEnter, true);
      root.removeEventListener("dragover", handleRootDragOver, true);
      root.removeEventListener("dragleave", handleRootDragLeave, true);
      root.removeEventListener("drop", handleRootDrop, true);
    });
  });

  return { isFileDragActive, dragTarget };
}
