import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const router = join(dirname(require.resolve("@react-router/dev/package.json")), "bin.js");
const env = { ...process.env };

// Older versions of Shopify CLI send the preview origin in HOST.
if (!env.SHOPIFY_APP_URL && /^https?:\/\//.test(env.HOST ?? "")) {
  env.SHOPIFY_APP_URL = env.HOST;
}

const commands = [
  { name: "Shopify web app", args: [router, "dev"] },
  { name: "Shopify order worker", args: ["--import", "tsx", "scripts/worker.server.ts"] },
];
const children = commands.map(({ name, args }) => ({
  name,
  child: spawn(process.execPath, args, { env, stdio: "inherit" }),
}));

let stopping = false;

function stop() {
  if (stopping) return;
  stopping = true;
  for (const { child } of children) {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
  }
}

process.once("SIGINT", stop);
process.once("SIGTERM", stop);

for (const { name, child } of children) {
  child.once("error", () => {
    console.error(`Could not start the ${name}.`);
    process.exitCode = 1;
    stop();
  });
  child.once("exit", (code) => {
    if (stopping) return;
    console.error(`The ${name} stopped unexpectedly.`);
    process.exitCode = code || 1;
    stop();
  });
}
