import { ChannelType, Guild, PermissionFlagsBits, type Role } from "discord.js";
import { db } from "../database/index.js";
import { https, UserError } from "../components/builders/panel.js";

export const roleKeys = [
  "managementRole",
  "staffRole",
  "moderatorRole",
  "supportRole",
  "memberRole",
  "boosterRole",
  "creatorRole",
  "resellerRole",
  "WindowsRole",
  "MacRole",
  "AndroidRole",
  "iOSRole",
] as const;
export const textKeys = [
  "welcomeChannel",
  "goodbyeChannel",
  "announcementChannel",
  "robloxChannel",
  "moderationChannel",
  "logsChannel",
  "ticketLogsChannel",
  "reviewChannel",
  "suggestionChannel",
  "supportPanelChannel",
  "rulesChannel",
] as const;
export const categoryKeys = [
  "ticketCategory",
  "statisticsCategory",
  "sensitiveTicketCategory",
] as const;
export const valueKeys = [
  "branding",
  "timezone",
  "banner",
  "platforms",
  "welcomeMessage",
  "goodbyeMessage",
  "welcomeEnabled",
  "welcomeBanner",
  "ticketLimit",
  "inactivityHours",
  "transcriptDays",
  "retentionDays",
  "automodEnabled",
  "automodWords",
  "automodExemptRoles",
  "automodExemptChannels",
  "mentionLimit",
  "spamLimit",
  "blockInvites",
  "blockedHosts",
  "faq",
  "massMentionRole",
  "automodAccountHours",
  "automodRaidLimit",
  "automodRaidTimeoutMinutes",
  "automodTimeoutMinutes",
  "ticketCategoryMap",
  "ticketRoleMap",
  "rulesLink",
  "supportLink",
  "announcementLink",
  "robloxEnabledAt",
  "logMemberIds",
  "logMessageEvents",
] as const;
export type Settings = Partial<
  Record<
    | (typeof roleKeys)[number]
    | (typeof textKeys)[number]
    | (typeof categoryKeys)[number]
    | (typeof valueKeys)[number],
    string
  >
>;
export const keys = [...roleKeys, ...textKeys, ...categoryKeys, ...valueKeys];

export async function settings(guildId: string): Promise<Settings> {
  const record = await db.guildConfig.findUnique({ where: { guildId } });
  return (record?.settings ?? {}) as Settings;
}

