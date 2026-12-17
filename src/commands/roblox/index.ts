import { db } from "../../database/index.js";
import { saveSetting } from "../../config/settings.js";
import {
  command,
  opt,
  choice,
  str,
  respond,
  channelId,
} from "../../handlers/types.js";
import {
  platforms,
  checkRoblox,
  robloxHealth,
  type Platform,
} from "../../services/roblox/index.js";
import { requireSelfRole } from "../../permissions/index.js";
import { stamp, UserError } from "../../components/builders/panel.js";
import type { CommandContext } from "../../handlers/types.js";

const platform = choice("platform", [...platforms]);
async function subscription(
  { i, actor, config }: CommandContext,
  enabled: boolean,
) {
  const platform = str(i, "platform") as Platform;
  const roleId = config[(platform + "Role") as keyof typeof config];
  if (!roleId)
    throw new UserError("This platform has no notification role configured.");
  const role = requireSelfRole(await i.guild.roles.fetch(roleId), config);
  const key = { guildId: i.guildId, userId: actor.id, platform };
  if (enabled) {
    await actor.roles.add(role);
    await db.robloxSubscription.upsert({
      where: { guildId_platform_userId: key },
      create: key,
      update: {},
    });
  } else {
    await actor.roles.remove(role);
    await db.robloxSubscription.deleteMany({ where: key });
  }
  return respond(i, enabled ? "Subscribed" : "Unsubscribed", [platform]);
}
export const roblox = command(
  "roblox",
  "Roblox",
  "Monitor live Roblox client versions",
  {
    version: {
      run: async ({ i }) => {
        const latest = await db.robloxVersion.findMany({
          distinct: ["platform"],
          orderBy: { detectedAt: "desc" },
          take: 4,
        });
        return respond(
          i,
          "Current Roblox versions",
          latest.length
            ? latest.map((x) => "**" + x.platform + "** · " + x.version)
            : ["Awaiting the first successful WEAO check."],
        );
      },
    },
    history: {
      options: [platform],
      run: async ({ i }) => {
        const versions = await db.robloxVersion.findMany({
          where: { platform: str(i, "platform") },
          orderBy: { detectedAt: "desc" },
          take: 10,
        });
        return respond(
          i,
          "Roblox version history",
          versions.length
            ? versions.map((x) => x.version + " · " + stamp(x.detectedAt))
            : ["No versions recorded."],
        );
      },
    },
    platforms: {
      run: async ({ i, config }) =>
        respond(i, "Roblox platforms", [
          config.platforms ?? platforms.join(", "),
        ]),
    },
    status: {
      run: async ({ i }) =>
        respond(i, "WEAO API status", [
          "Last successful check · " +
            (robloxHealth.lastSuccess
              ? stamp(robloxHealth.lastSuccess)
              : "None in this process"),
          "Consecutive failures · " + robloxHealth.failures,
          "Next eligible check · " +
            stamp(
              new Date(Math.max(Date.now(), robloxHealth.nextAttempt)),
              "R",
            ),
        ]),
    },
    check: {
      access: "staff",
      run: async ({ i }) =>
        respond(i, "Roblox check", [
          "New versions recorded · " + (await checkRoblox()),
        ]),
    },
    configure: {
      access: "management",
      options: [
        opt("channel", "channel"),
        opt("platforms", "string", false, 50),
      ],
      run: async ({ i }) => {
        await saveSetting(i.guild, "robloxChannel", channelId(i)!);
        if (i.options.getString("platforms"))
          await saveSetting(i.guild, "platforms", str(i, "platforms"));
        return respond(i, "Roblox updates configured");
      },
    },
    subscribe: { options: [platform], run: (ctx) => subscription(ctx, true) },
    unsubscribe: {
      options: [platform],
      run: (ctx) => subscription(ctx, false),
    },
  },
);
