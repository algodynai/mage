// The inline Files tab. Keep each text box mounted while a draft is open.
export const FILES_SCRIPT = String.raw`
const SAVE_FAILED = "Not saved. Your text is still here. Try again.";
const SAVE_EXPIRED = "Not saved. Copy your text, then reload the page.";
const SAVE_HIDDEN_LINE = "Not saved. A line looks like a folder on the server. Change it and save again.";
const SAVE_READ_ONLY = "Not saved. You can no longer edit this file.";
const lines = (text) => text.split(/\r\n?|\n/);
const ruleLines = (text) => lines(text).map((line) => line.trim());
const canonical = (key, text) => key === "rules" ? [...new Set(ruleLines(text).filter(Boolean))].join("\n") : text.trim() ? text : "";
const boxText = (text) => lines(text).join("\n");
const count = (n) => n.toLocaleString("en-US");
let dirty = false;
function reportDirty() {
  const next = editors.some((file) => file.dirty());
  if (next === dirty) return;
  dirty = next;
  parent.postMessage({ type: "mage:project-dirty", dirty }, "*");
}

function fileSection(key, title, filename, placeholder) {
  const rules = key === "rules";
  const head = el("div", { class: "file-head" });
  const body = el("div");
  const section = el("section", { class: "file", "aria-label": title }, head, body);
  let current = "", editable = false, unavailable = false, emptySaved = false, changeTime, marked, snapshot;
  let edit, action, renderedHead, renderedConflict;

  const changed = () => !!edit && edit.box.value !== boxText(edit.start);
  const matchesDraft = (text) => boxText(canonical(key, edit.box.value)) === boxText(text);
  const hasConflict = () => !unavailable && !!edit && current !== edit.start;
  const focus = (node) => { if (tab === "files" && document.hasFocus()) node?.focus({ preventScroll: true }); };
  const finish = (restore) => {
    edit = undefined;
    drawRead();
    reportDirty();
    if (restore) focus(action || head.querySelector("h2"));
  };
  const button = (label, run, style = "", disabled = false) => {
    const control = el("button", { type: "button", class: "file-action " + style }, label);
    control.disabled = disabled;
    control.onclick = run;
    return control;
  };
  function readText(text, mark) {
    const paragraphs = rules ? text.split("\n").map((line) => {
      if (mark?.text !== line || now() - Date.parse(mark.addedAt) >= 3600000) return el("p", null, line);
      return el("p", { class: "new" }, line, el("small", { "data-added": mark.addedAt }, addedText(mark.addedAt)));
    }) : [text];
    return el("div", { class: "file-text" }, ...paragraphs);
  }
  function drawRead() {
    const hadFocus = head.contains(document.activeElement);
    const heading = el("h2", { tabindex: "-1" }, title, el("span", null, filename));
    action = editable ? button(current ? "Edit" : "Add", start) : null;
    head.replaceChildren(heading, (current || emptySaved) && changeTime ? el("time", { "data-ago": changeTime }, ago(changeTime)) : "", action || "");
    if (hadFocus) focus(action || heading);
    if (current) { body.replaceChildren(readText(current, marked)); return; }
    const empty = el("p", { class: "file-text quiet" }, "No " + key + " yet.");
    if (editable) {
      const ask = el("button", { type: "button", class: "ask-lead" }, "ask the lead agent");
      ask.onclick = () => parent.postMessage({ type: "mage:ask-lead" }, "*");
      empty.append(" Add them or ", ask, " to set them up.");
    }
    body.replaceChildren(empty);
  }
  function grow() {
    const box = edit.box;
    box.style.height = "auto";
    if (box.scrollHeight) box.style.height = box.scrollHeight + 2 + "px";
  }
  function start() {
    tabChosen = true;
    const box = el("textarea", { class: "file-editor " + key, placeholder, "aria-label": title });
    const conflict = el("div", { "aria-live": "polite" });
    const help = el("p", { class: "file-help" });
    const error = el("p", { class: "file-error", role: "status" });
    box.value = current;
    body.replaceChildren(conflict, box, help, error);
    edit = { start: current, box, conflict, help, error, saving: false, discard: false, expired: false, composing: false };
    renderedHead = renderedConflict = undefined;
    box.oninput = () => { grow(); update(); };
    box.oncompositionstart = () => { edit.composing = true; update(); };
    box.oncompositionend = () => { edit.composing = false; update(); };
    section.onkeydown = (event) => {
      if (!edit || event.isComposing || edit.composing || event.keyCode === 229) return;
      if (event.key === "Enter" && event.target === box && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        if (!hasConflict()) save();
      } else if (event.key === "Escape") {
        event.preventDefault();
        if (!edit.saving && !hasConflict()) {
          if (edit.discard) keep();
          else cancel();
        }
      }
    };
    grow();
    focus(box);
    box.setSelectionRange(box.value.length, box.value.length);
    update();
  }
  function validation() {
    if (rules) {
      const lengths = ruleLines(edit.box.value).map((line) => line.length);
      const i = lengths.findIndex((length) => length > limits.rule);
      return i < 0 ? "" : "Rule " + (i + 1) + " is " + count(lengths[i] - limits.rule) + " characters too long. The limit is " + limits.rule + ".";
    }
    const n = edit.box.value.length;
    return n <= limits.notes ? "" : count(n) + " of " + count(limits.notes) + " characters. Make it " + count(n - limits.notes) + " shorter.";
  }
  function keep() { edit.discard = false; update(); focus(edit.box); }
  function cancel() {
    if (!changed()) { finish(true); return; }
    edit.discard = true;
    update();
    focus(head.querySelector("button"));
  }
  function maySave(invalid) {
    return editable && !edit.expired && !edit.composing && !edit.saving && changed() && !invalid;
  }
  function update() {
    if (hasConflict() && !edit.saving && !edit.composing && (!changed() || matchesDraft(current))) {
      edit.start = current;
      if (edit.box.value !== boxText(current)) {
        const { selectionStart, selectionEnd, selectionDirection } = edit.box;
        edit.box.value = current;
        edit.box.setSelectionRange(selectionStart, selectionEnd, selectionDirection);
        if (tab === "files") grow();
      }
    }
    const conflict = hasConflict();
    const invalid = validation();
    const allowed = maySave(invalid);
    const state = edit.saving ? "saving" : conflict ? "conflict" : edit.discard ? "discard" : "edit";
    if (conflict) edit.discard = false;
    if (renderedHead !== state) {
      const hadFocus = head.contains(document.activeElement);
      const heading = el("h2", null, state === "discard" ? "Discard changes?" : title);
      let controls;
      if (state === "saving") controls = [el("span", { class: "file-action", role: "status" }, "Saving…")];
      else if (state === "discard") controls = [button("Keep editing", keep), button("Discard", () => finish(true), "danger")];
      else controls = [
        conflict ? button("Use new version", () => finish(true)) : button("Cancel", cancel),
        button(conflict ? "Save mine" : "Save", save, "primary", !allowed),
      ];
      head.replaceChildren(heading, ...controls);
      if (hadFocus && state !== "saving") focus(controls[0]);
      renderedHead = state;
    }
    const saveButton = head.querySelector("button.primary");
    if (saveButton) saveButton.disabled = !allowed;
    const nextConflict = conflict ? current : undefined;
    if (renderedConflict !== nextConflict) {
      edit.conflict.replaceChildren(...(conflict ? [el("div", { class: "file-conflict" },
        "This file changed while you edited. New version:", readText(current)), el("p", { class: "your-version" }, "Your version")] : []));
      renderedConflict = nextConflict;
    }
    const n = edit.box.value.length;
    edit.help.textContent = rules ? "One rule per line." : !invalid && n >= limits.notes - 500 ? count(n) + " of " + count(limits.notes) + " characters" : "";
    edit.help.hidden = !edit.help.textContent;
    edit.error.textContent = invalid || edit.message || "";
    edit.error.hidden = !edit.error.textContent;
    edit.box.readOnly = edit.saving || unavailable;
    reportDirty();
  }
  function accept(text, canEdit, at, mark) {
    const next = JSON.stringify([text, canEdit, at, mark]);
    const confirmedDraft = edit?.message === SAVE_FAILED && canEdit && matchesDraft(text);
    if (confirmedDraft) edit.message = "";
    if (snapshot === next) {
      if (confirmedDraft) update();
      return;
    }
    snapshot = next;
    current = text;
    editable = canEdit;
    changeTime = at;
    marked = mark;
    refresh();
  }
  function loseAccess() {
    unavailable = true;
    editable = false;
    refresh();
  }
  function refresh() {
    if (!edit) { drawRead(); return; }
    if (!editable && !changed() && !edit.composing && !edit.saving) { finish(true); return; }
    if (!editable) edit.message = SAVE_READ_ONLY;
    else if (edit.message === SAVE_READ_ONLY) edit.message = "";
    update();
  }
  async function save() {
    if (edit.discard && !hasConflict() || !maySave(validation())) return;
    const startText = hasConflict() ? current : edit.start;
    edit.saving = true;
    edit.discard = false;
    edit.message = "";
    readVersion++;
    update();
    try {
      const response = await request("save", { file: key, start: startText, text: edit.box.value });
      if (response.ok || response.status === 409) {
        const result = await response.json();
        edit.saving = false;
        offset = Date.parse(result.now) - Date.now();
        if (response.ok) emptySaved = result.text === "";
        accept(result.text, result.editable, response.ok ? result.now : changeTime,
          rules && result.text.split("\n").includes(marked?.text) ? marked : undefined);
        if (response.ok) { finish(section.contains(document.activeElement) || document.activeElement === document.body); return; }
      } else if (response.status === 401 || response.status === 410) {
        edit.expired = true;
        edit.message = SAVE_EXPIRED;
      } else edit.message = response.status === 422 ? SAVE_HIDDEN_LINE : SAVE_FAILED;
    } catch {
      edit.message = SAVE_FAILED;
    } finally {
      if (edit) { edit.saving = false; update(); if (document.activeElement === document.body) focus(edit.box); }
      readVersion++;
    }
    read();
  }
  return { section, accept, loseAccess, dirty: changed, saving: () => !!edit?.saving, show: () => { if (edit) grow(); } };
}

const editors = [
  fileSection("rules", "Rules", "preferences.md", "For example: Ask me before you merge a PR."),
  fileSection("notes", "Notes", "notes.md", "Goal, decisions, open questions"),
];
files.append(...editors.map(({ section }) => section));
`;