export function safeRole(role: Role, config: Settings) {
  const privileged = [
    PermissionFlagsBits.Administrator,
    PermissionFlagsBits.ManageGuild,
    PermissionFlagsBits.ManageRoles,
    PermissionFlagsBits.ManageChannels,
    PermissionFlagsBits.ManageMessages,
    PermissionFlagsBits.ManageWebhooks,
    PermissionFlagsBits.BanMembers,
    PermissionFlagsBits.KickMembers,
    PermissionFlagsBits.ModerateMembers,
    PermissionFlagsBits.ViewAuditLog,
    PermissionFlagsBits.ManageEvents,
    PermissionFlagsBits.ManageThreads,
    PermissionFlagsBits.MentionEveryone,
    PermissionFlagsBits.ManageNicknames,
    PermissionFlagsBits.MoveMembers,
    PermissionFlagsBits.MuteMembers,
    PermissionFlagsBits.DeafenMembers,
  ];
  return (
    role.id !== role.guild.id &&
    !role.managed &&
    role.editable &&
    !privileged.some((flag) => role.permissions.has(flag)) &&
    ![
      config.managementRole,
      config.staffRole,
      config.moderatorRole,
      config.supportRole,
      config.massMentionRole,
    ].includes(role.id)
  );
}
export async function validateSetting(
  guild: Guild,
  key: keyof Settings,
  value: string,
  config: Settings,
) {
  if (!keys.includes(key)) throw new UserError("Unknown setting.");
  if (!value) return "";
  if (
    (roleKeys as readonly string[]).includes(key) ||
    key === "massMentionRole"
  ) {
    const role = await guild.roles.fetch(value).catch(() => null);
    if (!role || role.id === guild.id)
      throw new UserError("Choose a role from this server.");
    if (
      ![
        "managementRole",
        "staffRole",
        "moderatorRole",
        "supportRole",
        "massMentionRole",
      ].includes(key) &&
      !safeRole(role, config)
    )
      throw new UserError("Choose an assignable, non-privileged role.");
  }
  if (
    (textKeys as readonly string[]).includes(key) ||
    (categoryKeys as readonly string[]).includes(key)
  ) {
    const channel = await guild.channels.fetch(value).catch(() => null);
    const category = (categoryKeys as readonly string[]).includes(key);
    if (
      !channel ||
      (category
        ? channel.type !== ChannelType.GuildCategory
        : channel.type !== ChannelType.GuildText &&
          channel.type !== ChannelType.GuildAnnouncement)
    )
      throw new UserError(
        category
          ? "Choose a server category."
          : "Choose a server text channel.",
      );
    if (
      [
        "logsChannel",
        "ticketLogsChannel",
        "moderationChannel",
        "reviewChannel",
      ].includes(key) &&
      channel
        .permissionsFor(guild.roles.everyone)
        ?.has(PermissionFlagsBits.ViewChannel)
    )
      throw new UserError("Choose a private channel for sensitive records.");
  }
  if (
    [
      "banner",
      "welcomeBanner",
      "rulesLink",
      "supportLink",
      "announcementLink",
    ].includes(key)
  )
    return https(value);
  if (key === "timezone") {
    try {
      new Intl.DateTimeFormat("en", { timeZone: value });
    } catch {
      throw new UserError("Enter an IANA time zone, such as America/Edmonton.");
    }
  }
  if (
    [
      "welcomeEnabled",
      "automodEnabled",
      "blockInvites",
      "logMemberIds",
      "logMessageEvents",
    ].includes(key) &&
    !["true", "false"].includes(value)
  )
    throw new UserError("Enter true or false.");
  if (
    key === "platforms" &&
    !value
      .split(",")
      .every((x) => ["Windows", "Mac", "Android", "iOS"].includes(x.trim()))
  )
    throw new UserError("Use comma-separated Windows, Mac, Android, or iOS.");
  const ranges: Record<string, [number, number]> = {
    ticketLimit: [1, 10],
    inactivityHours: [2, 720],
    transcriptDays: [1, 365],
    retentionDays: [1, 365],
    mentionLimit: [2, 30],
    spamLimit: [3, 30],
    automodAccountHours: [1, 720],
    automodRaidLimit: [3, 50],
    automodRaidTimeoutMinutes: [1, 60],
    automodTimeoutMinutes: [1, 1440],
  };
  const range = ranges[key];
  if (
    range &&
    (!/^\d+$/.test(value) ||
      Number(value) < range[0] ||
      Number(value) > range[1])
  )
    throw new UserError("Value must be between " + range.join(" and ") + ".");
  return value;
}
export async function saveSetting(
  guild: Guild,
  key: keyof Settings,
  value: string,
) {
  if (key === "robloxEnabledAt")
    throw new UserError("This setting is managed by FSB.");
  const validated = await validateSetting(
    guild,
    key,
    value,
    await settings(guild.id),
  );
  await db.guildConfig.upsert({
    where: { guildId: guild.id },
    create: { guildId: guild.id },
    update: {},
  });
  await db.$executeRaw`
    UPDATE "GuildConfig"
    SET "settings" = json_patch("settings", CASE
      WHEN ${key} = 'robloxChannel' AND json_extract("settings", '$.robloxChannel') IS NOT NULL AND json_extract("settings", '$.robloxChannel') = ${validated}
        THEN '{}'
      WHEN ${key} = 'robloxChannel' THEN json_object(${key}, NULLIF(${validated}, ''), 'robloxEnabledAt', ${new Date().toISOString()})
      ELSE json_object(${key}, NULLIF(${validated}, ''))
      END), "updatedAt" = ${new Date().toISOString()}
    WHERE "guildId" = ${guild.id}`;
}
