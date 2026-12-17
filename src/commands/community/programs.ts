import { ButtonStyle, PermissionFlagsBits } from "discord.js";
import { db } from "../../database/index.js";
import {
  button,
  buttons,
  https,
  modal,
  panel,
  stamp,
  UserError,
} from "../../components/builders/panel.js";
import {
  command,
  opt,
  str,
  channelId,
  optional,
  respond,
  textChannel,
  type Context,
  type CommandContext,
} from "../../handlers/types.js";
import {
  member,
  requireAccess,
  requireSelfRole,
  requireTarget,
} from "../../permissions/index.js";
import { audit } from "../../services/logging/index.js";

const management = "management" as const;
const programs = ["booster", "creator", "reseller"] as const;
type Program = (typeof programs)[number] | "staff";
const titles: Record<Program, string> = {
  booster: "Booster Perks",
  creator: "Content Creator Program",
  reseller: "Reseller Program",
  staff: "Staff Application",
};
const roles = { creator: "creatorRole", reseller: "resellerRole" } as const;

export function applicationModal(program: Program) {
  return modal("program:submit:" + program, titles[program], [
    {
      id: "experience",
      label: "Relevant experience or background",
      max: 750,
      paragraph: true,
    },
    {
      id: "reason",
      label: "Why are you interested?",
      max: 900,
      paragraph: true,
    },
    {
      id: "links",
      label: "Relevant public links (optional)",
      max: 300,
      optional: true,
    },
  ]);
}
export async function reviewApplication(
  ctx: Context,
  id: string,
  approved: boolean,
) {
  const { i, actor, config } = ctx;
  requireAccess(actor, config, management);
  const row = await db.application.findFirst({
    where: { id, guildId: i.guildId, status: "pending" },
  });
  if (!row) throw new UserError("Pending application not found.");
  const status = approved ? "approved" : "rejected";
  const claim = await db.application.updateMany({
    where: { id, status: "pending" },
    data: { status: "reviewing", reviewerId: actor.id },
  });
  if (!claim.count)
    throw new UserError("This application is already being reviewed.");
  let applicant;
  try {
    applicant = await member(i.guild, row.userId).catch((error: unknown) => {
      if ((error as { code?: number }).code === 10007) return null;
      throw error;
    });
    if (approved && applicant) {
      const key = roles[row.program as keyof typeof roles];
      if (key && config[key])
        await applicant.roles.add(
          requireSelfRole(await i.guild.roles.fetch(config[key]!), config),
        );
      if (row.program === "staff")
        await manageStaffRole(ctx, applicant.id, "add");
    }
  } catch (error) {
    await db.application.updateMany({
      where: { id, status: "reviewing" },
      data: { status: "pending", reviewerId: null },
    });
    throw error;
  }
  await db.application.update({ where: { id }, data: { status } });
  await applicant
    ?.send(
      panel(titles[row.program as Program], [i.guild.name + " · " + status]),
    )
    .catch(() => undefined);
  await audit(i.guild, "Application " + status, actor.id, id);
  return respond(i, "Application " + status, [id]);
}
export const programCommands = programs.map((program) =>
  command(
    program,
    "Community",
    "Publish the " + titles[program].toLowerCase() + " panel",
    {
      publish: {
        access: management,
        options: [
          opt("introduction", "string", true, 450),
          opt("requirements", "string", true, 600),
          opt("benefits", "string", true, 600),
          opt("process", "string", true, 550),
          opt("terms", "string", false, 500),
          opt("faq", "string", false, 450),
          opt("banner", "string", false, 512),
          opt("channel", "channel", false),
        ],
        run: async ({ i, config }) => {
          const destination = await textChannel(
            i.guild,
            channelId(i) ?? i.channelId,
          );
          const banner = optional(i, "banner");
          const message = await destination.send(
            panel(
              titles[program],
              [
                str(i, "introduction"),
                "**Requirements**\n" + str(i, "requirements"),
                "**Benefits**\n" + str(i, "benefits"),
                "**" +
                  (program === "booster" ? "How to claim" : "How to apply") +
                  "**\n" +
                  str(i, "process"),
                optional(i, "terms") ?? "",
                optional(i, "faq")
                  ? "**Frequently asked questions**\n" + str(i, "faq")
                  : "",
              ],
              {
                banner: banner ? https(banner) : config.banner,
                bannerLast: true,
                rows: [
                  buttons(
                    button(
                      "program:open:" + program,
                      program === "booster" ? "Claim perks" : "Apply",
                    ),
                  ),
                ],
              },
            ),
          );
          return respond(i, "Program panel published", [message.url]);
        },
      },
    },
  ),
);
export async function programComponent(
  ctx: Context,
  action: string,
  id: string,
  decision?: string,
) {
  const { i, actor, config } = ctx;
  if (action === "review")
    return reviewApplication(ctx, id, decision === "approve");
  const program = id as Program;
  if (![...programs, "staff"].includes(program))
    throw new UserError("Program unavailable.");
  if (action === "open" && i.isButton()) {
    if (program !== "booster") return i.showModal(applicationModal(program));
    if (!actor.premiumSince)
      throw new UserError(
        "Only current server boosters can claim this benefit.",
      );
    if (!config.boosterRole)
      throw new UserError("The booster role is not configured.");
    await actor.roles.add(
      requireSelfRole(await i.guild.roles.fetch(config.boosterRole), config),
    );
    return respond(i, "Booster perks claimed");
  }
  if (action === "submit" && i.isModalSubmit() && program !== "booster") {
    const channel = await textChannel(i.guild, config.reviewChannel, true);
    const body = ["experience", "reason", "links"]
      .map((key) => i.fields.getTextInputValue(key).trim())
      .filter(Boolean)
      .join("\n\n");
    if (!body) throw new UserError("Enter your application details.");
    const row = await db.$transaction(async (tx) => {
      await tx.guildConfig.upsert({
        where: { guildId: i.guildId },
        create: { guildId: i.guildId },
        update: { ticketCounter: { increment: 0 } },
      });
      const pending = await tx.application.findFirst({
        where: {
          guildId: i.guildId,
          userId: actor.id,
          program,
          status: { in: ["pending", "reviewing"] },
        },
      });
      if (pending)
        throw new UserError("You already have an application awaiting review.");
      return tx.application.create({
        data: { guildId: i.guildId, userId: actor.id, program, body },
      });
    });
    try {
      await channel.send(
        panel(
          titles[program],
          ["Applicant · <@" + actor.id + ">", "Reference · " + row.id, body],
          {
            rows: [
              buttons(
                button(
                  "program:review:" + row.id + ":approve",
                  "Approve",
                  ButtonStyle.Primary,
                ),
                button(
                  "program:review:" + row.id + ":reject",
                  "Reject",
                  ButtonStyle.Danger,
                ),
              ),
            ],
          },
        ),
      );
    } catch (error) {
      await db.application.deleteMany({
        where: { id: row.id, status: "pending" },
      });
      throw error;
    }
    return respond(i, "Application submitted", [row.id]);
  }
}
async function manageStaffRole(ctx: Context, id: string, action: string) {
  const { i, actor, config } = ctx;
  requireAccess(actor, config, management);
  if (!actor.permissions.has(PermissionFlagsBits.ManageRoles))
    throw new UserError("You need Discord Manage Roles to change staff roles.");
  const target = await member(i.guild, id);
  requireTarget(actor, target, config);
  const keys =
    action === "promote" || action === "demote"
      ? (["staffRole", "moderatorRole"] as const)
      : (["staffRole"] as const);
  const roles = await Promise.all(
    keys.map(async (key) => {
      const role = config[key] ? await i.guild.roles.fetch(config[key]!) : null;
      if (
        !role ||
        role.id === config.managementRole ||
        role.managed ||
        !role.editable ||
        role.permissions.has(PermissionFlagsBits.Administrator) ||
        (actor.id !== i.guild.ownerId &&
          actor.roles.highest.comparePositionTo(role) <= 0) ||
        !actor.permissions.has(role.permissions)
      )
        throw new UserError(
          "A configured staff role exceeds the permitted authority.",
        );
      return role;
    }),
  );
  if (action === "add" || action === "promote") await target.roles.add(roles);
  if (action === "remove") {
    const removable = (
      await Promise.all(
        [config.staffRole, config.moderatorRole, config.supportRole]
          .filter(Boolean)
          .map((id) => i.guild.roles.fetch(id!)),
      )
    ).filter((role) => role && target.roles.cache.has(role.id));
    if (
      removable.some(
        (role) =>
          !role ||
          role.id === config.managementRole ||
          !role.editable ||
          (actor.id !== i.guild.ownerId &&
            actor.roles.highest.comparePositionTo(role) <= 0) ||
          !actor.permissions.has(role.permissions),
      )
    )
      throw new UserError("A staff role is above your authority.");
    await target.roles.remove(removable.map((role) => role!.id));
  }
  if (action === "demote") await target.roles.remove(roles[1]);
  const key = { guildId: i.guildId, userId: id };
  await db.staffMember.upsert({
    where: { guildId_userId: key },
    create: { ...key, active: action !== "remove" },
    update: { active: action !== "remove" },
  });
  await audit(i.guild, "Staff " + action, actor.id, id);
}
async function profile(ctx: CommandContext, target: string) {
  const { i } = ctx;
  const key = { guildId: i.guildId, userId: target };
  const [row, claims, resolved, mod, applications, firstReplies] =
    await Promise.all([
      db.staffMember.findUnique({ where: { guildId_userId: key } }),
      db.ticket.count({ where: { guildId: i.guildId, assigneeId: target } }),
      db.ticket.count({ where: { guildId: i.guildId, closedBy: target } }),
      db.moderationCase.count({
        where: { guildId: i.guildId, actorId: target, state: "complete" },
      }),
      db.application.findMany({
        where: { guildId: i.guildId, userId: target, program: "staff" },
        select: { status: true, createdAt: true },
        orderBy: { createdAt: "desc" },
        take: 5,
      }),
      db.ticket.findMany({
        where: {
          guildId: i.guildId,
          assigneeId: target,
          firstResponseAt: { not: null },
        },
        select: { createdAt: true, firstResponseAt: true },
        take: 500,
      }),
    ]);
  const average = firstReplies.length
    ? Math.round(
        firstReplies.reduce(
          (sum, t) => sum + (+t.firstResponseAt! - +t.createdAt),
          0,
        ) /
          firstReplies.length /
          60000,
      )
    : null;
  return respond(i, "Staff profile", [
    "<@" + target + "> · " + (row?.active ? "Active" : "Inactive"),
    "Joined · " +
      (row ? stamp(row.joinedAt) : "No record") +
      "\nAvailability · " +
      (row?.availability || "Unspecified"),
    "Assigned tickets · " +
      claims +
      "\nClosed tickets · " +
      resolved +
      "\nModeration cases · " +
      mod +
      "\nAverage ticket response · " +
      (average === null ? "No data" : average + " min"),
    row?.responsibilities ?? "",
    applications.length
      ? "Applications\n" +
        applications
          .map((app) => app.status + " · " + stamp(app.createdAt))
          .join("\n")
      : "",
  ]);
}
const target = opt("member", "user");
export const staff = command(
  "staff",
  "Staff",
  "Manage staff profiles and applications",
  {
    ...Object.fromEntries(
      ["add", "remove", "promote", "demote"].map((action) => [
        action,
        {
          access: management,
          options: [target],
          run: async (ctx: CommandContext) => {
            await manageStaffRole(
              ctx,
              ctx.i.options.getUser("member", true).id,
              action,
            );
            return respond(ctx.i, "Staff role updated");
          },
        },
      ]),
    ),
    list: {
      access: "staff",
      run: async ({ i }) => {
        const rows = await db.staffMember.findMany({
          where: { guildId: i.guildId, active: true },
          orderBy: { joinedAt: "asc" },
          take: 50,
        });
        return respond(i, "Staff roster", [
          rows
            .map(
              (row) =>
                "<@" +
                row.userId +
                "> · " +
                (row.availability || "No availability set"),
            )
            .join("\n"),
        ]);
      },
    },
    profile: {
      access: "staff",
      options: [target],
      run: (ctx) => profile(ctx, ctx.i.options.getUser("member", true).id),
    },
    statistics: {
      access: "staff",
      options: [opt("member", "user", false)],
      run: (ctx) =>
        profile(ctx, ctx.i.options.getUser("member")?.id ?? ctx.actor.id),
    },
    leaderboard: {
      access: "staff",
      run: async ({ i }) => {
        const rows = await db.ticket.groupBy({
          by: ["closedBy"],
          where: {
            guildId: i.guildId,
            closedBy: { not: null },
            closedAt: { gte: new Date(Date.now() - 30 * 86400000) },
          },
          _count: { closedBy: true },
          orderBy: { _count: { closedBy: "desc" } },
          take: 10,
        });
        return respond(
          i,
          "Staff leaderboard · past 30 days",
          rows.map(
            (row) =>
              "<@" + row.closedBy + "> · " + row._count.closedBy + " resolved",
          ),
        );
      },
    },
    availability: {
      access: "staff",
      options: [opt("availability", "string", true, 120)],
      run: async ({ i, actor }) => {
        const key = { guildId: i.guildId, userId: actor.id };
        const availability = str(i, "availability");
        await db.staffMember.upsert({
          where: { guildId_userId: key },
          create: { ...key, availability },
          update: { availability },
        });
        return respond(i, "Availability saved", [availability]);
      },
    },
    note: {
      access: management,
      options: [target, opt("responsibilities", "string", true, 650)],
      run: async ({ i, actor }) => {
        const key = {
          guildId: i.guildId,
          userId: i.options.getUser("member", true).id,
        };
        const responsibilities = str(i, "responsibilities");
        await db.staffMember.upsert({
          where: { guildId_userId: key },
          create: { ...key, responsibilities },
          update: { responsibilities },
        });
        await audit(
          i.guild,
          "Staff responsibilities updated",
          actor.id,
          key.userId,
        );
        return respond(i, "Staff responsibilities saved");
      },
    },
    application: {
      modal: true,
      run: async ({ i }) => i.showModal(applicationModal("staff")),
    },
    review: {
      access: management,
      options: [opt("id", "string", true, 50), opt("approve", "bool")],
      run: (ctx) =>
        reviewApplication(
          ctx,
          str(ctx.i, "id"),
          ctx.i.options.getBoolean("approve", true),
        ),
    },
  },
);
