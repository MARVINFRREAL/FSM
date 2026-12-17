import { randomInt } from "node:crypto";
import { type Client } from "discord.js";
import { db, log } from "../../database/index.js";
import {
  button,
  buttons,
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
  respond,
  channelId,
  textChannel,
  type Context,
  type CommandContext,
} from "../../handlers/types.js";
import { publish } from "../../services/scheduling/index.js";
import type {
  Giveaway,
  Poll,
  PollVote,
  Suggestion,
  SuggestionVote,
} from "../../generated/prisma/client.js";

const management = "management" as const;
const id = opt("id", "string", true, 50);
const destination = opt("channel", "channel", false);
const duration = {
  name: "minutes",
  type: "int" as const,
  required: true,
  min: 1,
  max: 43200,
};
const suggestionPanel = (row: Suggestion & { votes: SuggestionVote[] }) =>
  panel(
    "Suggestion " + row.id,
    [
      "<@" + row.authorId + "> · " + row.status,
      row.body,
      "Upvotes · " +
        row.votes.filter((v) => v.value === 1).length +
        "\nDownvotes · " +
        row.votes.filter((v) => v.value === -1).length,
      row.response ?? "",
    ],
    {
      rows: [
        buttons(
          button("vote:suggestion:" + row.id + ":1", "Upvote"),
          button("vote:suggestion:" + row.id + ":-1", "Downvote"),
        ),
      ],
    },
  );
export const pollPanel = (row: Poll & { votes: PollVote[] }) =>
  panel(
    row.title,
    [
      (row.closed ? "Closed" : "Closes " + stamp(row.endsAt, "R")) +
        " · " +
        row.votes.length +
        " voters · " +
        (row.anonymous ? "Anonymous" : "Public"),
      (row.options as string[])
        .map(
          (option, index) =>
            option +
            " · " +
            row.votes.filter((v) => (v.choices as number[]).includes(index))
              .length,
        )
        .join("\n"),
      ...(row.anonymous
        ? []
        : (row.options as string[]).map(
            (option, index) =>
              option +
              " · " +
              row.votes
                .filter((v) => (v.choices as number[]).includes(index))
                .slice(0, 12)
                .map((v) => "<@" + v.userId + ">")
                .join(" "),
          )),
    ],
    {
      rows: row.closed
        ? []
        : [
            select(
              "vote:poll:" + row.id,
              (row.options as string[]).map((label, index) => ({
                label,
                value: String(index),
              })),
              row.multiple ? (row.options as string[]).length : 1,
              0,
            ),
          ],
    },
  );
const giveawayPanel = (row: Giveaway, count: number) =>
  panel(
    "Community giveaway",
    [
      row.prize,
      row.state === "open" ? "Ends " + stamp(row.endsAt, "R") : row.state,
      "**Entries** · " +
        count +
        "\n**Winners** · " +
        row.winnerCount +
        (row.requirementRoleId
          ? "\n**Required role** · <@&" + row.requirementRoleId + ">"
          : ""),
      row.state === "ended"
        ? (row.winners as string[]).length
          ? (row.winners as string[]).map((x) => "<@" + x + ">").join(", ")
          : "No eligible entries."
        : "",
    ],
    {
      rows:
        row.state === "open"
          ? [
              buttons(
                button("vote:giveaway:" + row.id, "Enter"),
                button("vote:withdraw:" + row.id, "Withdraw"),
              ),
            ]
          : [],
    },
  );
