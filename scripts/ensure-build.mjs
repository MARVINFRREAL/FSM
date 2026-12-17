import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { config } from "dotenv";

config({ quiet: true });
if (
  !process.env.DISCORD_TOKEN?.trim() ||
  !process.env.DISCORD_CLIENT_ID?.trim()
) {
  console.error(
    "Set DISCORD_TOKEN and DISCORD_CLIENT_ID in .env, then run npm start.",
  );
  process.exit(1);
}
if (!existsSync("node_modules/@prisma/client/package.json")) {
  console.error("Run npm ci to install FSB’s dependencies.");
  process.exit(1);
}
if (!existsSync("dist/src/index.js")) {
  for (const args of [
    ["node_modules/prisma/build/index.js", "generate"],
    ["node_modules/typescript/bin/tsc"],
  ]) {
    const result = spawnSync(process.execPath, args, { stdio: "inherit" });
    if (result.error) throw result.error;
    if (result.status !== 0) process.exit(result.status ?? 1);
  }
}
