import { type Guild } from "discord.js";
import { db, log } from "../../database/index.js";
import { settings } from "../../config/settings.js";
import { panel, stamp } from "../../components/builders/panel.js";
import { textChannel } from "../../handlers/types.js";

export async function audit(
  guild: Guild,
  action: string,
  actorId?: string,
  targetId?: string,
  destination:
    "logsChannel" | "moderationChannel" | "ticketLogsChannel" = "logsChannel",
) {
  await db.auditLog.create({
    data: { guildId: guild.id, action, actorId, targetId },
  });
  const config = await settings(guild.id);
  const channelId = config[destination];
  if (!channelId || action === "Command") return;
  try {
    const channel = await textChannel(guild, channelId, true);
    await channel.send(
      panel(action, [
        [
          actorId &&
            config.logMemberIds !== "false" &&
            "Actor · <@" + actorId + ">",
          targetId &&
            config.logMemberIds !== "false" &&
            "Reference · " + targetId,
          stamp(new Date()),
        ]
          .filter(Boolean)
          .join("\n"),
      ]),
    );
  } catch (error) {
    log.warn(
      { guildId: guild.id, action, type: (error as Error).name },
      "Audit channel unavailable",
    );
  }
}
