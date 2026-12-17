import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

// Per-guild settings in one small JSON file. No database needed.
const FILE = join(process.env.FSM_DATA_DIR || "data", "settings.json");
let all = {};
try {
  all = JSON.parse(readFileSync(FILE, "utf8"));
} catch {}

export function get(guildId) {
  return all[guildId] || {};
}

export function set(guildId, patch) {
  all[guildId] = { ...get(guildId), ...patch };
  mkdirSync(dirname(FILE), { recursive: true });
  writeFileSync(FILE, JSON.stringify(all, null, 2));
  return all[guildId];
}
