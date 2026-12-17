import { db } from "../../database/index.js";
import { saveSetting, type Settings } from "../../config/settings.js";
import {
  buttons,
  link,
  panel,
  stamp,
} from "../../components/builders/panel.js";
import {
  command,
  opt,
  str,
  respond,
  channelId,
  optional,
  type CommandContext,
} from "../../handlers/types.js";
import type { GuildMember } from "discord.js";
import { audit } from "../../services/logging/index.js";
const access = "management" as const;
export function welcomePanel(
  member: GuildMember,
  config: Settings,
  leaving = false,
) {
  const fallback = leaving
    ? "{user.mention} left {server.name}."
    : "Welcome, {user.mention}. Thank you for joining our community.";
  const pairs: Record<string, string> = {
    "server.name": member.guild.name,
    "user.mention": "<@" + member.id + ">",
    "user.name": member.user.username,
    "server.memberCount": String(member.guild.memberCount),
    "user.joinedAt": member.joinedAt ? stamp(member.joinedAt) : "Unknown",
  };
  const copy =
    (leaving ? config.goodbyeMessage : config.welcomeMessage) ?? fallback;
  const links = leaving
    ? []
    : [
        ["Server rules", config.rulesLink],
        ["Support center", config.supportLink],
        ["Announcements", config.announcementLink],
      ].flatMap(([label, url]) => (label && url ? [link(label, url)] : []));
  return panel(
    leaving
      ? "Goodbye from " + member.guild.name
      : "Welcome to " + member.guild.name,
    [
      copy.replace(/\{([\w.]+)\}/g, (full, key) => pairs[key] ?? full),
      leaving
        ? ""
        : "**Member count** · " +
          pairs["server.memberCount"] +
          "\n**Joined** · " +
          pairs["user.joinedAt"],
    ],
    {
      banner: leaving ? undefined : config.welcomeBanner,
      rows: links.length ? [buttons(...links)] : [],
    },
  );
}
async function setup(ctx: CommandContext, leaving: boolean) {
  const { i, actor } = ctx;
  await saveSetting(
    i.guild,
    leaving ? "goodbyeChannel" : "welcomeChannel",
    channelId(i)!,
  );
  await saveSetting(
    i.guild,
    leaving ? "goodbyeMessage" : "welcomeMessage",
    str(i, "message"),
  );
  if (!leaving && optional(i, "banner"))
    await saveSetting(i.guild, "welcomeBanner", str(i, "banner"));
  await audit(
    i.guild,
    "Configuration updated",
    actor.id,
    leaving ? "goodbye" : "welcome",
  );
  return respond(
    i,
    leaving ? "Goodbye message saved" : "Welcome message saved",
  );
}
const options = [
  opt("channel", "channel"),
  opt("message", "string", true, 1800),
];
export const welcomeCommands = [
  command("welcome", "Management", "Configure welcome messages and previews", {
    setup: {
      access,
      options: [...options, opt("banner", "string", false, 512)],
      run: (ctx) => setup(ctx, false),
    },
    preview: {
      access,
      run: async ({ i, actor, config }) =>
        i.editReply(welcomePanel(actor, config)),
    },
    enable: {
      access,
      run: async ({ i }) => {
        await saveSetting(i.guild, "welcomeEnabled", "true");
        return respond(i, "Welcome messages enabled");
      },
    },
    disable: {
      access,
      run: async ({ i }) => {
        await saveSetting(i.guild, "welcomeEnabled", "false");
        return respond(i, "Welcome messages disabled");
      },
    },
  }),
  command(
    "goodbye",
    "Management",
    "Configure optional welcome departure messages",
    {
      setup: { access, options, run: (ctx) => setup(ctx, true) },
    },
  ),
  command(
    "automod",
    "Management",
    "Configure automatic moderation thresholds and exemptions",
    {
      configure: {
        access,
        options: [
          opt("enabled", "bool"),
          opt("words", "string", false, 750),
          opt("block-invites", "bool", false),
          { name: "mentions", type: "int", required: false, min: 2, max: 30 },
          { name: "messages", type: "int", required: false, min: 3, max: 30 },
        ],
        run: async ({ i, actor }) => {
          await saveSetting(
            i.guild,
            "automodEnabled",
            String(i.options.getBoolean("enabled", true)),
          );
          if (optional(i, "words") !== undefined)
            await saveSetting(i.guild, "automodWords", str(i, "words"));
          if (i.options.getBoolean("block-invites") !== null)
            await saveSetting(
              i.guild,
              "blockInvites",
              String(i.options.getBoolean("block-invites")),
            );
          if (i.options.getInteger("mentions"))
            await saveSetting(
              i.guild,
              "mentionLimit",
              String(i.options.getInteger("mentions")),
            );
          if (i.options.getInteger("messages"))
            await saveSetting(
              i.guild,
              "spamLimit",
              String(i.options.getInteger("messages")),
            );
          await audit(i.guild, "Configuration updated", actor.id, "automod");
          return respond(i, "Automatic moderation settings saved");
        },
      },
      status: {
        access,
        run: async ({ i, config }) => {
          const records = await db.auditLog.count({
            where: {
              guildId: i.guildId,
              action: "AutoMod action",
              createdAt: { gte: new Date(Date.now() - 86400000) },
            },
          });
          return respond(i, "Automatic moderation", [
            "Enabled · " + (config.automodEnabled === "true" ? "Yes" : "No"),
            "Actions in the past day · " + records,
          ]);
        },
      },
    },
  ),
];
