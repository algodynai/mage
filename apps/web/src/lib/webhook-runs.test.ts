import { describe, expect, it } from "vitest";
import {
  webhookCallDuration,
  webhookCallHref,
  webhookCallReasonText,
  webhookCallStatus,
  webhookNameFromRunKey,
  webhookRunsPath,
} from "./webhook-runs";

describe("webhook run helpers", () => {
  it("builds an encoded run history path", () => {
    expect(webhookRunsPath("pif agent@mac-studio", "build/main")).toBe(
      "/agents/pif%20agent%40mac-studio/webhooks/build%2Fmain/runs",
    );
  });

  it("reads the decoded webhook name from a run key", () => {
    expect(webhookNameFromRunKey("webhook:revolut-statement:abc")).toBe("revolut-statement");
    expect(webhookNameFromRunKey("webhook:build%2Fmain:x")).toBe("build/main");
    // A malformed escape is kept raw, as decodeRouteParam does.
    expect(webhookNameFromRunKey("webhook:bad%ZZ:1")).toBe("bad%ZZ");
    expect(webhookNameFromRunKey("job:bank-sync:123")).toBeUndefined();
    expect(webhookNameFromRunKey("webhook:no-id")).toBeUndefined();
    expect(webhookNameFromRunKey("webhook::1")).toBeUndefined();
  });

  it.each([
    ["running", "running"],
    ["done", "done"],
    ["failed", "failed"],
    ["stopped", "stopped"],
    ["skipped", "skipped"],
    ["refused", "refused"],
    [undefined, "unknown"],
  ] as const)("maps outcome %s to status %s", (outcome, expected) => {
    expect(webhookCallStatus(outcome)).toBe(expected);
  });

  it("explains skipped and refused calls", () => {
    expect(webhookCallReasonText({ outcome: "skipped", reason: "duplicate" }, "Pif")).toBe("Same call already received");
    expect(webhookCallReasonText({ outcome: "skipped" }, "Pif")).toBe("The check script didn’t wake Pif");
    expect(webhookCallReasonText({ outcome: "refused", reason: "bad_signature" }, "Pif")).toBe("The signature didn’t match");
    expect(webhookCallReasonText({ outcome: "refused", reason: "too_large" }, "Pif")).toBe("Over the size limit");
    expect(webhookCallReasonText({ outcome: "refused", reason: "owner_missing" }, "Pif")).toBe("The webhook has no owner");
    expect(webhookCallReasonText({ outcome: "refused", reason: "owner_needs_multi_user" }, "Pif")).toBe("Mine needs multi-user mode");
    expect(webhookCallReasonText({ outcome: "refused" }, "Pif")).toBeUndefined();
    expect(webhookCallReasonText({ outcome: "done" }, "Pif")).toBeUndefined();
  });

  it("computes the call duration from the record's start and finish", () => {
    const at = "2026-11-30T22:14:00.000Z";
    expect(webhookCallDuration({ at, outcome: "done", finishedAt: "2026-11-30T22:14:46.000Z" }, Date.parse(at))).toBe("46s");
    expect(webhookCallDuration({ at, outcome: "failed", finishedAt: "2026-11-30T22:15:04.000Z" }, Date.parse(at))).toBe("1m 4s");
    expect(webhookCallDuration({ at, outcome: "stopped", finishedAt: "2026-11-30T22:14:12.000Z" }, Date.parse(at))).toBe("12s");
    expect(webhookCallDuration({ at, outcome: "done" }, Date.parse(at))).toBe("");
  });

  it("uses time so far for a running call and no time for skipped, refused or unknown calls", () => {
    const at = "2026-11-30T22:14:00.000Z";
    const now = Date.parse(at) + 12_000;
    expect(webhookCallDuration({ at, outcome: "running" }, now)).toBe("12s");
    expect(webhookCallDuration({ at, outcome: "skipped", finishedAt: "2026-11-30T22:14:01.000Z" }, now)).toBe("");
    expect(webhookCallDuration({ at, outcome: "refused", finishedAt: "2026-11-30T22:14:01.000Z" }, now)).toBe("");
    expect(webhookCallDuration({ at, finishedAt: "2026-11-30T22:14:01.000Z" }, now)).toBe("");
  });

  it("links only calls that started a run", () => {
    expect(webhookCallHref("pif@mac-studio", { run: "webhook:revolut-statement:abc" })).toBe(
      "/chat/pif%40mac-studio?run=webhook%3Arevolut-statement%3Aabc",
    );
    expect(webhookCallHref("pif", {})).toBeUndefined();
  });
});
