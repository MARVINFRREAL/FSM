import { test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  ChannelType,
  type Client,
  type Guild,
  type GuildMember,
} from "discord.js";
import type { Context } from "../src/handlers/types.js";

test("SQLite initialization, persistence, ticket lifecycle, Roblox deduplication and scheduler recovery", async () => {
  process.env.FSB_DATA_DIR = await mkdtemp(join(tmpdir(), "fsb sqlite test-"));
  const { db, initializeDatabase } = await import("../src/database/index.js");
  initializeDatabase();
  initializeDatabase();
  const { settings, saveSetting } = await import("../src/config/settings.js");
  const { openTicket } = await import("../src/services/tickets/index.js");
  const { ticketComponent } = await import("../src/commands/tickets/index.js");
  const { checkRoblox, deliverRoblox, robloxHealth } =
    await import("../src/services/roblox/index.js");
  const { scheduledJobs } = await import("../src/services/scheduling/index.js");
  const { renderCopy } =
    await import("../src/commands/management/publishing.js");
  const guildId = "fsb-test-" + randomUUID();
  const opener = { id: "opener" } as GuildMember;
  const originalFetch = globalThis.fetch;
  const version = "version-" + randomUUID().replaceAll("-", "").slice(0, 16);
  const next = "version-" + randomUUID().replaceAll("-", "").slice(0, 16);
  let sends = 0;
  let channelCreates = 0;
  let overwrites: unknown;
  const channel = {
    type: ChannelType.GuildText,
    id: "channel-" + guildId,
    permissionsFor: () => ({ has: () => false }),
    send: async () => ({ id: "message-" + ++sends }),
    messages: { edit: async () => undefined },
    permissionOverwrites: {
      edit: async (_id: string, value: unknown) => {
        overwrites = value;
      },
    },
  };
  const actor = {
    id: "staff",
    roles: { cache: new Map([["support", {}]]) },
    permissions: { has: () => false },
    user: { bot: false },
  };
  const guild = {
    id: guildId,
    ownerId: "owner",
    client: { user: { id: "bot" } },
    roles: { everyone: { id: guildId }, cache: new Map([["support", {}]]) },
    channels: {
      fetch: async (id: string) =>
        id === "category"
          ? { type: ChannelType.GuildCategory, id }
          : id === channel.id
            ? channel
            : null,
      create: async () => {
        channelCreates++;
        return channel;
      },
    },
    members: { fetch: async () => actor },
  } as unknown as Guild;
  Object.assign(actor, { guild });
  const replied: string[] = [];
  const commandContext = {
    actor,
    config: { ticketCategory: "category", supportRole: "support" },
    i: {
      guild,
      guildId,
      channelId: channel.id,
      editReply: async (payload: unknown) =>
        replied.push(JSON.stringify(payload)),
      reply: async (payload: unknown) => replied.push(JSON.stringify(payload)),
    },
  } as unknown as Context;
  try {
    await saveSetting(guild, "ticketCategory", "category");
    await saveSetting(guild, "ticketLimit", "1");
    await saveSetting(guild, "robloxChannel", channel.id);
    assert.equal((await settings(guildId)).ticketCategory, "category");
    assert.equal((await settings(guildId)).ticketLimit, "1");
    await saveSetting(guild, "ticketLimit", "");
    assert.equal((await settings(guildId)).ticketLimit, undefined);
    const opened = await Promise.allSettled(
      Array.from({ length: 2 }, () =>
        openTicket(
          guild,
          opener,
          commandContext.config,
          "General Support",
          "A legitimate issue",
        ),
      ),
    );
    assert.equal(
      opened.filter((result) => result.status === "fulfilled").length,
      1,
    );
    assert.equal(channelCreates, 1);
    await ticketComponent(commandContext, "claim");
    assert.equal(
      (await db.ticket.findFirstOrThrow({ where: { guildId } })).assigneeId,
      "staff",
    );
    await ticketComponent(commandContext, "confirm", "staff");
    const ticket = await db.ticket.findFirstOrThrow({ where: { guildId } });
    assert.equal(ticket.state, "closed");
    assert.equal(ticket.activeKey, null);
    assert.deepEqual(overwrites, { SendMessages: false });
    assert.equal(replied.length, 2);

    let current = version;
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ Windows: current }));
    assert.equal(await checkRoblox(), 1);
    robloxHealth.nextAttempt = 0;
    assert.equal(await checkRoblox(), 0);
    assert.equal(
      await db.robloxVersion.count({
        where: { platform: "Windows", version },
      }),
      1,
    );
    current = next;
    robloxHealth.nextAttempt = 0;
    assert.equal(await checkRoblox(), 1);
    const monitor = {
      user: { id: "bot" },
      guilds: { cache: new Map([[guildId, guild]]) },
    } as unknown as Client;
    const beforeRoblox = sends;
    await deliverRoblox(monitor);
    await deliverRoblox(monitor);
    assert.equal(sends, beforeRoblox + 1);
    current = version;
    robloxHealth.nextAttempt = 0;
    assert.equal(await checkRoblox(), 1);
    assert.equal(
      await db.robloxVersion.count({
        where: { platform: "Windows", version },
      }),
      2,
    );

    const dueAt = new Date(Date.now() - 60000);
    const job = await db.scheduledMessage.create({
      data: {
        guildId,
        channelId: channel.id,
        authorId: "staff",
        kind: "reminder",
        data: { body: "Recovered reminder" },
        dueAt,
        state: "running",
        leaseUntil: new Date(Date.now() - 5000),
      },
    });
    const client = {
      guilds: { fetch: async () => guild },
    } as unknown as Client;
    const before = sends;
    await Promise.all([
      scheduledJobs(client, renderCopy),
      scheduledJobs(client, renderCopy),
    ]);
    assert.equal(sends, before + 1);
    assert.equal(
      (await db.scheduledMessage.findUniqueOrThrow({ where: { id: job.id } }))
        .state,
      "sent",
    );
  } finally {
    globalThis.fetch = originalFetch;
    await db.$transaction([
      db.auditLog.deleteMany({ where: { guildId } }),
      db.announcement.deleteMany({ where: { guildId } }),
      db.robloxVersion.deleteMany({
        where: { platform: "Windows", version: { in: [version, next] } },
      }),
      db.scheduledMessage.deleteMany({ where: { guildId } }),
      db.ticket.deleteMany({ where: { guildId } }),
      db.guildConfig.deleteMany({ where: { guildId } }),
    ]);
    await db.$disconnect();
    await rm(process.env.FSB_DATA_DIR!, { recursive: true, force: true });
  }
});
