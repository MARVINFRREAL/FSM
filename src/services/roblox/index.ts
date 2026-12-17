import type { Client } from "discord.js";
import { Prisma } from "../../generated/prisma/client.js";
import { db, log } from "../../database/index.js";
import {
  panel,
  buttons,
  link,
  stamp,
  defaultUpdateBanner,
  withUpdateBanner,
} from "../../components/builders/panel.js";
import { publish } from "../scheduling/index.js";
import { textChannel } from "../../handlers/types.js";
import { safeRole, type Settings } from "../../config/settings.js";

export const platforms = ["Windows", "Mac", "Android", "iOS"] as const;
export type Platform = (typeof platforms)[number];
const docs = "https://docs.weao.xyz/weao-api-reference/roblox-versions";
const install =
  "https://en.help.roblox.com/hc/en-us/articles/204473560-How-to-Install-and-Play-Roblox";
const downloads: Record<Platform, string> = {
  Windows: install,
  Mac: install,
  Android: "https://play.google.com/store/apps/details?id=com.roblox.client",
  iOS: "https://apps.apple.com/app/roblox/id431946152",
};
export const robloxHealth = {
  lastSuccess: null as Date | null,
  nextAttempt: 0,
  failures: 0,
};
export function parseVersions(input: unknown) {
  if (!input || typeof input !== "object")
    throw new Error("Invalid version response");
  const source = input as Record<string, unknown>;
  const current = platforms.flatMap((platform) => {
    const version = source[platform];
    if (
      typeof version !== "string" ||
      !/^(?:version-[a-f\d]{16}|\d+(?:\.\d+){1,4})$/i.test(version)
    )
      return [];
    return [{ platform, version }];
  });
  if (!current.length) throw new Error("No supported versions in response");
  return current;
}
let active: Promise<number> | undefined;
export function checkRoblox() {
  if (active) return active;
  active = fetchVersions().finally(() => {
    active = undefined;
  });
  return active;
}
async function fetchVersions() {
  if (Date.now() < robloxHealth.nextAttempt) return 0;
  robloxHealth.nextAttempt =
    Date.now() +
    Math.max(30, Number(process.env.ROBLOX_POLL_SECONDS) || 180) * 1000;
  try {
    const response = await fetch("https://weao.xyz/api/versions/current", {
      headers: { "User-Agent": "WEAO-3PService", Accept: "application/json" },
      signal: AbortSignal.timeout(8000),
      redirect: "error",
    });
    if (response.status === 429) {
      const body = await response.json().catch(() => null);
      const retryAfter = response.headers.get("retry-after");
      const delay =
        retryAfter && !Number.isNaN(Number(retryAfter))
          ? Number(retryAfter) * 1000
          : retryAfter
            ? Date.parse(retryAfter) - Date.now()
            : 0;
      robloxHealth.nextAttempt = Math.max(
        robloxHealth.nextAttempt,
        Date.now() +
          Math.max(
            30000,
            delay || 0,
            (Number(body?.rateLimitInfo?.resetTime) || 0) - Date.now(),
          ),
      );
    }
    if (!response.ok) throw new Error("WEAO status " + response.status);
    const versions = parseVersions(await response.json());
    let detected = 0;
    for (const current of versions) {
      const last = await db.robloxVersion.findFirst({
        where: { platform: current.platform },
        orderBy: { detectedAt: "desc" },
      });
      if (last?.version === current.version) continue;
      try {
        await db.robloxVersion.create({
          data: {
            ...current,
            previous: last?.version,
            predecessor: last?.id ?? "",
          },
        });
        detected++;
      } catch (error) {
        if (
          !(error instanceof Prisma.PrismaClientKnownRequestError) ||
          error.code !== "P2002"
        )
          throw error;
      }
    }
    robloxHealth.lastSuccess = new Date();
    robloxHealth.failures = 0;
    return detected;
  } catch (error) {
    robloxHealth.failures++;
    robloxHealth.nextAttempt = Math.max(
      robloxHealth.nextAttempt,
      Date.now() + Math.min(900000, 30000 * 2 ** robloxHealth.failures),
    );
    log.warn(
      { failures: robloxHealth.failures, type: (error as Error).name },
      "Roblox version check failed",
    );
    return 0;
  }
}
export async function deliverRoblox(client: Client) {
  for (const guild of client.guilds.cache.values()) {
    const record = await db.guildConfig.findUnique({
      where: { guildId: guild.id },
    });
    const config = record?.settings as Settings | undefined;
    if (!record || !config?.robloxChannel) continue;
    try {
      const channel = await textChannel(guild, config.robloxChannel);
      const selected = config.platforms
        ? config.platforms.split(",").map((value) => value.trim())
        : [...platforms];
      const since = config.robloxEnabledAt
        ? new Date(config.robloxEnabledAt)
        : record.updatedAt;
      const pending = await db.$queryRaw<Array<{ id: string }>>`
        SELECT version."id" FROM "RobloxVersion" AS version
        LEFT JOIN "Announcement" AS receipt ON receipt."id" = ${guild.id} || ':' || version."id"
        WHERE version."previous" IS NOT NULL AND version."platform" IN (${Prisma.join(selected)})
          AND julianday(version."detectedAt") >= julianday(${since.toISOString()}) AND receipt."messageId" IS NULL
        ORDER BY version."detectedAt" ASC, version."id" ASC LIMIT 20`;
      const versions = await db.robloxVersion.findMany({
        where: { id: { in: pending.map((row) => row.id) } },
        orderBy: [{ detectedAt: "asc" }, { id: "asc" }],
      });
      for (const version of versions) {
        const key = guild.id + ":" + version.id;
        await db.announcement.upsert({
          where: { id: key },
          update: {},
          create: {
            id: key,
            guildId: guild.id,
            authorId: client.user!.id,
            kind: "roblox",
            channelId: channel.id,
            data: { version: version.version },
          },
        });
        const roleId =
          config[((version.platform as Platform) + "Role") as keyof Settings];
        const role = roleId ? await guild.roles.fetch(roleId) : null;
        const payload = panel(
          "ROBLOX UPDATE DETECTED",
          [
            "A new Roblox client version has been detected.",
            "**Platform** · " +
              version.platform +
              "\n**Roblox Version** · " +
              version.version +
              "\n**Previous Version** · " +
              version.previous +
              "\n**Detected** · " +
              stamp(version.detectedAt) +
              "\n**Status** · Available",
          ],
          {
            banner: config.banner ?? defaultUpdateBanner,
            roles: role && safeRole(role, config) ? [role.id] : [],
            rows: [
              buttons(
                link(
                  "Download Roblox",
                  downloads[version.platform as Platform],
                ),
                link("Version Information", docs),
              ),
            ],
          },
        );
        const message = await publish(
          channel,
          config.banner ? payload : withUpdateBanner(payload),
          key,
        );
        await db.announcement.update({
          where: { id: key },
          data: { messageId: message.id, channelId: channel.id },
        });
      }
    } catch (error) {
      log.warn(
        { guildId: guild.id, type: (error as Error).name },
        "Roblox notification failed",
      );
    }
  }
}
