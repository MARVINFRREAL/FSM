import {
  PermissionFlagsBits as P,
  ChannelType,
  ButtonStyle,
  type Client,
} from "discord.js";
import { db, log } from "../../database/index.js";
import {
  command,
  opt,
  str,
  user,
  integer,
  reasonOption,
  respond,
  textChannel,
  type Context,
  type CommandContext,
} from "../../handlers/types.js";
import {
  button,
  buttons,
  panel,
  stamp,
  UserError,
} from "../../components/builders/panel.js";
import {
  member,
  requireAccess,
  requireTarget,
  requireSelfRole,
} from "../../permissions/index.js";
import { audit } from "../../services/logging/index.js";

const flags: Record<string, bigint> = {
  ban: P.BanMembers,
  unban: P.BanMembers,
  kick: P.KickMembers,
  timeout: P.ModerateMembers,
  untimeout: P.ModerateMembers,
  purge: P.ManageMessages,
  slowmode: P.ManageChannels,
  lock: P.ManageChannels,
  unlock: P.ManageChannels,
  nickname: P.ManageNicknames,
  "role-add": P.ManageRoles,
  "role-remove": P.ManageRoles,
};
const descriptions: Record<string, string> = {
  ban: "Ban a member",
  unban: "Remove a server ban",
  kick: "Remove a member from the server",
  timeout: "Temporarily restrict a member",
  untimeout: "Remove a member timeout",
  warn: "Record a member warning",
  warnings: "View warnings for a member",
  clearwarnings: "Clear active warnings for a member",
  purge: "Bulk delete recent messages",
  slowmode: "Set the current channel slowmode",
  lock: "Disable sending for the default role",
  unlock: "Restore the previous default-role sending permission",
  nickname: "Change or clear a nickname",
};
const actions = Object.keys(descriptions);
const staff = "staff" as const;
const targetOpt = opt("member", "user");
const caseOpt = opt("id", "int");
const evidence = opt("evidence", "attachment", false);
const confirmActions = [
  "ban",
  "unban",
  "kick",
  "purge",
  "lock",
  "clearwarnings",
];
export function requireDiscordPermission(ctx: Context, action: string) {
  if (flags[action] && !ctx.actor.permissions.has(flags[action]))
    throw new UserError(
      "You need the corresponding Discord moderation permission.",
    );
}
async function queue(ctx: CommandContext, action: string) {
  const { i, actor } = ctx;
  requireDiscordPermission(ctx, action);
  const targetId =
    i.options.getUser("member")?.id ??
    (i.options.getString("user-id") || i.channelId);
  if (action === "unban" && !/^\d{17,20}$/.test(targetId))
    throw new UserError("Enter a valid Discord user ID.");
  const reason = str(i, "reason").trim();
  if (!reason) throw new UserError("Provide a reason.");
  const amount =
    i.options.getInteger("minutes") ??
    i.options.getInteger("count") ??
    i.options.getInteger("seconds");
  const row = await db.moderationCase.create({
    data: {
      guildId: i.guildId,
      actorId: actor.id,
      targetId,
      action,
      reason,
      evidence: i.options.getAttachment("evidence")?.url,
      expiresAt:
        action === "ban" && amount
          ? new Date(Date.now() + amount * 60000)
          : null,
      state: "pending",
    },
  });
  if (confirmActions.includes(action))
    return i.editReply(
      panel(
        "Confirm " + action,
        ["Target · " + targetId, "Reason · " + reason],
        {
          rows: [
            buttons(
              button(
                "mod:apply:" + row.id + ":" + (amount ?? 0),
                "Confirm",
                ButtonStyle.Danger,
              ),
            ),
          ],
        },
      ),
    );
  return apply(
    ctx,
    row.id,
    amount ?? 0,
    i.options.getString("nickname") ?? undefined,
  );
}
async function finish(
  ctx: Context,
  id: number,
  action: string,
  targetId: string,
) {
  await db.moderationCase.update({
    where: { id },
    data: { state: "complete" },
  });
  await audit(
    ctx.i.guild,
    "Moderation " + action,
    ctx.actor.id,
    targetId,
    "moderationChannel",
  );
  return respond(ctx.i, "Moderation action saved", [
    "Case #" + id + " · " + action,
  ]);
}
async function apply(
  ctx: Context,
  id: number,
  amount: number,
  nickname?: string,
) {
  const { i, actor, config } = ctx;
  requireAccess(actor, config, staff);
  const row = await db.moderationCase.findFirst({
    where: { id, guildId: i.guildId, actorId: actor.id, state: "pending" },
  });
  if (!row || Date.now() - row.createdAt.getTime() > 900000)
    throw new UserError(
      "This moderation request has expired or was already applied.",
    );
  const { action, targetId, reason } = row;
  requireDiscordPermission(ctx, action);
  const channelActions = ["purge", "slowmode", "lock", "unlock"];
  const target =
    !channelActions.includes(action) && action !== "unban"
      ? await member(i.guild, targetId)
      : null;
  if (target) requireTarget(actor, target, config);
  const claim = await db.moderationCase.updateMany({
    where: { id, state: "pending" },
    data: { state: "applying" },
  });
  if (!claim.count)
    throw new UserError("This action is already being applied.");
  try {
    if (action === "unban") {
      await i.guild.bans.remove(targetId, reason);
      await db.moderationCase.updateMany({
        where: {
          guildId: i.guildId,
          targetId,
          action: "ban",
          state: "complete",
          expiresAt: { not: null },
        },
        data: { expiresAt: null },
      });
    }
    if (target) {
      if (["ban", "kick", "timeout", "warn"].includes(action))
        await target
          .send(
            panel("Moderation notice", [
              i.guild.name + " · " + action + " · Case #" + id,
              "Reason · " + reason,
              "Contact server support if you would like to appeal.",
            ]),
          )
          .catch(() => undefined);
      if (action === "ban")
        await target.ban({
          reason: "FSB case #" + id + " · " + reason.slice(0, 470),
        });
      if (action === "kick") await target.kick(reason);
      if (action === "timeout") await target.timeout(amount * 60000, reason);
      if (action === "untimeout") await target.timeout(null, reason);
      if (action === "nickname")
        await target.setNickname(nickname ?? null, reason);
      if (action === "warn")
        await db.warning.create({
          data: { guildId: i.guildId, userId: targetId, caseId: id, reason },
        });
      if (action === "clearwarnings")
        await db.warning.deleteMany({
          where: { guildId: i.guildId, userId: targetId },
        });
    }
    if (channelActions.includes(action)) {
      const channel = await textChannel(i.guild, targetId);
      if (!channel.permissionsFor(actor)?.has(flags[action]))
        throw new UserError("You need permission in this channel.");
      if (action === "purge") await channel.bulkDelete(amount, true);
      if (action === "slowmode") {
        if (channel.type !== ChannelType.GuildText)
          throw new UserError("Slowmode requires a server text channel.");
        await channel.setRateLimitPerUser(amount, reason);
      }
      if (action === "lock") {
        const overwrite = channel.permissionOverwrites.cache.get(i.guildId);
        const original = overwrite?.deny.has(P.SendMessages)
          ? "deny"
          : overwrite?.allow.has(P.SendMessages)
            ? "allow"
            : "inherit";
        const last = await db.moderationCase.findFirst({
          where: {
            guildId: i.guildId,
            targetId,
            id: { not: id },
            action: { in: ["lock", "unlock"] },
            state: "complete",
          },
          orderBy: { id: "desc" },
        });
        if (last?.action === "lock")
          throw new UserError("This channel is already locked through FSB.");
        await db.moderationCase.update({
          where: { id },
          data: { evidence: original },
        });
        await channel.permissionOverwrites.edit(
          i.guild.roles.everyone,
          { SendMessages: false },
          { reason },
        );
      }
      if (action === "unlock") {
        const last = await db.moderationCase.findFirst({
          where: {
            guildId: i.guildId,
            targetId,
            action: { in: ["lock", "unlock"] },
            state: "complete",
          },
          orderBy: { id: "desc" },
        });
        if (last?.action !== "lock")
          throw new UserError("There is no saved FSB lock for this channel.");
        await channel.permissionOverwrites.edit(
          i.guild.roles.everyone,
          {
            SendMessages:
              last.evidence === "allow"
                ? true
                : last.evidence === "deny"
                  ? false
                  : null,
          },
          { reason },
        );
      }
    }
  } catch (error) {
    await db.moderationCase.updateMany({
      where: { id, state: "applying" },
      data: { state: "failed" },
    });
    throw error;
  }
  return finish(ctx, id, action, targetId);
}
export async function moderationComponent(
  ctx: Context,
  action: string,
  id: string,
  amount?: string,
) {
  if (action === "apply" && ctx.i.isButton())
    return apply(ctx, Number(id), Number(amount) || 0);
}
const options: Record<string, ReturnType<typeof opt>[]> = {
  unban: [opt("user-id", "string", true, 20)],
  purge: [{ name: "count", type: "int", required: true, min: 2, max: 100 }],
  slowmode: [
    { name: "seconds", type: "int", required: true, min: 0, max: 21600 },
  ],
  lock: [],
  unlock: [],
  ban: [
    targetOpt,
    { name: "minutes", type: "int", required: false, min: 1, max: 525600 },
  ],
  timeout: [
    targetOpt,
    { name: "minutes", type: "int", required: true, min: 1, max: 40320 },
  ],
  nickname: [targetOpt, opt("nickname", "string", false, 32)],
};
export const moderationCommands = [
  ...actions.map((action) =>
    command(action, "Moderation", descriptions[action], {
      "": {
        access: staff,
        nativePermission: flags[action],
        options: [
          ...(options[action] ?? [targetOpt]),
          ...(action === "warnings" ? [] : [reasonOption]),
          ...(["ban", "kick", "timeout", "warn"].includes(action)
            ? [evidence]
            : []),
        ],
        run:
          action === "warnings"
            ? async ({ i }) => {
                const rows = await db.warning.findMany({
                  where: { guildId: i.guildId, userId: user(i).id },
                  orderBy: { createdAt: "desc" },
                  take: 10,
                });
                return respond(
                  i,
                  "Active warnings",
                  rows.map((row) => "Case #" + row.caseId + " · " + row.reason),
                );
              }
            : (ctx) => queue(ctx, action),
      },
    }),
  ),
  command(
    "role",
    "Moderation",
    "Assign or remove an ordinary member role",
    Object.fromEntries(
      ["add", "remove"].map((action) => [
        action,
        {
          access: staff,
          nativePermission: P.ManageRoles,
          options: [targetOpt, opt("role", "role"), reasonOption],
          run: async (ctx: CommandContext) => {
            const { i, actor, config } = ctx;
            requireDiscordPermission(ctx, "role-" + action);
            const target = await member(i.guild, user(i).id);
            requireTarget(actor, target, config);
            const role = requireSelfRole(
              await i.guild.roles.fetch(i.options.getRole("role", true).id),
              config,
            );
            if (
              actor.id !== i.guild.ownerId &&
              actor.roles.highest.comparePositionTo(role) <= 0
            )
              throw new UserError("Choose a role below your highest role.");
            const reason = str(i, "reason").trim();
            if (!reason) throw new UserError("Provide a reason.");
            if (action === "add") await target.roles.add(role, reason);
            else await target.roles.remove(role, reason);
            const row = await db.moderationCase.create({
              data: {
                guildId: i.guildId,
                actorId: actor.id,
                targetId: target.id,
                action: "role-" + action,
                reason,
              },
            });
            await audit(
              i.guild,
              "Moderation role " + action,
              actor.id,
              target.id,
              "moderationChannel",
            );
            return respond(i, "Member roles updated", ["Case #" + row.id]);
          },
        },
      ]),
    ),
  ),
  command("case", "Moderation", "View and edit guild moderation records", {
    view: {
      access: staff,
      options: [caseOpt],
      run: async ({ i }) => {
        const row = await db.moderationCase.findFirst({
          where: { id: integer(i, "id"), guildId: i.guildId },
        });
        if (!row) throw new UserError("Case not found.");
        return respond(i, "Moderation case #" + row.id, [
          row.action + " · " + row.state + " · " + stamp(row.createdAt),
          "Target · <@" +
            row.targetId +
            ">\nModerator · <@" +
            row.actorId +
            ">",
          row.reason,
          row.evidence ?? "",
        ]);
      },
    },
    edit: {
      access: "management",
      options: [caseOpt, reasonOption],
      run: async ({ i, actor }) => {
        const id = integer(i, "id");
        const changed = await db.moderationCase.updateMany({
          where: { id, guildId: i.guildId, state: "complete" },
          data: { reason: str(i, "reason") },
        });
        if (!changed.count) throw new UserError("Completed case not found.");
        await audit(
          i.guild,
          "Moderation case edited",
          actor.id,
          String(id),
          "moderationChannel",
        );
        return respond(i, "Case updated", ["#" + id]);
      },
    },
    history: {
      access: staff,
      options: [targetOpt],
      run: async ({ i }) => {
        const rows = await db.moderationCase.findMany({
          where: {
            guildId: i.guildId,
            targetId: user(i).id,
            state: "complete",
          },
          orderBy: { id: "desc" },
          take: 10,
        });
        return respond(
          i,
          "Moderation history",
          rows.map(
            (row) =>
              "#" +
              row.id +
              " · " +
              row.action +
              " · " +
              stamp(row.createdAt) +
              "\n" +
              row.reason,
          ),
        );
      },
    },
  }),
  command(
    "report",
    "Moderation",
    "Send a private report to server moderators",
    {
      "": {
        options: [targetOpt, reasonOption, evidence],
        run: async ({ i, actor, config }) => {
          const channel = await textChannel(
            i.guild,
            config.moderationChannel,
            true,
          );
          const row = await db.moderationCase.create({
            data: {
              guildId: i.guildId,
              actorId: actor.id,
              targetId: user(i).id,
              action: "report",
              reason: str(i, "reason"),
              evidence: i.options.getAttachment("evidence")?.url,
            },
          });
          await channel.send(
            panel("Member report #" + row.id, [
              "**Reported by** · <@" +
                actor.id +
                ">\n**Subject** · <@" +
                row.targetId +
                ">",
              row.reason,
              row.evidence ?? "",
            ]),
          );
          return respond(i, "Report submitted", ["Reference #" + row.id]);
        },
      },
    },
  ),
];
export async function expireBans(client: Client) {
  const due = await db.moderationCase.findMany({
    where: { action: "ban", state: "complete", expiresAt: { lte: new Date() } },
    take: 20,
  });
  for (const row of due) {
    try {
      const guild = await client.guilds.fetch(row.guildId);
      const newer = await db.moderationCase.count({
        where: {
          guildId: row.guildId,
          targetId: row.targetId,
          action: "ban",
          state: "complete",
          id: { gt: row.id },
        },
      });
      const ban = newer
        ? null
        : await guild.bans.fetch(row.targetId).catch((error: unknown) => {
            if ((error as { code?: number }).code === 10026) return null;
            throw error;
          });
      const owned = ban?.reason?.startsWith("FSB case #" + row.id + " · ");
      if (owned)
        await guild.bans.remove(row.targetId, "Temporary FSB ban expired");
      await db.moderationCase.update({
        where: { id: row.id },
        data: { state: "expired" },
      });
      if (owned)
        await audit(
          guild,
          "Temporary ban expired",
          client.user!.id,
          row.targetId,
          "moderationChannel",
        );
    } catch (error) {
      log.warn(
        { caseId: row.id, type: (error as Error).name },
        "Temporary ban expiration failed",
      );
    }
  }
}
