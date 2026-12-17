import { ButtonStyle } from "discord.js";
import { db } from "../../database/index.js";
import { saveSetting } from "../../config/settings.js";
import {
  button,
  buttons,
  modal,
  panel,
  select,
  stamp,
  UserError,
} from "../../components/builders/panel.js";
import {
  channelId,
  choice,
  command,
  opt,
  respond,
  str,
  textChannel,
  user,
  type CommandContext,
  type Context,
} from "../../handlers/types.js";
import { member, requireAccess } from "../../permissions/index.js";
import { queueStats } from "../analytics/index.js";
import { audit } from "../../services/logging/index.js";
import {
  categories,
  canManageTicket,
  openTicket,
  ticketFor,
  closeTicket,
  transcript,
  refreshTicket,
} from "../../services/tickets/index.js";

const category = choice("category", categories);
const selected = opt("member", "user");
const staff = "staff" as const;
const management = "management" as const;

async function manage(ctx: Context) {
  requireAccess(ctx.actor, ctx.config, "staff");
  const ticket = await ticketFor(ctx.i.guildId, ctx.i.channelId);
  if (!canManageTicket(ctx.actor, ctx.config, ticket.category))
    throw new UserError(
      "This ticket is restricted to its assigned support team.",
    );
  return ticket;
}
function creation(category: string) {
  return modal(
    "ticket:open:" + categories.indexOf(category),
    "Open a support ticket",
    [{ id: "issue", label: "Describe your issue", max: 1500, paragraph: true }],
  );
}
async function assign(ctx: Context, targetId: string | null, claim = false) {
  const ticket = await manage(ctx);
  if (ticket.state !== "open") throw new UserError("This ticket is not open.");
  if (targetId) {
    const target = await member(ctx.i.guild, targetId);
    if (!canManageTicket(target, ctx.config, ticket.category))
      throw new UserError(
        "Choose a staff member authorized to view this category.",
      );
  }
  const changed = await db.ticket.updateMany({
    where: {
      id: ticket.id,
      state: "open",
      ...(claim ? { assigneeId: null } : {}),
    },
    data: { assigneeId: targetId },
  });
  if (!changed.count)
    throw new UserError("This ticket is already claimed or closed.");
  const updated = await ticketFor(ctx.i.guildId, ctx.i.channelId);
  await refreshTicket(ctx.i.guild, updated);
  await audit(
    ctx.i.guild,
    targetId ? "Ticket assigned" : "Ticket unassigned",
    ctx.actor.id,
    ticket.channelId ?? undefined,
    "ticketLogsChannel",
  );
  return respond(
    ctx.i,
    targetId ? "Ticket assigned" : "Ticket unassigned",
    targetId ? ["<@" + targetId + ">"] : [],
  );
}
async function participant(ctx: CommandContext, add: boolean) {
  const ticket = await manage(ctx);
  if (ticket.state !== "open") throw new UserError("This ticket is not open.");
  const target = await member(ctx.i.guild, user(ctx.i).id);
  if (
    target.id === ticket.openerId ||
    canManageTicket(target, ctx.config, ticket.category)
  )
    throw new UserError("The opener and support team have their own access.");
  if (ticket.category === "Staff Reports")
    requireAccess(ctx.actor, ctx.config, "management");
  const channel = await textChannel(ctx.i.guild, ticket.channelId, true);
  const key = { ticketId: ticket.id, userId: target.id };
  if (add) {
    await channel.permissionOverwrites.edit(target, {
      ViewChannel: true,
      SendMessages: true,
      ReadMessageHistory: true,
    });
    await db.ticketParticipant.upsert({
      where: { ticketId_userId: key },
      create: key,
      update: {},
    });
  } else {
    await channel.permissionOverwrites.delete(target);
    await db.ticketParticipant.deleteMany({ where: key });
  }
  return respond(ctx.i, add ? "Participant added" : "Participant removed");
}
async function confirmClose(ctx: Context) {
  const ticket = await ticketFor(ctx.i.guildId, ctx.i.channelId);
  if (ctx.actor.id !== ticket.openerId) await manage(ctx);
  return ctx.i.editReply(
    panel(
      "Close ticket #" + ticket.number,
      ["The support channel will become read-only for participants."],
      {
        rows: [
          buttons(
            button(
              "ticket:confirm:" + ctx.actor.id,
              "Close ticket",
              ButtonStyle.Danger,
            ),
          ),
        ],
      },
    ),
  );
}
export const tickets = command(
  "ticket",
  "Support",
  "Open and manage private support cases",
  {
    setup: {
      access: management,
      options: [
        opt("category", "channel"),
        opt("panel-channel", "channel", false),
        opt("sensitive-category", "channel", false),
      ],
      run: async ({ i }) => {
        await saveSetting(i.guild, "ticketCategory", channelId(i, "category")!);
        if (channelId(i, "panel-channel"))
          await saveSetting(
            i.guild,
            "supportPanelChannel",
            channelId(i, "panel-channel")!,
          );
        if (channelId(i, "sensitive-category"))
          await saveSetting(
            i.guild,
            "sensitiveTicketCategory",
            channelId(i, "sensitive-category")!,
          );
        return respond(i, "Ticket routing saved");
      },
    },
    panel: {
      access: management,
      options: [opt("channel", "channel", false)],
      run: async ({ i, config }) => {
        const channel = await textChannel(
          i.guild,
          channelId(i) ?? config.supportPanelChannel ?? i.channelId,
        );
        const sent = await channel.send(
          panel(
            (config.branding ?? "FSB") + " Support Center",
            [
              "Select the category that best describes your request.",
              "**General Support**\nGet help from our support team.",
              "**Moderation Support**\nDiscuss moderation actions or submit an appeal.",
              "**Bug Reports**\nReport technical issues or unexpected behavior.",
            ],
            {
              rows: [
                select(
                  "ticket:category",
                  categories.map((label, index) => ({
                    label,
                    value: String(index),
                  })),
                ),
              ],
            },
          ),
        );
        return respond(i, "Support panel published", [sent.url]);
      },
    },
    create: {
      modal: true,
      options: [category],
      run: async ({ i }) => i.showModal(creation(str(i, "category"))),
    },
    claim: { access: staff, run: (ctx) => assign(ctx, ctx.actor.id, true) },
    unclaim: { access: staff, run: (ctx) => assign(ctx, null) },
    assign: {
      access: staff,
      options: [selected],
      run: (ctx) => assign(ctx, user(ctx.i).id),
    },
    transfer: {
      access: staff,
      options: [selected],
      run: (ctx) => assign(ctx, user(ctx.i).id),
    },
    add: {
      access: staff,
      options: [selected],
      run: (ctx) => participant(ctx, true),
    },
    remove: {
      access: staff,
      options: [selected],
      run: (ctx) => participant(ctx, false),
    },
    rename: {
      access: staff,
      options: [opt("name", "string", true, 70)],
      run: async (ctx) => {
        const ticket = await manage(ctx);
        const channel = await textChannel(ctx.i.guild, ticket.channelId, true);
        const name = str(ctx.i, "name")
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-+|-+$/g, "");
        if (!name) throw new UserError("Enter a name with letters or numbers.");
        await channel.setName(name);
        return respond(ctx.i, "Ticket renamed", [name]);
      },
    },
    priority: {
      access: staff,
      options: [choice("priority", ["low", "normal", "high", "urgent"])],
      run: async (ctx) => {
        const ticket = await manage(ctx);
        const updated = await db.ticket.update({
          where: { id: ticket.id },
          data: { priority: str(ctx.i, "priority") },
        });
        await refreshTicket(ctx.i.guild, updated);
        return respond(ctx.i, "Ticket priority saved");
      },
    },
    close: { run: confirmClose },
    reopen: {
      access: staff,
      run: async (ctx) => {
        const ticket = await manage(ctx);
        const key = [ticket.guildId, ticket.openerId, ticket.category].join(
          ":",
        );
        const channel = await textChannel(ctx.i.guild, ticket.channelId, true);
        const claim = await db.$transaction(async (tx) => {
          await tx.guildConfig.update({
            where: { guildId: ticket.guildId },
            data: { ticketCounter: { increment: 0 } },
          });
          const active = await tx.ticket.count({
            where: {
              guildId: ticket.guildId,
              openerId: ticket.openerId,
              state: { in: ["open", "creating", "closing", "reopening"] },
            },
          });
          if (active >= Number(ctx.config.ticketLimit ?? 3))
            throw new UserError("The opener is already at their ticket limit.");
          if (await tx.ticket.findUnique({ where: { activeKey: key } }))
            throw new UserError(
              "An active ticket already exists in this category.",
            );
          return tx.ticket.updateMany({
            where: { id: ticket.id, state: "closed" },
            data: {
              state: "reopening",
              activeKey: key,
              lastActivity: new Date(),
            },
          });
        });
        if (!claim.count) throw new UserError("This ticket is not closed.");
        try {
          for (const id of [
            ticket.openerId,
            ...(
              await db.ticketParticipant.findMany({
                where: { ticketId: ticket.id },
              })
            ).map((x) => x.userId),
          ])
            await channel.permissionOverwrites.edit(id, { SendMessages: true });
        } catch (error) {
          await db.ticket.update({
            where: { id: ticket.id },
            data: { state: "closed", activeKey: null },
          });
          throw error;
        }
        const reopened = await db.ticket.update({
          where: { id: ticket.id },
          data: {
            state: "open",
            closedAt: null,
            closedBy: null,
            lastActivity: new Date(),
            remindedAt: null,
          },
        });
        await refreshTicket(ctx.i.guild, reopened);
        queueStats(ctx.i.guild);
        return respond(ctx.i, "Ticket reopened");
      },
    },
    transcript: {
      access: staff,
      run: async (ctx) => {
        const ticket = await manage(ctx);
        return ctx.i.editReply({
          files: [await transcript(ctx.i.guild, ticket)],
        });
      },
    },
    note: {
      access: staff,
      options: [opt("body", "string", false, 1000)],
      run: async (ctx) => {
        const ticket = await manage(ctx);
        const body = ctx.i.options.getString("body");
        if (body) {
          await db.ticketNote.create({
            data: { ticketId: ticket.id, authorId: ctx.actor.id, body },
          });
          return respond(ctx.i, "Private note saved");
        }
        const notes = await db.ticketNote.findMany({
          where: { ticketId: ticket.id },
          orderBy: { createdAt: "desc" },
          take: 5,
        });
        return respond(
          ctx.i,
          "Private ticket notes",
          notes.map(
            (note) =>
              "<@" +
              note.authorId +
              "> · " +
              stamp(note.createdAt) +
              "\n" +
              note.body,
          ),
        );
      },
    },
    blacklist: {
      access: management,
      options: [selected, opt("enabled", "bool")],
      run: async ({ i, actor }) => {
        await audit(
          i.guild,
          i.options.getBoolean("enabled", true)
            ? "Ticket blacklist added"
            : "Ticket blacklist removed",
          actor.id,
          user(i).id,
          "ticketLogsChannel",
        );
        return respond(i, "Ticket blacklist updated");
      },
    },
    statistics: {
      access: staff,
      run: async ({ i }) => {
        const rows = await db.ticket.groupBy({
          by: ["state"],
          where: { guildId: i.guildId },
          _count: true,
        });
        return respond(
          i,
          "Ticket statistics",
          rows.map((row) => row.state + " · " + row._count),
        );
      },
    },
    search: {
      access: staff,
      options: [opt("number", "int", false), opt("member", "user", false)],
      run: async ({ i, actor, config }) => {
        const rows = await db.ticket.findMany({
          where: {
            guildId: i.guildId,
            number: i.options.getInteger("number") ?? undefined,
            openerId: i.options.getUser("member")?.id,
          },
          orderBy: { number: "desc" },
          take: 25,
        });
        return respond(
          i,
          "Ticket history",
          rows
            .filter((row) => canManageTicket(actor, config, row.category))
            .slice(0, 10)
            .map(
              (row) =>
                "#" +
                row.number +
                " · " +
                row.category +
                " · " +
                row.state +
                " · " +
                stamp(row.createdAt),
            ),
        );
      },
    },
  },
);

