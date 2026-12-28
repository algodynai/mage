import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { readFixedGatewayPort, readFixedUiPort } from "./fixed-port.js";

// ALG-1167: files in a temporary home, from the Testing Decisions of ALG-1167 (approved by Pom on the issue).
let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "fixed-port-"));
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

const write = (config: unknown, name = "mage.json") =>
  fs.writeFileSync(path.join(home, name), typeof config === "string" ? config : JSON.stringify(config));
const google = { google: { clientId: "client-one", clientSecret: "$env:SECRET" } };
const on = { extensions: { multiUser: { enabled: true, oauth: google } } };

it.each<[string, unknown, number]>([
  ["the saved port", { ...on, gateway: { port: 4007 } }, 4007],
  ["4000 without a saved port", on, 4000],
])("fixes the gateway on %s with Google sign-in", (_name, config, port) => {
  write(config);
  expect(readFixedGatewayPort(home)).toBe(port);
});

it("reads yoplai.json when mage.json is absent", () => {
  write({ ...on, gateway: { port: 4008 } }, "yoplai.json");
  expect(readFixedGatewayPort(home)).toBe(4008);
  write({ gateway: { port: 4008 } });
  expect(readFixedGatewayPort(home)).toBeUndefined();
});

it.each<[string, unknown]>([
  ["multi-user off", { extensions: { multiUser: { enabled: false, oauth: google } } }],
  ["email sign-in only", { extensions: { multiUser: { enabled: true, emailAndPassword: { enabled: true } } } }],
  ["a server.baseUrl", { ...on, server: { baseUrl: "https://mage.example.test" } }],
  ["a web.baseUrl", { ...on, web: { baseUrl: "https://mage.example.test" } }],
  ["no multi-user", { gateway: { port: 4007 } }],
  // The gateway reports the bad config.
  ["invalid JSON", "{"],
  ["an empty config", "null"],
])("leaves the port free to move with %s", (_name, config) => {
  write(config);
  expect(readFixedGatewayPort(home)).toBeUndefined();
});

it("leaves the port free to move without a config", () => {
  expect(readFixedGatewayPort(home)).toBeUndefined();
});

// ALG-1203: files in a temporary home, from the Testing Decisions of the issue.
const hostName = "desk.example.ts.net";

it.each<[string, unknown, number]>([
  ["the saved UI port", { remoteAccess: { hostName, uiPort: 3007 } }, 3007],
  ["3000 without a saved UI port", { remoteAccess: { hostName } }, 3000],
])("fixes the UI on %s with a host name", (_name, config, port) => {
  write(config);
  expect(readFixedUiPort(home)).toBe(port);
});

it.each<[string, unknown]>([
  ["no host name", { ui: { port: 3007 } }],
  ["a removed host name", { remoteAccess: { uiPort: 3007 } }],
  ["multi-user", { ...on, remoteAccess: { hostName, uiPort: 3007 } }],
  ["invalid JSON", "{"],
])("leaves the UI port free to move with %s", (_name, config) => {
  write(config);
  expect(readFixedUiPort(home)).toBeUndefined();
});
