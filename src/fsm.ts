import "dotenv/config";
import { Events } from "discord.js";
import { createClient } from "./client.js";
import { installEvents } from "./events/index.js";
import { registerCommands } from "./register.js";
import { db, initializeDatabase, log } from "./database/index.js";

// FSM: the Flux server bot. Owns every slash command and the live server
// events (interactions, tickets, automod, logging, welcome). FSB keeps the
// data/backend side (see src/index.ts).
const token = (process.env.FSM_TOKEN || process.env.DISCORD_TOKEN)?.trim();
const clientId = (
  process.env.FSM_CLIENT_ID || process.env.DISCORD_CLIENT_ID
)?.trim();
if (!token || !clientId)
  throw new Error("Set FSM_TOKEN and FSM_CLIENT_ID in .env.");

const client = createClient();
installEvents(client);
client.once(Events.ClientReady, (ready) => {
  log.info(
    { userId: ready.user.id, guilds: ready.guilds.cache.size },
    "FSM ready",
  );
});
let stopping = false;
async function shutdown(reason: string) {
  if (stopping) return;
  stopping = true;
  log.info({ reason }, "FSM stopping");
  const deadline = setTimeout(() => process.exit(1), 15000);
  deadline.unref();
  try {
    await client.destroy();
    await db.$disconnect();
  } finally {
    clearTimeout(deadline);
  }
}
process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("SIGTERM", () => void shutdown("SIGTERM"));
try {
  initializeDatabase();
  await db.$connect();
  const count = await registerCommands(
    token,
    clientId,
    process.env.DISCORD_TEST_GUILD?.trim() || undefined,
  );
  log.info({ count }, "FSM commands registered");
  await client.login(token);
} catch (error) {
  log.fatal(
    { type: (error as Error).name, code: (error as { code?: unknown }).code },
    "FSM startup failed",
  );
  process.exitCode = 1;
  await shutdown("startup failure");
}
