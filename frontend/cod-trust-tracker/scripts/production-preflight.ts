import { readFileSync } from "node:fs";
import { parseAppToml, validateProductionEnv } from "./preflight-checks";

function readToml() {
  try {
    return parseAppToml(readFileSync(new URL("../shopify.app.toml", import.meta.url), "utf8"));
  } catch {
    return null;
  }
}

const { errors, warnings, notes } = validateProductionEnv(process.env, readToml());

for (const warning of warnings) console.warn(`WARNING: ${warning}`);
for (const note of notes) console.log(note);

if (errors.length) {
  for (const error of errors) console.error(`ERROR: ${error}`);
  process.exitCode = 1;
} else {
  console.log("Production runtime configuration passed.");
}
