import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkBuilderEnv, readGatewayVersion, releaseOptions, stapleRelease } from "./mac-release.mjs";
import sign from "./mac-sign.mjs";

vi.mock("node:child_process", () => ({ execFileSync: vi.fn(), spawnSync: vi.fn() }));

const fingerprint = "A".repeat(40);
const input = { MAGE_MAC_IDENTITY: fingerprint, APPLE_KEYCHAIN_PROFILE: "test-profile" };

let directory: string;
beforeEach(() => {
  vi.resetAllMocks();
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "mage-mac-release-test-"));
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(directory, { recursive: true, force: true });
});

describe("checkBuilderEnv", () => {
  it("allows a build directory without an environment file", () => {
    expect(() => checkBuilderEnv(directory)).not.toThrow();
  });

  it.each(["", "APPLE_ID=test"])("rejects an environment file with contents %j", (contents) => {
    fs.writeFileSync(path.join(directory, "electron-builder.env"), contents);
    expect(() => checkBuilderEnv(directory)).toThrow("Move apps/desktop/electron-builder.env");
  });

  it("rejects a dangling environment file symlink", () => {
    fs.symlinkSync("missing.env", path.join(directory, "electron-builder.env"));
    expect(() => checkBuilderEnv(directory)).toThrow("Move apps/desktop/electron-builder.env");
  });
});

describe("releaseOptions", () => {
  it("requires the profile before it searches for the certificate", () => {
    expect(() => releaseOptions({})).toThrow("MAGE_MAC_IDENTITY");
    expect(() => releaseOptions({ MAGE_MAC_IDENTITY: fingerprint })).toThrow("APPLE_KEYCHAIN_PROFILE");
    expect(execFileSync).not.toHaveBeenCalled();
  });

  it("rejects an identity that cannot sign Developer ID apps", () => {
    vi.mocked(execFileSync).mockReturnValue(`  1) ${fingerprint} "Apple Development: Test (TESTTEAMID)"\n`);
    expect(() => releaseOptions(input)).toThrow("Developer ID Application identity");
  });

  it("uses the selected Developer ID identity and only the keychain profile", () => {
    vi.mocked(execFileSync).mockReturnValue(`  1) ${fingerprint} "Developer ID Application: Test (TESTTEAMID)"\n`);
    const { args, env } = releaseOptions({
      ...input,
      APPLE_ID: "test",
      APPLE_APP_SPECIFIC_PASSWORD: "test",
      APPLE_API_KEY_ID: "test",
      APPLE_API_ISSUER: "test",
      APPLE_TEAM_ID: "test",
      CSC_LINK: "test",
    });
    expect(args).toContain(`-c.mac.identity=${fingerprint}`);
    expect(env).toEqual({ ...input, MAGE_SIGNING_TEAM: "TESTTEAMID" });
  });

  it("preserves an explicit APPLE_KEYCHAIN for the keychain profile", () => {
    vi.mocked(execFileSync).mockReturnValue(`  1) ${fingerprint} "Developer ID Application: Test (TESTTEAMID)"\n`);
    const keychain = "/Users/example/Library/Keychains/signing.keychain-db";
    const { env } = releaseOptions({ ...input, APPLE_KEYCHAIN: `  ${keychain}  ` });
    expect(env.APPLE_KEYCHAIN).toBe(keychain);
  });

  it("configures the gateway version, arm64 zip target, and GitHub release feed without putting the DMG in the feed", () => {
    vi.mocked(execFileSync).mockReturnValue(`  1) ${fingerprint} "Developer ID Application: Test (TESTTEAMID)"\n`);
    const { args } = releaseOptions(input, "0.42.3");
    expect(args).toContain("-c.extraMetadata.version=0.42.3");
    expect(args).toContain("-c.dmg.writeUpdateInfo=false");
    const macIdx = args.indexOf("--mac");
    expect(macIdx).toBeGreaterThanOrEqual(0);
    expect(args.slice(macIdx, macIdx + 5)).toEqual(["--mac", "dir", "dmg", "zip", "--arm64"]);
    expect(args.some((arg) => arg.startsWith("-c.mac.target."))).toBe(false);
    expect(args).toContain("-c.publish.provider=github");
    expect(args).toContain("-c.publish.owner=algodynai");
    expect(args).toContain("-c.publish.repo=mage");
    expect(args).toContain("-c.publish.releaseType=release");
  });

  it("reads the version from apps/gateway/package.json", () => {
    const gatewayDir = path.join(directory, "apps", "gateway");
    fs.mkdirSync(gatewayDir, { recursive: true });
    fs.writeFileSync(path.join(gatewayDir, "package.json"), JSON.stringify({ name: "@mage/gateway", version: "0.42.3" }));
    expect(readGatewayVersion(directory)).toBe("0.42.3");
  });
});

