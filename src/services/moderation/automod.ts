import {
  PermissionFlagsBits,
  type Message,
  type GuildMember,
} from "discord.js";
import { db } from "../../database/index.js";
import { settings } from "../../config/settings.js";
import { can } from "../../permissions/index.js";
import { audit } from "../logging/index.js";

const recent = new Map<
  string,
  {
    messages: Array<{ at: number; body: string }>;
    actions: number;
    window: number;
  }
>();
const joins = new Map<string, number[]>();
const list = (value?: string) =>
  value
    ?.split(",")
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean) ?? [];
export async function inspectMessage(message: Message) {
  if (!message.inGuild() || message.author.bot || !message.member) return;
  const config = await settings(message.guildId);
  if (
    config.automodEnabled !== "true" ||
    can(message.member, config, "staff") ||
    list(config.automodExemptChannels).includes(message.channelId) ||
    list(config.automodExemptRoles).some((id) =>
      message.member!.roles.cache.has(id),
    )
  )
    return;
  const key = message.guildId + ":" + message.author.id;
  const now = Date.now();
  if (recent.size > 10000)
    for (const [id, row] of recent)
      if (now - row.window > 600000) recent.delete(id);
  if (recent.size > 20000 && !recent.has(key)) return;
  const row = recent.get(key) ?? { messages: [], actions: 0, window: now };
  if (now - row.window > 600000) {
    row.window = now;
    row.actions = 0;
  }
  const body = message.content
    .toLowerCase()
    .normalize("NFKC")
    .replace(/\s+/g, " ")
    .trim();
  row.messages = row.messages.filter((x) => now - x.at < 8000).slice(-30);
  row.messages.push({ at: now, body });
  recent.set(key, row);
  let violation = "";
  if (row.messages.length >= Number(config.spamLimit ?? 7))
    violation = "Message burst";
  if (body && row.messages.filter((x) => x.body === body).length >= 3)
    violation = "Repeated messages";
  if (
    message.mentions.users.size + message.mentions.roles.size >=
      Number(config.mentionLimit ?? 6) ||
    message.mentions.everyone
  )
    violation = "Excessive mentions";
  if (
    config.blockInvites === "true" &&
    /(?:discord\.gg\/|discord(?:app)?\.com\/invite\/)/i.test(body)
  )
    violation = "Discord invite";
  if (list(config.automodWords).some((word) => body.includes(word)))
    violation = "Configured word filter";
  const blocked = list(config.blockedHosts);
  for (const match of body.matchAll(/https?:\/\/[^\s<>]+/g)) {
    try {
      const host = new URL(match[0]).hostname.replace(/\.$/, "");
      if (
        blocked.some((domain) => host === domain || host.endsWith("." + domain))
      )
        violation = "Blocked link domain";
    } catch {
      continue;
    }
  }
  if (!violation) return;
  row.actions++;
  if (message.deletable) await message.delete();
  const timeout =
    row.actions >= 3 &&
    message.member.moderatable &&
    !message.member.permissions.has(PermissionFlagsBits.Administrator);
  if (timeout)
    await message.member.timeout(
      Number(config.automodTimeoutMinutes ?? 5) * 60000,
      "FSB automatic moderation · " + violation,
    );
  await db.moderationCase.create({
    data: {
      guildId: message.guildId,
      actorId: message.client.user.id,
      targetId: message.author.id,
      action: timeout ? "auto-timeout" : "auto-filter",
      reason: violation,
    },
  });
  await audit(
    message.guild,
    "AutoMod action",
    undefined,
    message.author.id,
    "moderationChannel",
  );
}
export async function inspectJoin(member: GuildMember) {
  if (member.user.bot) return;
  const config = await settings(member.guild.id);
  if (config.automodEnabled !== "true") return;
  const now = Date.now();
  const current = (joins.get(member.guild.id) ?? [])
    .filter((time) => now - time < 15000)
    .slice(-50);
  current.push(now);
  joins.set(member.guild.id, current);
  const newAccount =
    now - member.user.createdTimestamp <
    3600000 * Number(config.automodAccountHours ?? 24);
  if (newAccount)
    await audit(
      member.guild,
      "New account joined",
      undefined,
      member.id,
      "moderationChannel",
    );
  const limit = Number(config.automodRaidLimit ?? 10);
  if (current.length === limit)
    await audit(
      member.guild,
      "Rapid join alert",
      undefined,
      member.id,
      "moderationChannel",
    );
  const minutes = Number(config.automodRaidTimeoutMinutes ?? 0);
  if (
    minutes &&
    current.length >= limit &&
    newAccount &&
    member.moderatable &&
    !can(member, config, "staff") &&
    !list(config.automodExemptRoles).some((id) => member.roles.cache.has(id))
  ) {
    const reason = "Rapid joins · recent account";
    await member.timeout(minutes * 60000, reason);
    const row = await db.moderationCase.create({
      data: {
        guildId: member.guild.id,
        actorId: member.client.user.id,
        targetId: member.id,
        action: "raid-timeout",
        reason,
      },
    });
    await audit(
      member.guild,
      "AutoMod action",
      member.client.user.id,
      String(row.id),
      "moderationChannel",
    );
  }
}