export async function ticketComponent(
  ctx: Context,
  action: string,
  value?: string,
) {
  const { i, actor, config } = ctx;
  if (action === "category" && i.isStringSelectMenu()) {
    const category = categories[Number(i.values[0])];
    if (!category) throw new UserError("Choose a valid category.");
    return i.showModal(creation(category));
  }
  if (action === "open" && i.isModalSubmit()) {
    const channel = await openTicket(
      i.guild,
      actor,
      config,
      categories[Number(value)],
      i.fields.getTextInputValue("issue").trim(),
    );
    return respond(i, "Ticket opened", ["<#" + channel.id + ">"]);
  }
  if (action === "claim") return assign(ctx, actor.id, true);
  if (action === "assign" && i.isButton()) {
    await manage(ctx);
    return i.showModal(
      modal("ticket:assigned", "Assign a ticket", [
        { id: "staff", label: "Staff member Discord ID", max: 20 },
      ]),
    );
  }
  if (action === "assigned" && i.isModalSubmit()) {
    const target = i.fields.getTextInputValue("staff").trim();
    if (!/^\d{17,20}$/.test(target))
      throw new UserError("Enter a valid Discord member ID.");
    return assign(ctx, target);
  }
  if (action === "close") return confirmClose(ctx);
  if (action === "more") {
    await manage(ctx);
    return respond(i, "Ticket management", [
      "Use /ticket priority, /ticket transfer, /ticket add, /ticket remove, /ticket transcript, or /ticket note.",
    ]);
  }
  const ticket = await ticketFor(i.guildId, i.channelId);
  if (action === "delete") {
    await manage(ctx);
    if (value !== "yes")
      return respond(i, "Ticket kept", ["The channel stays open for records."]);
    await respond(i, "Deleting ticket", ["This channel is being removed."]);
    await db.ticket.update({
      where: { id: ticket.id },
      data: { state: "archived", channelId: null, panelId: null },
    });
    const channel = await textChannel(i.guild, ticket.channelId, true);
    await channel.delete("Ticket deleted by staff");
    return;
  }
  if (action === "confirm") {
    if (actor.id !== value)
      throw new UserError("Only the requester can confirm closure.");
    if (actor.id !== ticket.openerId) await manage(ctx);
    await closeTicket(i.guild, ticket, actor.id);
    return respond(i, "Ticket closed");
  }
  if (action === "rate") {
    if (ticket.openerId !== actor.id || ticket.state !== "closed")
      throw new UserError("Only the opener can rate a closed ticket.");
    const score = Number(value);
    if (!Number.isInteger(score) || score < 1 || score > 5)
      throw new UserError("Choose a rating from 1 to 5.");
    const key = { ticketId: ticket.id, userId: actor.id };
    await db.ticketRating.upsert({
      where: { ticketId_userId: key },
      create: { ...key, score },
      update: { score },
    });
    return respond(i, "Rating saved", ["Support rating · " + score + "/5"]);
  }
}
