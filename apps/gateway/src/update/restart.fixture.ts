// A small gateway stand-in: it holds a port, one shutdown step stalls, and the same process starts again.
import net from "node:net";
import { runShutdown } from "../cli/shutdown.js";
import { restartGateway } from "./restart.js";

const port = Number(process.argv[2]);
const generation = process.env.GENERATION ?? "1";
const server = net.createServer();

server.listen(port, "127.0.0.1", () => {
  const bound = (server.address() as net.AddressInfo).port;
  console.log(`generation=${generation} pid=${process.pid} port=${bound} cwd=${process.cwd()} loaded=${process.env.LOADED ?? "no"}`);
  if (generation === "2") return server.close();
  process.env.LOADED = "yes";
  process.argv[2] = String(bound);
  void restartGateway({
    shutdown: (exit) => runShutdown([["stall", () => new Promise<void>(() => {})]], { deadlineMs: 100, exit, logError: () => {} }),
    swap: async () => { console.log("swapped"); },
    env: { ...process.env, LOADED: undefined, GENERATION: "2" },
    log: (message) => console.log(message),
  });
});
