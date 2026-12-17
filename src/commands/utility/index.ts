import { PermissionFlagsBits, type GuildMember } from "discord.js";
import { db } from "../../database/index.js";
import {
  buttons,
  link,
  panel,
  select,
  stamp,
  UserError,
} from "../../components/builders/panel.js";
import {
  command,
  opt,
  str,
  integer,
  optional,
  respond,
  type CommandContext,
  type Command,
  type Context,
} from "../../handlers/types.js";
import { can, member } from "../../permissions/index.js";
import { parseDate } from "../../services/scheduling/index.js";

const target = opt("member", "user", false);
function utility(
  name: string,
  description: string,
  run: (ctx: CommandContext) => Promise<unknown>,
  options: ReturnType<typeof opt>[] = [],
) {
  return command(name, "Utility", description, { "": { run, options } });
}
function targetMember(ctx: CommandContext) {
  const id = ctx.i.options.getUser("member")?.id;
  return id ? member(ctx.i.guild, id) : Promise.resolve(ctx.actor);
}
export const afk = new Map<string, { message: string; since: Date }>();
export const utilityCommands = [
  utility("ping", "Show Discord gateway latency", async ({ i }) =>
    respond(i, "Pong", [i.client.ws.ping + " ms"]),
  ),
  utility("uptime", "Show when FSB started", async ({ i }) =>
    respond(i, "FSB uptime", [
      "Started " + stamp(i.client.readyAt ?? new Date(), "R"),
    ]),
  ),
  utility("serverinfo", "Show information about this server", async ({ i }) =>
    respond(i, i.guild.name, [
      "Owner · <@" +
        i.guild.ownerId +
        ">\nMembers · " +
        i.guild.memberCount +
        "\nCreated · " +
        stamp(i.guild.createdAt),
      "Server ID · " + i.guildId,
    ]),
  ),
  utility(
    "userinfo",
    "Show public member information",
    async (ctx) => {
      const user = await targetMember(ctx);
      return respond(ctx.i, user.user.tag, [
        "Member ID · " +
          user.id +
          "\nAccount created · " +
          stamp(user.user.createdAt),
        user.joinedAt ? "Joined · " + stamp(user.joinedAt) : "",
        "Roles · " +
          user.roles.cache
            .filter((r) => r.id !== ctx.i.guildId)
            .map((r) => "<@&" + r.id + ">")
            .slice(0, 30)
            .join(" "),
      ]);
    },
    [target],
  ),
  utility(
    "avatar",
    "Display a member avatar",
    async (ctx) => {
      const user = await targetMember(ctx);
      const image = user.displayAvatarURL({ size: 1024 });
      return ctx.i.editReply(
        panel(user.displayName + " avatar", [], {
          banner: image,
          rows: [buttons(link("Open avatar", image))],
        }),
      );
    },
    [target],
  ),
  utility(
    "banner",
    "Display a member profile banner",
    async ({ i, actor }) => {
      const user = await i.client.users.fetch(
        i.options.getUser("member")?.id ?? actor.id,
        { force: true },
      );
      const image = user.bannerURL({ size: 1024 });
      return image
        ? i.editReply(panel(user.username + " banner", [], { banner: image }))
        : respond(i, "No profile banner");
    },
    [target],
  ),
  utility(
    "roleinfo",
    "Show public server role information",
    async ({ i }) => {
      const role = i.options.getRole("role", true);
      const full = await i.guild.roles.fetch(role.id);
      if (!full) throw new UserError("Role unavailable.");
      return respond(i, "Role information", [
        "Name · " +
          full.name +
          "\nID · " +
          full.id +
          "\nColor · " +
          full.hexColor +
          "\nCreated · " +
          stamp(full.createdAt),
      ]);
    },
    [opt("role", "role")],
  ),
  utility(
    "channelinfo",
    "Show information about a visible server channel",
    async ({ i, actor }) => {
      const channel = await i.guild.channels.fetch(
        i.options.getChannel("channel")?.id ?? i.channelId,
      );
      if (
        !channel ||
        !channel.permissionsFor(actor)?.has(PermissionFlagsBits.ViewChannel)
      )
        throw new UserError("Channel unavailable.");
      return respond(i, "Channel information", [
        "<#" +
          channel.id +
          ">\nID · " +
          channel.id +
          "\nCreated · " +
          stamp(channel.createdAt ?? new Date()),
      ]);
    },
    [opt("channel", "channel", false)],
  ),
  utility("botinfo", "Show information about FSB", async ({ i }) =>
    respond(i, "FSB", [
      "Discord server management",
      "Connected servers · " +
        i.client.guilds.cache.size +
        "\nApplication ID · " +
        i.client.user.id,
    ]),
  ),
  utility("invite", "Get the FSB installation link", async ({ i }) => {
    const permissions = Object.values({
      ViewChannel: PermissionFlagsBits.ViewChannel,
      SendMessages: PermissionFlagsBits.SendMessages,
      ReadMessageHistory: PermissionFlagsBits.ReadMessageHistory,
      AttachFiles: PermissionFlagsBits.AttachFiles,
      ManageChannels: PermissionFlagsBits.ManageChannels,
      ManageRoles: PermissionFlagsBits.ManageRoles,
      ManageMessages: PermissionFlagsBits.ManageMessages,
      ModerateMembers: PermissionFlagsBits.ModerateMembers,
      ManageNicknames: PermissionFlagsBits.ManageNicknames,
      BanMembers: PermissionFlagsBits.BanMembers,
      KickMembers: PermissionFlagsBits.KickMembers,
      MentionEveryone: PermissionFlagsBits.MentionEveryone,
    }).reduce((bits, flag) => bits | flag, 0n);
    const url = new URL("https://discord.com/oauth2/authorize");
    url.search = new URLSearchParams({
      client_id: i.client.user.id,
      scope: "bot applications.commands",
      permissions: String(permissions),
    }).toString();
    return i.editReply(
      panel("Install FSB", [], {
        rows: [buttons(link("Add to Discord", url.href))],
      }),
    );
  }),
  utility(
    "support",
    "Find this server’s support center",
    async ({ i, config }) =>
      respond(i, "Server support", [
        config.supportPanelChannel
          ? "Support center · <#" + config.supportPanelChannel + ">"
          : "Use /ticket create to open a support request.",
      ]),
  ),
  utility(
    "timestamp",
    "Convert an ISO date into a Discord timestamp",
    async ({ i, config }) => {
      const value = parseDate(str(i, "date"), config.timezone);
      return respond(i, "Discord timestamp", [
        stamp(value),
        stamp(value, "R"),
        "\x60" + stamp(value) + "\x60",
      ]);
    },
    [opt("date", "string", true, 35)],
  ),
  utility(
    "reminder",
    "Schedule a personal reminder in the current channel",
    async ({ i, actor }) => {
      const dueAt = new Date(Date.now() + integer(i, "minutes") * 60000);
      await db.scheduledMessage.create({
        data: {
          guildId: i.guildId,
          channelId: i.channelId,
          authorId: actor.id,
          kind: "reminder",
          data: { body: str(i, "message") },
          dueAt,
        },
      });
      return respond(i, "Reminder scheduled", [
        stamp(dueAt, "R"),
        "The reminder will be posted in this channel.",
      ]);
    },
    [opt("minutes", "int", true, 43200), opt("message", "string", true, 500)],
  ),
  utility(
    "faq",
    "Display this server’s frequently asked questions",
    async ({ i, config }) =>
      respond(i, "Frequently asked questions", [
        config.faq || "Use /support to contact the support team.",
      ]),
  ),
  utility(
    "afk",
    "Set or clear a temporary away status",
    async ({ i, actor }) => {
      const key = i.guildId + ":" + actor.id;
      const message = optional(i, "message");
      if (!message) {
        afk.delete(key);
        return respond(i, "Away status cleared");
      }
      if (afk.size >= 10000 && !afk.has(key))
        throw new UserError("There are too many active away statuses.");
      afk.set(key, { message, since: new Date() });
      return respond(i, "Away status set", [message]);
    },
    [opt("message", "string", false, 180)],
  ),
];
export function helpPanel(
  ctx: Context,
  commands: Command[],
  category?: string,
) {
  const visible = commands.flatMap((cmd) => {
    const actions = Object.entries(cmd.actions).filter(([, a]) =>
      can(ctx.actor, ctx.config, a.access ?? "member"),
    );
    return actions.length
      ? [
          {
            category: cmd.category,
            names: actions.map(
              ([sub]) => "/" + cmd.name + (sub ? " " + sub : ""),
            ),
          },
        ]
      : [];
  });
  const cats = [...new Set(visible.map((x) => x.category))].sort();
  const selected = category && cats.includes(category) ? category : cats[0];
  return panel(
    "FSB help",
    [
      selected ?? "",
      visible
        .filter((cmd) => cmd.category === selected)
        .flatMap((cmd) => cmd.names)
        .map((x) => "\x60" + x + "\x60")
        .join(" · "),
    ],
    {
      rows: cats.length
        ? [
            select(
              "utility:help",
              cats.map((label) => ({ label, value: label })),
            ),
          ]
        : [],
    },
  );
}
export function clearAfkOnMessage(member: GuildMember) {
  afk.delete(member.guild.id + ":" + member.id);
}
