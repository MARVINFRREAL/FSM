import {
  AttachmentBuilder,
  ChannelType,
  PermissionFlagsBits,
  type Guild,
} from "discord.js";
import { db, log } from "../../database/index.js";
import { saveSetting } from "../../config/settings.js";
import {
  command,
  opt,
  choice,
  str,
  respond,
  channelId,
  type CommandContext,
} from "../../handlers/types.js";
import { UserError } from "../../components/builders/panel.js";
const management = "management" as const;
const metrics = [
  "Members",
  "Humans",
  "Bots",
  "Boosts",
  "Channels",
  "Roles",
  "Tickets Open",
];
const metric = choice("metric", metrics);
const pending = new Map<string, NodeJS.Timeout>();
export async function statistics(guild: Guild) {
  const members = await guild.members.fetch();
  const bots = members.filter((m) => m.user.bot).size;
  const total = guild.memberCount;
  return {
    Members: total,
    Humans: Math.max(0, total - bots),
    Bots: bots,
    Boosts: guild.premiumSubscriptionCount ?? 0,
    Channels: guild.channels.cache.filter((c) => !c.isThread()).size,
    Roles: Math.max(0, guild.roles.cache.size - 1),
    "Tickets Open": await db.ticket.count({
      where: { guildId: guild.id, state: "open" },
    }),
  };
}
export async function refreshStats(guild: Guild) {
  const rows = await db.statisticsChannel.findMany({
    where: { guildId: guild.id },
  });
  if (!rows.length) return;
  const counts = await statistics(guild);
  for (const row of rows) {
    const channel = await guild.channels.fetch(row.channelId);
    if (channel?.type === ChannelType.GuildVoice) {
      const name =
        row.metric +
        ": " +
        counts[row.metric as keyof typeof counts].toLocaleString("en-US");
      if (channel.name !== name) await channel.setName(name);
    } else if (!channel)
      await db.statisticsChannel.deleteMany({
        where: { guildId: guild.id, channelId: row.channelId },
      });
  }
}
export function queueStats(guild: Guild) {
  if (pending.has(guild.id)) return;
  const timeout = setTimeout(() => {
    pending.delete(guild.id);
    void refreshStats(guild).catch((error) =>
      log.warn(
        { guildId: guild.id, type: (error as Error).name },
        "Stat refresh failed",
      ),
    );
  }, 120000);
  timeout.unref();
  pending.set(guild.id, timeout);
}
const periods = { daily: 1, weekly: 7, monthly: 30 };
const period = choice("period", Object.keys(periods), false);
async function analytics(ctx: CommandContext, kind: string) {
  const { i } = ctx;
  const selected = (i.options.getString("period") ??
    "weekly") as keyof typeof periods;
  const since = new Date(Date.now() - periods[selected] * 86400000);
  const guildId = i.guildId;
  const data: Record<string, unknown> = {
    period: selected,
    since: since.toISOString(),
  };
  if (["overview", "members", "export"].includes(kind)) {
    const counts = await db.auditLog.groupBy({
      by: ["action"],
      where: {
        guildId,
        createdAt: { gte: since },
        action: {
          in: [
            "Member joined",
            "Member left",
            "Boost started",
            "Boost ended",
            "Command",
          ],
        },
      },
      _count: true,
    });
    const byAction = Object.fromEntries(
      counts.map((row) => [row.action, row._count]),
    );
    Object.assign(data, {
      members: i.guild.memberCount,
      joined: byAction["Member joined"] ?? 0,
      left: byAction["Member left"] ?? 0,
      currentBoosts: i.guild.premiumSubscriptionCount ?? 0,
      newBoosters: byAction["Boost started"] ?? 0,
      commands: byAction.Command ?? 0,
    });
  }
  if (["overview", "tickets", "export"].includes(kind)) {
    const rows = await db.$queryRaw<
      Array<{
        opened: number;
        resolved: number;
        responseMinutes: number | null;
        resolutionMinutes: number | null;
      }>
    >`
   SELECT COUNT(*) FILTER (WHERE julianday("createdAt") >= julianday(${since.toISOString()})) AS opened,
   COUNT(*) FILTER (WHERE julianday("closedAt") >= julianday(${since.toISOString()})) AS resolved,
   AVG((julianday("firstResponseAt") - julianday("createdAt")) * 1440) AS "responseMinutes",
   AVG((julianday("closedAt") - julianday("createdAt")) * 1440) AS "resolutionMinutes"
   FROM "Ticket" WHERE "guildId" = ${guildId} AND
     (julianday("createdAt") >= julianday(${since.toISOString()}) OR julianday("closedAt") >= julianday(${since.toISOString()}))`;
    Object.assign(data, rows[0], {
      opened: Number(rows[0]?.opened ?? 0),
      resolved: Number(rows[0]?.resolved ?? 0),
      suggestions: await db.suggestion.count({
        where: { guildId, createdAt: { gte: since } },
      }),
    });
  }
  if (["overview", "moderation", "export"].includes(kind)) {
    const rows = await db.moderationCase.groupBy({
      by: ["action"],
      where: {
        guildId,
        state: { in: ["complete", "expired"] },
        createdAt: { gte: since },
      },
      _count: true,
    });
    data.moderation = Object.fromEntries(
      rows.map((row) => [row.action, row._count]),
    );
  }
  if (["staff", "export"].includes(kind)) {
    const [active, resolved, actions] = await Promise.all([
      db.staffMember.count({ where: { guildId, active: true } }),
      db.ticket.groupBy({
        by: ["closedBy"],
        where: { guildId, closedBy: { not: null }, closedAt: { gte: since } },
        _count: true,
        orderBy: { _count: { closedBy: "desc" } },
        take: 50,
      }),
      db.moderationCase.groupBy({
        by: ["actorId"],
        where: {
          guildId,
          state: { in: ["complete", "expired"] },
          createdAt: { gte: since },
        },
        _count: true,
        orderBy: { _count: { actorId: "desc" } },
        take: 50,
      }),
    ]);
    Object.assign(data, {
      activeStaff: active,
      ticketClosures: resolved,
      staffActions: actions,
    });
  }
  if (kind === "export")
    return i.editReply({
      files: [
        new AttachmentBuilder(Buffer.from(JSON.stringify(data, null, 2)), {
          name: "fsb-analytics.json",
        }),
      ],
    });
  const body = Object.entries(data)
    .filter(([key]) => !["period", "since"].includes(key))
    .map(
      ([key, value]) =>
        "**" +
        key.replace(/[A-Z]/g, (x) => " " + x.toLowerCase()) +
        "** · " +
        (typeof value === "object"
          ? JSON.stringify(value)
          : typeof value === "number"
            ? Math.round(value * 10) / 10
            : String(value)),
    );
  return respond(i, selected + " server analytics", [body.join("\n")]);
}
export const analyticsCommands = [
  command("stats", "Analytics", "Manage live voice-channel server counters", {
    setup: {
      access: management,
      options: [opt("category", "channel")],
      run: async ({ i }) => {
        await saveSetting(
          i.guild,
          "statisticsCategory",
          channelId(i, "category")!,
        );
        return respond(i, "Statistics category saved");
      },
    },
    create: {
      access: management,
      options: [metric],
      run: async ({ i, config }) => {
        const metric = str(i, "metric");
        const parent = config.statisticsCategory
          ? await i.guild.channels.fetch(config.statisticsCategory)
          : null;
        if (parent?.type !== ChannelType.GuildCategory)
          throw new UserError("Configure a statistics category first.");
        const existing = await db.statisticsChannel.findUnique({
          where: { guildId_metric: { guildId: i.guildId, metric } },
        });
        if (existing)
          throw new UserError("This counter is already configured.");
        const count = (await statistics(i.guild))[
          metric as keyof Awaited<ReturnType<typeof statistics>>
        ];
        const voice = await i.guild.channels.create({
          type: ChannelType.GuildVoice,
          name: metric + ": " + count,
          parent: parent.id,
          permissionOverwrites: [
            {
              id: i.guildId,
              allow: [PermissionFlagsBits.ViewChannel],
              deny: [PermissionFlagsBits.Connect],
            },
          ],
        });
        try {
          await db.statisticsChannel.create({
            data: { guildId: i.guildId, metric, channelId: voice.id },
          });
        } catch (error) {
          await voice.delete().catch(() => undefined);
          throw error;
        }
        return respond(i, "Statistics channel created", [
          "<#" + voice.id + ">",
        ]);
      },
    },
    remove: {
      access: management,
      options: [metric],
      run: async ({ i }) => {
        const key = { guildId: i.guildId, metric: str(i, "metric") };
        const row = await db.statisticsChannel.findUnique({
          where: { guildId_metric: key },
        });
        if (!row)
          throw new UserError("No channel is configured for this metric.");
        await (
          await i.guild.channels.fetch(row.channelId)
        )?.delete("FSB statistics channel removed");
        await db.statisticsChannel.deleteMany({ where: key });
        return respond(i, "Statistics channel removed");
      },
    },
    refresh: {
      access: management,
      run: async ({ i }) => {
        await refreshStats(i.guild);
        return respond(i, "Statistics refreshed");
      },
    },
    overview: {
      run: async ({ i }) =>
        respond(
          i,
          "Server statistics",
          Object.entries(await statistics(i.guild)).map(
            ([key, value]) => key + " · " + value.toLocaleString("en-US"),
          ),
        ),
    },
  }),
  command(
    "analytics",
    "Analytics",
    "Review server activity and export reports",
    Object.fromEntries(
      ["overview", "members", "tickets", "moderation", "staff", "export"].map(
        (kind) => [
          kind,
          {
            access: management,
            options: [period],
            run: (ctx: CommandContext) => analytics(ctx, kind),
          },
        ],
      ),
    ),
  ),
];
