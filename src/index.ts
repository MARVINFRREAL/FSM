import "dotenv/config";
import { createServer } from "node:http";
import { Events } from "discord.js";
import { db, initializeDatabase, log } from "./database/index.js";
import { createClient } from "./client.js";
import { scheduledJobs } from "./services/scheduling/index.js";
import { checkRoblox, deliverRoblox } from "./services/roblox/index.js";
import { renderCopy } from "./commands/management/publishing.js";
import { expireBans } from "./commands/moderation/index.js";
import { closeCommunityEvents } from "./commands/community/engagement.js";
import { maintainTickets } from "./services/tickets/index.js";
import { queueStats } from "./commands/analytics/index.js";
import type { Settings } from "./config/settings.js";

// FSB: the Flux data bot. Keeps the shared database, the Roblox account
// plumbing and the website-facing services running. Slash commands and server
// events live in FSM (src/fsm.ts).
const token = process.env.DISCORD_TOKEN?.trim();
if (!token) throw new Error("Set DISCORD_TOKEN in .env.");
const client = createClient();
let stopping = false;
const health = createServer((request, response) => {
  if (request.url !== "/healthz") {
    response.writeHead(404).end();
    return;
  }
  response.setHeader("Content-Type", "application/json");
  if (stopping || !client.isReady()) {
    response.writeHead(503).end(JSON.stringify({ status: "unavailable" }));
    return;
  }
  void db.$queryRaw`SELECT 1`.then(
    () => response.writeHead(200).end(JSON.stringify({ status: "healthy" })),
    () =>
      response.writeHead(503).end(JSON.stringify({ status: "unavailable" })),
  );
});
health.listen(
  Number(process.env.HEALTH_PORT ?? process.env.SERVER_PORT ?? 8080),
  "0.0.0.0",
);
const timers: NodeJS.Timeout[] = [];
const active = new Set<Promise<unknown>>();
function job(name: string, ms: number, fn: () => Promise<unknown>) {
  let running = false;
  const tick = () => {
    if (stopping || running) return;
    running = true;
    const task = fn().catch((error) =>
      log.error(
        {
          job: name,
          type: (error as Error).name,
          code: (error as { code?: unknown }).code,
        },
        "Background job failed",
      ),
    );
    active.add(task);
    void task.finally(() => {
      running = false;
      active.delete(task);
    });
  };
  timers.push(setInterval(tick, ms));
  tick();
}
async function retention() {
  const configs = await db.guildConfig.findMany({
    select: { guildId: true, settings: true },
  });
  for (const row of configs) {
    const settings = row.settings as Settings;
    const createdAt = {
      lt: new Date(
        Date.now() - Number(settings.retentionDays ?? 90) * 86400000,
      ),
    };
    await db.auditLog.deleteMany({
      where: {
        guildId: row.guildId,
        createdAt,
        action: {
          notIn: ["Ticket blacklist added", "Ticket blacklist removed"],
        },
      },
    });
    await db.announcement.deleteMany({
      where: {
        guildId: row.guildId,
        kind: "update-editor",
        createdAt: { lt: new Date(Date.now() - 86400000) },
      },
    });
  }
}
client.once(Events.ClientReady, (ready) => {
  log.info(
    { userId: ready.user.id, guilds: ready.guilds.cache.size },
    "FSB ready",
  );
  job("scheduled messages", 10000, () => scheduledJobs(client, renderCopy));
  job("Roblox monitoring", 15000, async () => {
    await checkRoblox();
    await deliverRoblox(client);
  });
  job("moderation expiry", 30000, () => expireBans(client));
  job("community events", 15000, () => closeCommunityEvents(client));
  job("ticket maintenance", 60000, () => maintainTickets(client));
  job("retention", 3600000, retention);
  for (const guild of ready.guilds.cache.values()) queueStats(guild);
});
async function shutdown(reason: string) {
  if (stopping) return;
  stopping = true;
  log.info({ reason }, "FSB stopping");
  for (const timer of timers) clearInterval(timer);
  health.close();
  const deadline = setTimeout(() => process.exit(1), 15000);
  deadline.unref();
  try {
    await Promise.allSettled(active);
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
  await client.login(token);
} catch (error) {
  log.fatal(
    { type: (error as Error).name, code: (error as { code?: unknown }).code },
    "FSB startup failed",
  );
  process.exitCode = 1;
  await shutdown("startup failure");
}
