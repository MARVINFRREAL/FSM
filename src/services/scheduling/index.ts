import { createHash } from "node:crypto";
import { Client, type MessageCreateOptions } from "discord.js";
import { db, log } from "../../database/index.js";
import { panel, UserError } from "../../components/builders/panel.js";
import { safeRole, settings } from "../../config/settings.js";
import { can, member } from "../../permissions/index.js";
import { textChannel } from "../../handlers/types.js";

export function nonce(value: string) {
  return createHash("sha256").update(value).digest("hex").slice(0, 24);
}
export function parseDate(value: string, timezone?: string) {
  const match = /^(\d{4}-\d\d-\d\dT\d\d:\d\d)(:\d\d)?(Z|[+-]\d\d:\d\d)?$/.exec(
    value,
  );
  if (!match)
    throw new UserError("Enter an ISO date, such as 2027-01-15T17:30-07:00.");
  const local = match[1] + (match[2] ?? ":00");
  const utc = new Date(local + "Z");
  if (!Number.isFinite(+utc) || utc.toISOString().slice(0, 19) !== local)
    throw new UserError("Enter a valid date and time.");
  if (match[3]) {
    const date = new Date(local + match[3]);
    if (!Number.isFinite(+date))
      throw new UserError("Enter a valid UTC offset.");
    return date;
  }
  if (!timezone)
    throw new UserError(
      "Include a UTC offset or configure the server time zone.",
    );
  const formatter = new Intl.DateTimeFormat("sv-SE", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const offsets = new Set(
    [-86400000, 0, 86400000].map((delta) => {
      const instant = new Date(+utc + delta);
      return (
        Date.parse(formatter.format(instant).replace(" ", "T") + "Z") - +instant
      );
    }),
  );
  const matches = [...offsets]
    .map((offset) => new Date(+utc - offset))
    .filter((date) => formatter.format(date).replace(" ", "T") === local);
  if (matches.length !== 1)
    throw new UserError(
      "This local time is skipped or repeated by daylight saving. Enter an explicit UTC offset.",
    );
  return matches[0];
}
export function recurringDue(due: Date, minutes: number, now: Date) {
  const period = minutes * 60000;
  return new Date(
    due.getTime() +
      period *
        Math.max(1, Math.floor((now.getTime() - due.getTime()) / period) + 1),
  );
}
export async function publish(
  channel: Awaited<ReturnType<typeof textChannel>>,
  payload: MessageCreateOptions,
  key: string,
) {
  return channel.send({ ...payload, nonce: nonce(key), enforceNonce: true });
}
export async function scheduledJobs(
  client: Client,
  render: (data: unknown) => MessageCreateOptions,
) {
  const now = new Date();
  const jobs = await db.scheduledMessage.findMany({
    where: {
      dueAt: { lte: now },
      OR: [{ state: "pending" }, { state: "running", leaseUntil: { lt: now } }],
    },
    orderBy: { dueAt: "asc" },
    take: 25,
  });
  for (const job of jobs) {
    const leaseUntil = new Date(Date.now() + 90000);
    const claim = await db.scheduledMessage.updateMany({
      where: {
        id: job.id,
        state: job.state,
        dueAt: job.dueAt,
        leaseUntil: job.leaseUntil,
      },
      data: { state: "running", leaseUntil, attempts: { increment: 1 } },
    });
    if (!claim.count) continue;
    const where = { id: job.id, state: "running", leaseUntil };
    try {
      const guild = await client.guilds.fetch(job.guildId);
      const config = await settings(guild.id);
      if (job.kind === "announcement") {
        const author = await member(guild, job.authorId).catch(() => null);
        if (!author || !can(author, config, "management")) {
          await db.scheduledMessage.updateMany({
            where,
            data: { state: "cancelled", leaseUntil: null },
          });
          continue;
        }
      }
      const channel = await textChannel(guild, job.channelId);
      const data = job.data as { role?: string; everyone?: boolean };
      if (job.kind === "announcement" && data.role) {
        const role = await guild.roles.fetch(data.role);
        if (!role || !safeRole(role, config)) delete data.role;
      }
      const payload =
        job.kind === "announcement"
          ? render({ ...data, everyone: false })
          : panel("Reminder", [
              String((job.data as { body?: string }).body ?? ""),
              "<@" + job.authorId + ">",
            ]);
      if (job.kind === "reminder")
        payload.allowedMentions = { parse: [], users: [job.authorId] };
      const result = await publish(
        channel,
        payload,
        job.id + ":" + job.dueAt.toISOString(),
      );
      await db.scheduledMessage.updateMany({
        where,
        data: {
          messageId: result.id,
          leaseUntil: null,
          attempts: 0,
          ...(job.repeatMinutes
            ? {
                state: "pending",
                dueAt: recurringDue(job.dueAt, job.repeatMinutes, new Date()),
              }
            : { state: "sent" }),
        },
      });
    } catch (error) {
      log.warn(
        { id: job.id, type: (error as Error).name },
        "Scheduled delivery failed",
      );
      await db.scheduledMessage.updateMany({
        where,
        data: {
          state: job.attempts >= 4 ? "failed" : "running",
          leaseUntil: new Date(
            Date.now() + Math.min(120000, 5000 * 2 ** job.attempts),
          ),
        },
      });
    }
  }
}