describe("sign", () => {
  it("blocks app submission when the Mach-O audit fails after signing", async () => {
    const file = path.join(directory, "gateway.node");
    fs.writeFileSync(file, Buffer.from("feedfacf", "hex"));
    vi.stubEnv("MAGE_SIGNING_TEAM", "TESTTEAMID");
    vi.mocked(execFileSync).mockReturnValueOnce("Mach-O").mockReturnValueOnce("Mach-O").mockReturnValueOnce("arm64");
    const doSign = vi.fn().mockResolvedValue(undefined);
    vi.mocked(spawnSync).mockImplementation((_command, args) => {
      expect(doSign).toHaveBeenCalledOnce();
      return {
        status: args?.[0] === "--verify" ? 1 : 0,
        stderr: "flags=0x10000(runtime)\nTimestamp=Test\n",
        stdout: "",
        output: [],
        pid: 0,
        signal: null,
      };
    });
    const submit = vi.fn();

    await expect(sign({ app: directory, identity: fingerprint }, { doSign }).then(submit))
      .rejects.toThrow("gateway.node: Developer ID signature check failed.");
    expect(spawnSync).toHaveBeenCalledWith("codesign", expect.arrayContaining(["--verify", file]));
    expect(submit).not.toHaveBeenCalled();
  });
});

describe("stapleRelease", () => {
  it.each(["Invalid", "In Progress"])("does not staple the DMG when Apple returns %s", (status) => {
    const env = { ...input, MAGE_SIGNING_TEAM: "TESTTEAMID" };
    const dmg = path.join(directory, "Mage-0.0.0-arm64.dmg");
    vi.mocked(execFileSync).mockReturnValueOnce("").mockReturnValueOnce("")
      .mockReturnValueOnce(JSON.stringify({ status, id: "test-id" }));

    expect(() => stapleRelease(directory, "0.0.0", env)).toThrow("The notary service did not accept the DMG.");
    expect(execFileSync).toHaveBeenCalledWith("xcrun", ["notarytool", "submit", dmg,
      "--keychain-profile", input.APPLE_KEYCHAIN_PROFILE, "--wait", "--output-format", "json"], expect.any(Object));
    expect(execFileSync).not.toHaveBeenCalledWith("xcrun", ["stapler", "staple", dmg], expect.anything());
  });

  it("passes --keychain to notarytool submit when APPLE_KEYCHAIN is set", () => {
    const keychain = "/Users/example/Library/Keychains/signing.keychain-db";
    const env = { ...input, APPLE_KEYCHAIN: keychain, MAGE_SIGNING_TEAM: "TESTTEAMID" };
    const dmg = path.join(directory, "Mage-0.0.0-arm64.dmg");
    vi.mocked(execFileSync)
      .mockReturnValueOnce("")
      .mockReturnValueOnce("")
      .mockReturnValueOnce(JSON.stringify({ status: "Accepted", id: "ok-id" }))
      .mockReturnValueOnce("")
      .mockReturnValueOnce("");

    stapleRelease(directory, "0.0.0", env);
    expect(execFileSync).toHaveBeenCalledWith("xcrun", [
      "notarytool", "submit", dmg,
      "--keychain-profile", input.APPLE_KEYCHAIN_PROFILE,
      "--keychain", keychain,
      "--wait", "--output-format", "json",
    ], expect.any(Object));
  });
});
