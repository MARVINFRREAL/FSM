import {
  AttachmentBuilder,
  ButtonStyle,
  ChannelType,
  PermissionFlagsBits as P,
  type Client,
  type Guild,
  type GuildMember,
} from "discord.js";
import { db, log } from "../../database/index.js";
import type { Ticket } from "../../generated/prisma/client.js";
import {
  panel,
  buttons,
  button,
  escapeHtml,
  stamp,
  UserError,
} from "../../components/builders/panel.js";
import { settings, type Settings } from "../../config/settings.js";
import { can } from "../../permissions/index.js";
import { textChannel } from "../../handlers/types.js";
import { audit } from "../logging/index.js";
import { queueStats } from "../../commands/analytics/index.js";

export const categories = [
  "General Support",
  "Moderation Support",
  "Bug Reports",
  "Account Support",
  "Staff Reports",
  "Partnership Requests",
  "Content Creator Applications",
  "Reseller Applications",
  "Other",
];
const sensitive = (category: string) => category === "Staff Reports";
function mappedId(value: string | undefined, category: string) {
  return value
    ?.split(";")
    .map((x) => x.trim().split("="))
    .find(([key]) => key?.trim() === category)?.[1]
    ?.trim();
}
function staffRoles(config: Settings, category: string) {
  const override = mappedId(config.ticketRoleMap, category);
  return [
    ...new Set(
      [
        config.managementRole,
        ...(override
          ? [override]
          : sensitive(category)
            ? []
            : [config.staffRole, config.moderatorRole, config.supportRole]),
      ].filter((id): id is string => !!id),
    ),
  ];
}
export function canManageTicket(
  actor: GuildMember,
  config: Settings,
  category: string,
) {
  return (
    can(actor, config, "management") ||
    staffRoles(config, category).some((id) => actor.roles.cache.has(id))
  );
}
export function ticketPanel(ticket: Ticket) {
  return panel(
    "Ticket #" + String(ticket.number).padStart(4, "0"),
    [
      "**Opened by** · <@" +
        ticket.openerId +
        ">\n**Category** · " +
        ticket.category +
        "\n**Status** · " +
        ticket.state +
        "\n**Priority** · " +
        ticket.priority +
        "\n**Assigned staff** · " +
        (ticket.assigneeId ? "<@" + ticket.assigneeId + ">" : "Unassigned") +
        "\n**Created** · " +
        stamp(ticket.createdAt),
      "**Issue description**\n" + ticket.description,
    ],
    {
      rows:
        ticket.state === "open"
          ? [
              buttons(
                button("ticket:claim", "Claim"),
                button("ticket:assign", "Assign"),
                button("ticket:close", "Close"),
                button("ticket:more", "More options"),
              ),
            ]
          : [],
    },
  );
}
export async function ticketFor(guildId: string, channelId: string | null) {
  if (!channelId) throw new UserError("Use this action in a ticket channel.");
  const ticket = await db.ticket.findFirst({ where: { guildId, channelId } });
  if (!ticket) throw new UserError("Use this action in a ticket channel.");
  return ticket;
}
export async function refreshTicket(guild: Guild, ticket: Ticket) {
  if (!ticket.panelId || !ticket.channelId) return;
  const channel = await textChannel(guild, ticket.channelId, true);
  await channel.messages.edit(ticket.panelId, ticketPanel(ticket));
}
export async function openTicket(
  guild: Guild,
  actor: GuildMember,
  config: Settings,
  category: string,
  description: string,
) {
  if (
    !categories.includes(category) ||
    !description.trim() ||
    description.length > 1500
  )
    throw new UserError(
      "Choose a category and enter an issue up to 1,500 characters.",
    );
  const parentId =
    mappedId(config.ticketCategoryMap, category) ??
    (sensitive(category)
      ? config.sensitiveTicketCategory
      : config.ticketCategory);
  const parent = parentId ? await guild.channels.fetch(parentId) : null;
  if (parent?.type !== ChannelType.GuildCategory)
    throw new UserError(
      "This category is unavailable. Ask management to configure ticket routing.",
    );
  const ticket = await db.$transaction(async (tx) => {
    const row = await tx.guildConfig.update({
      where: { guildId: guild.id },
      data: { ticketCounter: { increment: 1 } },
      select: { ticketCounter: true },
    });
    const blocked = await tx.auditLog.findFirst({
      where: {
        guildId: guild.id,
        targetId: actor.id,
        action: { in: ["Ticket blacklist added", "Ticket blacklist removed"] },
      },
      orderBy: { createdAt: "desc" },
    });
    if (blocked?.action === "Ticket blacklist added")
      throw new UserError("Ticket creation is restricted for your account.");
    const active = await tx.ticket.findMany({
      where: {
        guildId: guild.id,
        openerId: actor.id,
        state: { in: ["open", "creating", "closing", "reopening"] },
      },
      select: { category: true },
    });
    if (active.some((x) => x.category === category))
      throw new UserError(
        "You already have an active ticket in this category.",
      );
    if (active.length >= Number(config.ticketLimit ?? 3))
      throw new UserError("You have reached the open-ticket limit.");
    return tx.ticket.create({
      data: {
        guildId: guild.id,
        number: row.ticketCounter,
        openerId: actor.id,
        category,
        description,
        activeKey: [guild.id, actor.id, category].join(":"),
      },
    });
  });
  const team = staffRoles(config, category).filter((id) =>
    guild.roles.cache.has(id),
  );
  const slug = (value: string) =>
    value
      .toLowerCase()
      .replace(/\s+support$/, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
  const ticketName = (slug(category) + "-" + slug(actor.user.username)).slice(
    0,
    100,
  );
  let channel;
  try {
    const allow = [
      P.ViewChannel,
      P.SendMessages,
      P.ReadMessageHistory,
      P.AttachFiles,
    ];
    channel = await guild.channels.create({
      name: ticketName || "ticket-" + String(ticket.number).padStart(4, "0"),
      type: ChannelType.GuildText,
      parent: parent.id,
      topic: "FSB ticket " + ticket.id,
      permissionOverwrites: [
        { id: guild.id, deny: [P.ViewChannel] },
        { id: actor.id, allow },
        {
          id: guild.client.user!.id,
          allow: [...allow, P.ManageChannels, P.ManageRoles],
        },
        ...team.map((id) => ({ id, allow })),
      ],
    });
    await db.ticket.update({
      where: { id: ticket.id },
      data: { channelId: channel.id },
    });
    const view = ticketPanel({ ...ticket, state: "open" });
    if (team.length)
      await channel.send({
        content: team.map((id) => "<@&" + id + ">").join(" "),
        allowedMentions: { roles: team, parse: [] },
      });
    const message = await channel.send(view);
    await db.ticket.update({
      where: { id: ticket.id },
      data: { state: "open", panelId: message.id },
    });
  } catch (error) {
    if (channel)
      await channel.delete("FSB ticket setup failed").catch(() => undefined);
    await db.ticket.update({
      where: { id: ticket.id },
      data: { state: "failed", activeKey: null },
    });
    throw error;
  }
  queueStats(guild);
  await audit(
    guild,
    "Ticket opened",
    actor.id,
    channel.id,
    "ticketLogsChannel",
  );
  return channel;
}
export async function transcript(guild: Guild, ticket: Ticket) {
  const channel = await textChannel(guild, ticket.channelId, true);
  const parts: string[] = [];
  let before: string | undefined;
  while (true) {
    const batch = await channel.messages.fetch({ limit: 100, before });
    if (!batch.size) break;
    for (const message of batch.values()) {
      const attachments = [...message.attachments.values()]
        .map((a) => escapeHtml(a.name))
        .join(", ");
      parts.push(
        "<article><small>" +
          message.createdAt.toISOString() +
          " · " +
          escapeHtml(message.author.tag) +
          "</small><p>" +
          escapeHtml(message.content || "(component or attachment message)") +
          "</p>" +
          (attachments
            ? "<small>Attachments: " + attachments + "</small>"
            : "") +
          "</article>",
      );
    }
    if (batch.size < 100 || parts.length >= 5000) break;
    before = batch.last()?.id;
  }
  const html =
    '<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'">' +
    "<title>FSB Ticket " +
    ticket.number +
    "</title><style>body{font:16px system-ui;max-width:850px;margin:2rem auto;padding:0 1rem}p{white-space:pre-wrap;overflow-wrap:anywhere}article{border-top:1px solid #aaa;padding:1rem 0}</style>" +
    "<h1>Ticket " +
    ticket.number +
    "</h1><p>" +
    escapeHtml(ticket.description) +
    "</p>" +
    parts.reverse().join("");
  return new AttachmentBuilder(Buffer.from(html), {
    name: "ticket-" + ticket.number + ".html",
  });
}
export async function closeTicket(
  guild: Guild,
  ticket: Ticket,
  closedBy: string,
) {
  const claim = await db.ticket.updateMany({
    where: { id: ticket.id, state: "open" },
    data: { state: "closing", closedBy, lastActivity: new Date() },
  });
  if (!claim.count) throw new UserError("This ticket is not open.");
  try {
    const channel = await textChannel(guild, ticket.channelId, true);
    for (const id of [
      ticket.openerId,
      ...(
        await db.ticketParticipant.findMany({ where: { ticketId: ticket.id } })
      ).map((x) => x.userId),
    ])
      await channel.permissionOverwrites.edit(id, { SendMessages: false });
    const saved = await db.ticket.update({
      where: { id: ticket.id },
      data: { state: "closed", closedAt: new Date(), activeKey: null },
    });
    queueStats(guild);
    await refreshTicket(guild, saved);
    await channel.send(
      panel(
        "Ticket closed",
        ["The ticket opener can rate their support experience."],
        {
          rows: [
            buttons(
              ...[1, 2, 3, 4, 5].map((score) =>
                button("ticket:rate:" + score, String(score)),
              ),
            ),
          ],
        },
      ),
    );
    // Staff clean-up ping: the channel is only removed after a staff member
    // confirms, so transcripts and context survive a mistaken close.
    const config = await settings(guild.id);
    const crew = config.staffRole ?? "1577309902987329678";
    await channel.send({
      ...panel("Delete this ticket?", ["A staff member can remove this channel."], {
        rows: [
          buttons(
            button("ticket:delete:yes", "Delete this ticket", ButtonStyle.Danger),
            button("ticket:delete:no", "Keep it", ButtonStyle.Secondary),
          ),
        ],
      }),
      content: "<@&" + crew + ">",
      allowedMentions: { roles: [crew] },
    });
  } catch (error) {
    log.warn(
      { ticketId: ticket.id, type: (error as Error).name },
      "Ticket closure interrupted",
    );
    throw error;
  }
  await audit(
    guild,
    "Ticket closed",
    closedBy,
    ticket.channelId ?? undefined,
    "ticketLogsChannel",
  );
}
export async function maintainTickets(client: Client) {
  for (const guild of client.guilds.cache.values()) {
    const config = await settings(guild.id);
    const hours = Number(config.inactivityHours ?? 0);
    const now = new Date();
    const interrupted = await db.ticket.findMany({
      where: {
        guildId: guild.id,
        state: { in: ["creating", "closing", "reopening"] },
        lastActivity: { lt: new Date(+now - 300000) },
      },
      take: 15,
    });
    for (const ticket of interrupted) {
      try {
        const channel = ticket.channelId
          ? await guild.channels.fetch(ticket.channelId)
          : guild.channels.cache.find(
              (candidate) =>
                candidate.type === ChannelType.GuildText &&
                candidate.topic === "FSB ticket " + ticket.id,
            );
        if (ticket.state === "creating") {
          if (channel) await channel.delete("Incomplete FSB ticket");
          await db.ticket.updateMany({
            where: { id: ticket.id, state: "creating" },
            data: { state: "failed", activeKey: null, channelId: null },
          });
          continue;
        }
        if (channel?.type !== ChannelType.GuildText) continue;
        const closed = ticket.state === "closing";
        const participants = await db.ticketParticipant.findMany({
          where: { ticketId: ticket.id },
        });
        for (const id of [
          ticket.openerId,
          ...participants.map((row) => row.userId),
        ])
          await channel.permissionOverwrites.edit(id, {
            SendMessages: !closed,
          });
        const recovered = await db.ticket.update({
          where: { id: ticket.id },
          data: closed
            ? {
                state: "closed",
                activeKey: null,
                closedAt: now,
              }
            : {
                state: "open",
                closedBy: null,
                closedAt: null,
                lastActivity: now,
                remindedAt: null,
              },
        });
        await refreshTicket(guild, recovered);
        queueStats(guild);
      } catch (error) {
        log.warn(
          { id: ticket.id, type: (error as Error).name },
          "Ticket transition recovery failed",
        );
      }
    }
    const stale =
      hours > 0
        ? await db.ticket.findMany({
            where: {
              guildId: guild.id,
              state: "open",
              lastActivity: { lt: new Date(+now - hours * 3600000) },
            },
            take: 20,
          })
        : [];
    for (const ticket of stale) {
      try {
        if (ticket.remindedAt && +now - +ticket.remindedAt >= 3600000)
          await closeTicket(guild, ticket, client.user!.id);
        if (!ticket.remindedAt) {
          const channel = await textChannel(guild, ticket.channelId, true);
          await channel.send(
            panel("Inactivity reminder", [
              "This ticket will close in one hour if nobody replies.",
            ]),
          );
          await db.ticket.updateMany({
            where: { id: ticket.id, lastActivity: ticket.lastActivity },
            data: { remindedAt: now },
          });
        }
      } catch (error) {
        log.warn(
          { id: ticket.id, type: (error as Error).name },
          "Ticket maintenance failed",
        );
      }
    }
    const old = await db.ticket.findMany({
      where: {
        guildId: guild.id,
        state: "closed",
        closedAt: {
          lt: new Date(+now - 86400000 * Number(config.transcriptDays ?? 30)),
        },
        channelId: { not: null },
      },
      take: 10,
    });
    for (const ticket of old) {
      try {
        const channel = await guild.channels.fetch(ticket.channelId!);
        await channel?.delete("FSB ticket retention expired");
        await db.ticket.update({
          where: { id: ticket.id },
          data: {
            channelId: null,
            panelId: null,
            description: "",
            state: "archived",
          },
        });
        await db.ticketNote.deleteMany({ where: { ticketId: ticket.id } });
      } catch (error) {
        log.warn(
          { id: ticket.id, type: (error as Error).name },
          "Ticket retention failed",
        );
      }
    }
  }
}