async function suggestion(ctx: Context, id: string) {
  const row = await db.suggestion.findFirst({
    where: { id, guildId: ctx.i.guildId },
    include: { votes: true },
  });
  if (!row) throw new UserError("Suggestion not found.");
  return row;
}
async function poll(ctx: Context, id: string) {
  const row = await db.poll.findFirst({
    where: { id, guildId: ctx.i.guildId },
    include: { votes: true },
  });
  if (!row) throw new UserError("Poll not found.");
  return row;
}
async function giveaway(ctx: Context, id: string) {
  const row = await db.giveaway.findFirst({
    where: { id, guildId: ctx.i.guildId },
    include: { entries: true },
  });
  if (!row) throw new UserError("Giveaway not found.");
  return row;
}
async function update(
  ctx: Context,
  row: { channelId: string; messageId: string | null },
  payload: ReturnType<typeof panel>,
) {
  if (!row.messageId) return;
  const channel = await textChannel(ctx.i.guild, row.channelId);
  await channel.messages.edit(row.messageId, payload);
}
export function draw(entries: string[], count: number) {
  const pool = [...new Set(entries)];
  const winners: string[] = [];
  while (pool.length && winners.length < count)
    winners.push(pool.splice(randomInt(pool.length), 1)[0]);
  return winners;
}
async function finishGiveaway(
  guild: Context["i"]["guild"],
  row: Giveaway,
  reroll = false,
  cancel = false,
) {
  const entries = await db.giveawayEntry.findMany({
    where: { giveawayId: row.id },
  });
  const candidates: string[] = [];
  if (!cancel)
    for (const entry of entries) {
      if (reroll && (row.winners as string[]).includes(entry.userId)) continue;
      const current = await guild.members
        .fetch({ user: entry.userId, force: true })
        .catch((error: unknown) => {
          if ((error as { code?: number }).code === 10007) return null;
          throw error;
        });
      if (
        current &&
        (!row.requirementRoleId ||
          current.roles.cache.has(row.requirementRoleId))
      )
        candidates.push(entry.userId);
    }
  if (reroll && !candidates.length)
    throw new UserError("There are no remaining eligible participants.");
  const winners = cancel ? [] : draw(candidates, row.winnerCount);
  const state = cancel ? "cancelled" : "ended";
  const claimed = await db.giveaway.updateMany({
    where: {
      id: row.id,
      state: reroll ? "ended" : "open",
      revision: row.revision,
    },
    data: { state, winners, revision: { increment: 1 } },
  });
  if (!claimed.count)
    throw new UserError("This giveaway changed before it could be finalized.");
  const channel = await textChannel(guild, row.channelId);
  const payload = giveawayPanel({ ...row, state, winners }, entries.length);
  if (row.messageId) await channel.messages.edit(row.messageId, payload);
  if (!cancel)
    await publish(
      channel,
      panel(reroll ? "Giveaway reroll" : "Giveaway result", [
        row.prize,
        winners.length
          ? winners.map((x) => "<@" + x + ">").join(", ")
          : "No eligible entries.",
      ]),
      row.id + ":" + winners.join(","),
    );
  return winners;
}
async function closePoll(guild: Context["i"]["guild"], id: string) {
  const updated = await db.poll.updateMany({
    where: { id, guildId: guild.id, closed: false },
    data: { closed: true },
  });
  if (!updated.count) return;
  const row = await db.poll.findUniqueOrThrow({
    where: { id },
    include: { votes: true },
  });
  const channel = await textChannel(guild, row.channelId);
  if (row.messageId) await channel.messages.edit(row.messageId, pollPanel(row));
  await publish(channel, pollPanel(row), row.id + ":results");
}
export const engagementCommands = [
  command("suggest", "Community", "Submit a suggestion for this server", {
    "": {
      options: [opt("body", "string", true, 1400)],
      run: async ({ i, actor, config }) => {
        const channel = await textChannel(
          i.guild,
          config.suggestionChannel ?? i.channelId,
        );
        const row = await db.suggestion.create({
          data: {
            guildId: i.guildId,
            authorId: actor.id,
            channelId: channel.id,
            body: str(i, "body"),
          },
        });
        const message = await publish(
          channel,
          suggestionPanel({ ...row, votes: [] }),
          row.id,
        );
        await db.suggestion.update({
          where: { id: row.id },
          data: { messageId: message.id },
        });
        return respond(i, "Suggestion submitted", [message.url]);
      },
    },
  }),
  command(
    "suggestion",
    "Community",
    "Review community suggestions",
    Object.fromEntries(
      Object.entries({
        approve: "approved",
        deny: "denied",
        consider: "under consideration",
        implement: "implemented",
      }).map(([action, status]) => [
        action,
        {
          access: management,
          options: [id, opt("response", "string", true, 900)],
          run: async (ctx: CommandContext) => {
            const row = await suggestion(ctx, str(ctx.i, "id"));
            const saved = await db.suggestion.update({
              where: { id: row.id },
              data: { status, response: str(ctx.i, "response") },
              include: { votes: true },
            });
            await update(ctx, saved, suggestionPanel(saved));
            return respond(ctx.i, "Suggestion " + status);
          },
        },
      ]),
    ),
  ),
  command("poll", "Community", "Publish and manage server polls", {
    create: {
      access: management,
      options: [
        opt("question", "string", true, 120),
        opt("choices", "string", true, 600),
        duration,
        destination,
        opt("multiple", "bool", false),
        opt("anonymous", "bool", false),
      ],
      run: async ({ i }) => {
        const options = [
          ...new Set(
            str(i, "choices")
              .split("|")
              .map((x) => x.trim())
              .filter(Boolean),
          ),
        ];
        if (
          options.length < 2 ||
          options.length > 10 ||
          options.some((x) => x.length > 45)
        )
          throw new UserError(
            "Enter 2 to 10 unique options separated by |, up to 45 characters each.",
          );
        const channel = await textChannel(i.guild, channelId(i) ?? i.channelId);
        const row = await db.poll.create({
          data: {
            guildId: i.guildId,
            channelId: channel.id,
            title: str(i, "question"),
            options,
            multiple: i.options.getBoolean("multiple") ?? false,
            anonymous: i.options.getBoolean("anonymous") ?? true,
            endsAt: new Date(Date.now() + integer(i, "minutes") * 60000),
          },
        });
        const sent = await publish(
          channel,
          pollPanel({ ...row, votes: [] }),
          row.id,
        );
        await db.poll.update({
          where: { id: row.id },
          data: { messageId: sent.id },
        });
        return respond(i, "Poll published", [row.id, sent.url]);
      },
    },
    close: {
      access: management,
      options: [id],
      run: async (ctx) => {
        const row = await poll(ctx, str(ctx.i, "id"));
        await closePoll(ctx.i.guild, row.id);
        return respond(ctx.i, "Poll closed");
      },
    },
    results: {
      options: [id],
      run: async (ctx) => {
        const row = await poll(ctx, str(ctx.i, "id"));
        const destination = await textChannel(ctx.i.guild, row.channelId);
        await destination.fetch();
        if (!destination.permissionsFor(ctx.actor)?.has("ViewChannel"))
          throw new UserError("You cannot view this poll.");
        return ctx.i.editReply(pollPanel(row));
      },
    },
  }),
  command("giveaway", "Community", "Run free community giveaways", {
    create: {
      access: management,
      options: [
        opt("prize", "string", true, 1200),
        duration,
        { name: "winners", type: "int", required: true, max: 20 },
        destination,
        opt("role", "role", false),
      ],
      run: async ({ i }) => {
        const channel = await textChannel(i.guild, channelId(i) ?? i.channelId);
        const row = await db.giveaway.create({
          data: {
            guildId: i.guildId,
            channelId: channel.id,
            prize: str(i, "prize"),
            winnerCount: integer(i, "winners"),
            requirementRoleId: i.options.getRole("role")?.id,
            endsAt: new Date(Date.now() + integer(i, "minutes") * 60000),
          },
        });
        const sent = await publish(channel, giveawayPanel(row, 0), row.id);
        await db.giveaway.update({
          where: { id: row.id },
          data: { messageId: sent.id },
        });
        return respond(i, "Giveaway published", [row.id, sent.url]);
      },
    },
    end: {
      access: management,
      options: [id],
      run: async (ctx) => {
        await finishGiveaway(
          ctx.i.guild,
          await giveaway(ctx, str(ctx.i, "id")),
        );
        return respond(ctx.i, "Giveaway ended");
      },
    },
    reroll: {
      access: management,
      options: [id],
      run: async (ctx) => {
        await finishGiveaway(
          ctx.i.guild,
          await giveaway(ctx, str(ctx.i, "id")),
          true,
        );
        return respond(ctx.i, "New winners drawn");
      },
    },
    cancel: {
      access: management,
      options: [id],
      run: async (ctx) => {
        await finishGiveaway(
          ctx.i.guild,
          await giveaway(ctx, str(ctx.i, "id")),
          false,
          true,
        );
        return respond(ctx.i, "Giveaway cancelled");
      },
    },
    list: {
      access: management,
      run: async ({ i }) => {
        const rows = await db.giveaway.findMany({
          where: { guildId: i.guildId },
          orderBy: { endsAt: "desc" },
          take: 10,
        });
        return respond(
          i,
          "Giveaways",
          rows.map(
            (row) =>
              row.id + " · " + row.state + " · " + row.prize.slice(0, 80),
          ),
        );
      },
    },
  }),
];
export async function voteComponent(
  ctx: Context,
  action: string,
  id: string,
  value?: string,
) {
  const { i, actor } = ctx;
  if (action === "suggestion" && i.isButton()) {
    const row = await suggestion(ctx, id);
    const key = { suggestionId: row.id, userId: actor.id };
    const vote = Number(value);
    if (![-1, 1].includes(vote)) throw new UserError("Choose a valid vote.");
    await db.suggestionVote.upsert({
      where: { suggestionId_userId: key },
      create: { ...key, value: vote },
      update: { value: vote },
    });
    const fresh = await suggestion(ctx, id);
    await update(ctx, fresh, suggestionPanel(fresh));
    return respond(i, "Vote recorded");
  }
  if (action === "poll" && i.isStringSelectMenu()) {
    const row = await poll(ctx, id);
    const choices = [...new Set(i.values.map(Number))];
    if (row.closed || row.endsAt <= new Date())
      throw new UserError("This poll is closed.");
    if (
      (!row.multiple && choices.length > 1) ||
      choices.some(
        (x) =>
          !Number.isInteger(x) ||
          x < 0 ||
          x >= (row.options as string[]).length,
      )
    )
      throw new UserError("Choose valid poll options.");
    const key = { pollId: id, userId: actor.id };
    await db.$transaction(async (tx) => {
      const active = await tx.poll.updateMany({
        where: { id, closed: false, endsAt: { gt: new Date() } },
        data: { closed: false },
      });
      if (!active.count) throw new UserError("This poll is closed.");
      if (choices.length)
        await tx.pollVote.upsert({
          where: { pollId_userId: key },
          create: { ...key, choices },
          update: { choices },
        });
      else await tx.pollVote.deleteMany({ where: key });
    });
    const fresh = await poll(ctx, id);
    await update(ctx, fresh, pollPanel(fresh));
    return respond(i, choices.length ? "Vote recorded" : "Vote removed");
  }
  if ((action === "giveaway" || action === "withdraw") && i.isButton()) {
    const row = await giveaway(ctx, id);
    if (row.state !== "open" || row.endsAt <= new Date())
      throw new UserError("Entries are closed.");
    const key = { giveawayId: id, userId: actor.id };
    if (
      action === "giveaway" &&
      row.requirementRoleId &&
      !actor.roles.cache.has(row.requirementRoleId)
    )
      throw new UserError("You need the required role to enter.");
    await db.$transaction(async (tx) => {
      const active = await tx.giveaway.updateMany({
        where: { id, state: "open", endsAt: { gt: new Date() } },
        data: { state: "open" },
      });
      if (!active.count) throw new UserError("Entries are closed.");
      if (action === "giveaway")
        await tx.giveawayEntry.upsert({
          where: { giveawayId_userId: key },
          create: key,
          update: {},
        });
      else await tx.giveawayEntry.deleteMany({ where: key });
    });
    const fresh = await giveaway(ctx, id);
    await update(ctx, fresh, giveawayPanel(fresh, fresh.entries.length));
    return respond(
      i,
      action === "giveaway" ? "Entry recorded" : "Entry withdrawn",
    );
  }
}
export async function closeCommunityEvents(client: Client) {
  const now = new Date();
  const polls = await db.poll.findMany({
    where: { closed: false, endsAt: { lte: now } },
    take: 20,
  });
  const giveaways = await db.giveaway.findMany({
    where: { state: "open", endsAt: { lte: now } },
    take: 20,
  });
  for (const row of polls) {
    try {
      await closePoll(await client.guilds.fetch(row.guildId), row.id);
    } catch (error) {
      log.warn(
        { id: row.id, type: (error as Error).name },
        "Poll closure failed",
      );
    }
  }
  for (const row of giveaways) {
    try {
      await finishGiveaway(await client.guilds.fetch(row.guildId), row);
    } catch (error) {
      log.warn(
        { id: row.id, type: (error as Error).name },
        "Giveaway closure failed",
      );
    }
  }
}
