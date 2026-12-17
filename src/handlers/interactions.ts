import {
  MessageFlags,
  type Interaction as DiscordInteraction,
} from "discord.js";
import { db, log } from "../database/index.js";
import { settings } from "../config/settings.js";
import { member, requireAccess } from "../permissions/index.js";
import { UserError } from "../components/builders/panel.js";
import { respond, type Context, type Interaction } from "./types.js";
import { commands, registry } from "./registry.js";
import { helpPanel } from "../commands/utility/index.js";
import { configComponent } from "../commands/management/config.js";
import { publishingComponent } from "../commands/management/publishing.js";
import { ticketComponent } from "../commands/tickets/index.js";
import { moderationComponent } from "../commands/moderation/index.js";
import { voteComponent } from "../commands/community/engagement.js";
import { programComponent } from "../commands/community/programs.js";
import { rolesComponent } from "../commands/community/roles.js";

const cooldowns = new Map<string, number>();
function cooldown(i: Interaction, bucket: string) {
  const key = i.guildId + ":" + i.user.id + ":" + bucket;
  const now = Date.now();
  if ((cooldowns.get(key) ?? 0) > now)
    throw new UserError("Wait a moment before using this action again.");
  cooldowns.set(key, now + 1500);
  if (cooldowns.size > 20000)
    for (const [key, until] of cooldowns)
      if (until <= now) cooldowns.delete(key);
}
export async function handleInteraction(raw: DiscordInteraction) {
  if (
    !raw.inCachedGuild() ||
    !(
      raw.isChatInputCommand() ||
      raw.isButton() ||
      raw.isStringSelectMenu() ||
      raw.isModalSubmit()
    )
  )
    return;
  const i = raw;
  try {
    if (i.isChatInputCommand()) {
      const definition = registry.get(i.commandName);
      const action = definition?.actions[i.options.getSubcommand(false) ?? ""];
      if (!action)
        throw new UserError(
          "This command is unavailable. Register the current command definitions.",
        );
      if (!action.modal) await i.deferReply({ flags: MessageFlags.Ephemeral });
      cooldown(i, i.commandName);
      const [actor, config] = await Promise.all([
        member(i.guild, i.user.id),
        settings(i.guildId),
      ]);
      requireAccess(actor, config, action.access ?? "member");
      await action.run({ i, actor, config });
      await db.auditLog.create({
        data: {
          guildId: i.guildId,
          action: "Command",
          targetId: i.commandName,
        },
      });
      return;
    }
    if (i.isMessageComponent() && i.message.author.id !== i.client.user.id)
      throw new UserError("This control is unavailable.");
    const [scope, action, id, value] = i.customId.split(":");
    cooldown(i, scope + ":" + action);
    const opensModal =
      (scope === "ticket" && ["category", "assign"].includes(action)) ||
      (scope === "config" && ["edit", "reset"].includes(action)) ||
      (scope === "program" && action === "open" && id !== "booster") ||
      (scope === "pub" && ["send", "cancel", "delete"].includes(action)) ||
      (scope === "utility" && action === "help");
    if (!opensModal) await i.deferReply({ flags: MessageFlags.Ephemeral });
    const [actor, config] = await Promise.all([
      member(i.guild, i.user.id),
      settings(i.guildId),
    ]);
    const ctx: Context = { i, actor, config };
    requireAccess(actor, config, "member");
    if (scope === "config") return await configComponent(ctx, action, id);
    if (scope === "pub")
      return await publishingComponent(ctx, action, id, value);
    if (scope === "ticket") return await ticketComponent(ctx, action, id);
    if (scope === "mod")
      return await moderationComponent(ctx, action, id, value);
    if (scope === "vote") return await voteComponent(ctx, action, id, value);
    if (scope === "program")
      return await programComponent(ctx, action, id, value);
    if (scope === "roles") return await rolesComponent(ctx, action, id, value);
    if (scope === "utility" && action === "help" && i.isStringSelectMenu())
      return await i.update(helpPanel(ctx, commands, i.values[0]));
    throw new UserError("This control is unavailable.");
  } catch (error) {
    const userError = error instanceof UserError;
    if (!userError)
      log.error(
        {
          guildId: i.guildId,
          interactionId: i.id,
          type: (error as Error).name,
          code: (error as { code?: unknown }).code,
        },
        "Interaction failed",
      );
    if (userError && /permission|authorized/i.test(error.message)) {
      await db.auditLog
        .create({
          data: {
            guildId: i.guildId,
            actorId: i.user.id,
            action: "Permission denied",
          },
        })
        .catch(() => undefined);
    }
    const message = userError
      ? error.message
      : "FSB could not complete the request. Check the bot’s permissions and try again.";
    await respond(i, "Action unavailable", [message]).catch(() => undefined);
  }
}
