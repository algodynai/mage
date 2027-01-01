import crypto from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import {
  detectKnownWebhookType,
  resolveSigningSecret,
  verifyWebhookSignature,
} from "./verify.js";

function sign(
  payload: string,
  secret: string,
  encoding: "hex" | "base64" = "hex"
): string {
  return crypto.createHmac("sha256", secret).update(payload).digest(encoding);
}

describe("webhook signature verification", () => {
  afterEach(() => {
    delete process.env.WEBHOOK_SECRET;
  });

  it("verifies GitHub sha256 signatures", () => {
    const payload = '{"action":"opened"}';
    const signature = `sha256=${sign(payload, "secret")}`;
    const headers = new Headers({ "x-hub-signature-256": signature });

    expect(
      verifyWebhookSignature({
        webhookName: "github",
        headers,
        payload,
        signingSecret: "secret",
      })
    ).toBe(true);
    expect(
      verifyWebhookSignature({
        webhookName: "github",
        headers,
        payload,
        signingSecret: "wrong",
      })
    ).toBe(false);
  });

  it("verifies Notion hex signatures", () => {
    const payload = '{"page":"updated"}';
    const headers = new Headers({
      "x-notion-signature": sign(payload, "secret"),
    });

    expect(
      verifyWebhookSignature({
        webhookName: "notion",
        headers,
        payload,
        signingSecret: "secret",
      })
    ).toBe(true);
  });

  it("verifies Zendesk base64 signatures", () => {
    const payload = '{"ticket":123}';
    const headers = new Headers({
      "x-zendesk-webhook-signature": sign(payload, "secret", "base64"),
    });

    expect(
      verifyWebhookSignature({
        webhookName: "zendesk",
        headers,
        payload,
        signingSecret: "secret",
      })
    ).toBe(true);
  });

  it("rejects a signature scheme it cannot identify", () => {
    expect(verifyWebhookSignature({ webhookName: "incoming", headers: new Headers(), payload: "{}", signingSecret: "fixture-key" })).toBe(false);
  });

  it.each([{}, { signingSecret: undefined }, { signingSecret: null }, { signingSecret: 123 }])(
    "rejects a missing or invalid signing secret (%j)",
    (input) => {
      const payload = "{}";
      const headers = new Headers({ "x-hub-signature-256": `sha256=${sign(payload, "fixture-key")}` });
      expect(verifyWebhookSignature({ webhookName: "github", headers, payload, ...input })).toBe(false);
    },
  );

  it("resolves $env signing secrets", () => {
    process.env.WEBHOOK_SECRET = "from-env";

    expect(resolveSigningSecret("$env:WEBHOOK_SECRET")).toBe("from-env");
  });

  it("detects known types by header presence", () => {
    expect(
      detectKnownWebhookType(
        "custom",
        new Headers({ "x-hub-signature-256": "sha256=abc" })
      )
    ).toBe("github");
  });

  // The form of https://linear.app/developers/webhooks: the hex HMAC-SHA256 of the raw body.
  it("verifies Linear signatures, by the name of the webhook or by the header", () => {
    const payload = '{"action":"create"}';
    const headers = new Headers({ "linear-signature": sign(payload, "secret") });
    for (const webhookName of ["linear-bugs", "project-1a2b3c4d"]) {
      expect(verifyWebhookSignature({ webhookName, headers, payload, signingSecret: "secret" })).toBe(true);
      expect(verifyWebhookSignature({ webhookName, headers, payload, signingSecret: "wrong" })).toBe(false);
      expect(verifyWebhookSignature({ webhookName, headers, payload: '{"action":"remove"}', signingSecret: "secret" })).toBe(false);
    }
  });
});
