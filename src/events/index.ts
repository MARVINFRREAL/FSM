import { Events, type Client, type Guild } from "discord.js";
import { db, log } from "../database/index.js";
import { settings } from "../config/settings.js";
import { requireSelfRole } from "../permissions/index.js";
import { panel } from "../components/builders/panel.js";
import { textChannel } from "../handlers/types.js";
import { handleInteraction } from "../handlers/interactions.js";
import { audit } from "../services/logging/index.js";
import { queueStats } from "../commands/analytics/index.js";
import { welcomePanel } from "../commands/management/welcome.js";
import { canManageTicket } from "../services/tickets/index.js";
import { inspectMessage, inspectJoin } from "../services/moderation/automod.js";
import { afk, clearAfkOnMessage } from "../commands/utility/index.js";

function observe(event: string, callback: () => Promise<unknown>) {
  void callback().catch((error) =>
    log.warn(
      {
        event,
        type: (error as Error).name,
        code: (error as { code?: unknown }).code,
      },
      "Event handler failed",
    ),
  );
}
export function installEvents(client: Client) {
  client.on(Events.InteractionCreate, (i) =>
    observe("interaction", () => handleInteraction(i)),
  );
  client.on(Events.Error, (error) =>
    log.warn({ type: error.name }, "Discord client error"),
  );
  client.on(Events.ShardError, (error) =>
    log.warn({ type: error.name }, "Discord shard error"),
  );
  const recorded = (
    guild: Guild,
    action: string,
    id?: string,
    stats = false,
  ) => {
    if (stats) queueStats(guild);
    observe(action, async () => {
      const config = await settings(guild.id);
      if (action.startsWith("Message") && config.logMessageEvents === "false")
        return;
      return audit(
        guild,
        action,
        undefined,
        config.logMemberIds === "false" ? undefined : id,
      );
    });
  };
  client.on(Events.GuildMemberAdd, (member) => {
    recorded(member.guild, "Member joined", undefined, true);
    observe("welcome", async () => {
      const config = await settings(member.guild.id);
      if (!member.user.bot && config.memberRole && !config.rulesChannel) {
        const role = requireSelfRole(
          await member.guild.roles.fetch(config.memberRole),
          config,
        );
        await member.roles.add(role);
      }
      if (config.welcomeEnabled === "true" && config.welcomeChannel) {
        const channel = await textChannel(member.guild, config.welcomeChannel);
        await channel.send(welcomePanel(member, config));
      }
      await inspectJoin(member);
    });
  });
  client.on(Events.GuildMemberRemove, (member) => {
    recorded(member.guild, "Member left", undefined, true);
    observe("goodbye", async () => {
      const config = await settings(member.guild.id);
      if (config.goodbyeChannel && !member.partial)
        await (
          await textChannel(member.guild, config.goodbyeChannel)
        ).send(welcomePanel(member, config, true));
    });
  });
  client.on(Events.GuildMemberUpdate, (old, current) => {
    if (old.nickname !== current.nickname)
      recorded(current.guild, "Nickname changed", current.id);
    if (
      old.roles.cache.size !== current.roles.cache.size ||
      old.roles.cache.some((role) => !current.roles.cache.has(role.id))
    )
      recorded(current.guild, "Member roles changed", current.id);
    if (!!old.premiumSince !== !!current.premiumSince) {
      recorded(
        current.guild,
        current.premiumSince ? "Boost started" : "Boost ended",
        current.id,
        true,
      );
      observe("booster role", async () => {
        const config = await settings(current.guild.id);
        if (!config.boosterRole) return;
        const role = requireSelfRole(
          await current.guild.roles.fetch(config.boosterRole),
          config,
        );
        if (current.premiumSince) await current.roles.add(role);
        else await current.roles.remove(role);
      });
    }
  });
  client.on(Events.GuildBanAdd, (ban) =>
    recorded(ban.guild, "Member banned", ban.user.id),
  );
  client.on(Events.GuildBanRemove, (ban) =>
    recorded(ban.guild, "Member unbanned", ban.user.id),
  );
  client.on(Events.MessageUpdate, (old, current) => {
    if (
      current.guild &&
      old.content !== current.content &&
      !current.author?.bot
    )
      recorded(current.guild, "Message edited", current.id);
  });
  client.on(Events.MessageDelete, (message) => {
    if (message.guild && !message.author?.bot)
      recorded(message.guild, "Message deleted", message.id);
  });
  client.on(Events.MessageBulkDelete, (messages, channel) => {
    if ("guild" in channel && channel.guild)
      recorded(channel.guild, "Messages bulk deleted", String(messages.size));
  });
  client.on(Events.ChannelCreate, (channel) =>
    recorded(channel.guild, "Channel created", channel.id, true),
  );
  client.on(Events.ChannelDelete, (channel) => {
    if ("guild" in channel)
      recorded(channel.guild, "Channel deleted", channel.id, true);
  });
  client.on(Events.ChannelUpdate, (_old, channel) => {
    if ("guild" in channel)
      recorded(channel.guild, "Channel updated", channel.id);
  });
  client.on(Events.GuildRoleCreate, (role) =>
    recorded(role.guild, "Role created", role.id, true),
  );
  client.on(Events.GuildRoleDelete, (role) =>
    recorded(role.guild, "Role deleted", role.id, true),
  );
  client.on(Events.GuildRoleUpdate, (_old, role) =>
    recorded(role.guild, "Role updated", role.id),
  );
  client.on(Events.GuildUpdate, (_old, guild) =>
    recorded(guild, "Server settings changed"),
  );
  client.on(Events.GuildEmojiCreate, (emoji) =>
    recorded(emoji.guild, "Emoji created", emoji.id),
  );
  client.on(Events.GuildEmojiDelete, (emoji) =>
    recorded(emoji.guild, "Emoji deleted", emoji.id),
  );
  client.on(Events.GuildEmojiUpdate, (_old, emoji) =>
    recorded(emoji.guild, "Emoji updated", emoji.id),
  );
  client.on(Events.InviteCreate, (invite) => {
    if (invite.guild && "channels" in invite.guild)
      recorded(invite.guild, "Invite created", invite.channelId ?? undefined);
  });
  client.on(Events.InviteDelete, (invite) => {
    if (invite.guild && "channels" in invite.guild)
      recorded(invite.guild, "Invite deleted", invite.channelId ?? undefined);
  });
  client.on(Events.MessageCreate, (message) => {
    if (!message.inGuild() || message.author.bot || !message.member) return;
    observe("message moderation", () => inspectMessage(message));
    observe("ticket activity", async () => {
      if (
        !message.channel.name?.startsWith("ticket-") &&
        !(
          "topic" in message.channel &&
          message.channel.topic?.startsWith("FSB ticket ")
        )
      )
        return;
      const ticket = await db.ticket.findFirst({
        where: {
          guildId: message.guildId,
          channelId: message.channelId,
          state: "open",
        },
      });
      if (!ticket) return;
      const config = await settings(message.guildId);
      const responder =
        message.member &&
        message.author.id !== ticket.openerId &&
        canManageTicket(message.member, config, ticket.category);
      await db.ticket.updateMany({
        where: {
          id: ticket.id,
          state: "open",
          lastActivity: { lt: message.createdAt },
        },
        data: { lastActivity: message.createdAt, remindedAt: null },
      });
      if (responder)
        await db.ticket.updateMany({
          where: { id: ticket.id, state: "open", firstResponseAt: null },
          data: { firstResponseAt: message.createdAt },
        });
    });
    clearAfkOnMessage(message.member);
    const away = [...message.mentions.users.values()]
      .flatMap((user) => {
        const status = afk.get(message.guildId + ":" + user.id);
        return status ? [user.username + " · " + status.message] : [];
      })
      .slice(0, 4);
    if (away.length)
      observe("away status", () =>
        message.reply(panel("Currently away", away)),
      );
  });
}
