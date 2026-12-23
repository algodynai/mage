// electron-builder skips node_modules folders in extraResources, and gateway.asar.unpacked has one.
// This hook copies the gateway archive and its unpacked files into the app before signing.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { GATEWAY_ARCHIVE } from "./pack-gateway.mjs";

const buildDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "build");

/** @param {import("electron-builder").AfterPackContext} context */
export default async function afterPack(context) {
  const appName = `${context.packager.appInfo.productFilename}.app`;
  const resources = path.join(context.appOutDir, appName, "Contents", "Resources");
  for (const name of [GATEWAY_ARCHIVE, `${GATEWAY_ARCHIVE}.unpacked`]) {
    fs.cpSync(path.join(buildDir, name), path.join(resources, name), { recursive: true });
  }
}
