import { db } from "../../database/index.js";
import {
  panel,
  select,
  buttons,
  button,
  UserError,
} from "../../components/builders/panel.js";
import {
  command,
  opt,
  str,
  optional,
  channelId,
  textChannel,
  respond,
  type Context,
} from "../../handlers/types.js";
import { requireSelfRole } from "../../permissions/index.js";

const access = "management" as const;
const id = opt("id", "string", true, 50);
const role = opt("role", "role");
async function load(ctx: Context, id: string) {
  const row = await db.rolePanel.findFirst({
    where: { id, guildId: ctx.i.guildId },
  });
  if (!row) throw new UserError("Role panel not found.");
  return { ...row, roles: row.roles as string[] };
}
export const rolePanels = command(
  "roles",
  "Community",
  "Configure and publish self-service role panels",
  {
    panel: {
      access,
      options: [
        opt("title", "string", true, 100),
        opt("id", "string", false, 50),
        opt("channel", "channel", false),
        opt("role", "role", false),
        opt("buttons", "bool", false),
      ],
      run: async (ctx) => {
        const { i, config } = ctx;
        const roleId = i.options.getRole("role")?.id;
        if (roleId) requireSelfRole(await i.guild.roles.fetch(roleId), config);
        const row = optional(i, "id")
          ? await load(ctx, str(i, "id"))
          : await db.rolePanel.create({
              data: {
                guildId: i.guildId,
                title: str(i, "title"),
                roles: roleId ? [roleId] : [],
              },
            });
        const roleIds = row.roles as string[];
        if (!roleIds.length)
          return respond(i, "Role panel saved", [
            row.id,
            "Use /roles add, then publish with /roles panel and this ID.",
          ]);
        const labels = [];
        for (const id of roleIds) {
          const role = requireSelfRole(await i.guild.roles.fetch(id), config);
          labels.push({ label: role.name.slice(0, 80), value: id });
        }
        const useButtons = i.options.getBoolean("buttons");
        if (useButtons && labels.length > 5)
          throw new UserError("Button panels support up to five roles.");
        const rows = useButtons
          ? [
              buttons(
                ...labels.map(({ label, value }) =>
                  button("roles:toggle:" + row.id + ":" + value, label),
                ),
              ),
            ]
          : [
              select(
                "roles:select:" + row.id,
                labels,
                row.exclusive ? 1 : Math.min(row.maxSelections, labels.length),
                0,
              ),
            ];
        const channel = await textChannel(i.guild, channelId(i) ?? i.channelId);
        const sent = await channel.send(
          panel(
            row.title,
            [
              "Choose your roles. Submit an empty selection to remove the roles from this panel.",
            ],
            { rows },
          ),
        );
        return respond(i, "Role panel published", [row.id, sent.url]);
      },
    },
    add: {
      access,
      options: [id, role],
      run: async (ctx) => {
        const row = await load(ctx, str(ctx.i, "id"));
        const role = requireSelfRole(
          await ctx.i.guild.roles.fetch(ctx.i.options.getRole("role", true).id),
          ctx.config,
        );
        const roles = [...new Set([...row.roles, role.id])];
        if (roles.length > 25)
          throw new UserError("A role panel can have up to 25 options.");
        await db.rolePanel.update({ where: { id: row.id }, data: { roles } });
        return respond(ctx.i, "Role added to panel", [
          "Republish the panel to show the new option.",
        ]);
      },
    },
    remove: {
      access,
      options: [id, role],
      run: async (ctx) => {
        const row = await load(ctx, str(ctx.i, "id"));
        await db.rolePanel.update({
          where: { id: row.id },
          data: {
            roles: row.roles.filter(
              (id) => id !== ctx.i.options.getRole("role", true).id,
            ),
          },
        });
        return respond(ctx.i, "Role removed from panel");
      },
    },
    edit: {
      access,
      options: [
        id,
        opt("title", "string", false, 100),
        opt("exclusive", "bool", false),
        opt("maximum", "int", false, 25),
        opt("required-role", "role", false),
        opt("clear-requirement", "bool", false),
      ],
      run: async (ctx) => {
        const { i } = ctx;
        const row = await load(ctx, str(i, "id"));
        await db.rolePanel.update({
          where: { id: row.id },
          data: {
            title: optional(i, "title"),
            exclusive: i.options.getBoolean("exclusive") ?? undefined,
            maxSelections: i.options.getInteger("maximum") ?? undefined,
            requiredRoleId: i.options.getBoolean("clear-requirement")
              ? null
              : i.options.getRole("required-role")?.id,
          },
        });
        return respond(i, "Role panel settings saved", [
          "Republish the panel to show changes.",
        ]);
      },
    },
  },
);
export async function rolesComponent(
  ctx: Context,
  action: string,
  id: string,
  value?: string,
) {
  const { i, actor, config } = ctx;
  const row = await load(ctx, id);
  if (row.requiredRoleId && !actor.roles.cache.has(row.requiredRoleId))
    throw new UserError("You do not have the required role.");
  const current = row.roles.filter((id) => actor.roles.cache.has(id));
  const chosen =
    action === "select" && i.isStringSelectMenu()
      ? i.values
      : action === "toggle" && value
        ? current.includes(value)
          ? current.filter((id) => id !== value)
          : row.exclusive
            ? [value]
            : [...current, value]
        : current;
  if (
    chosen.some((id) => !row.roles.includes(id)) ||
    chosen.length > (row.exclusive ? 1 : row.maxSelections)
  )
    throw new UserError("That role selection is unavailable.");
  const remove = current.filter((id) => !chosen.includes(id));
  const add = chosen.filter((id) => !current.includes(id));
  for (const id of [...add, ...remove])
    requireSelfRole(await i.guild.roles.fetch(id), config);
  if (add.length) await actor.roles.add(add);
  if (remove.length) await actor.roles.remove(remove);
  return respond(
    i,
    "Self-service roles updated",
    chosen.map((id) => "<@&" + id + ">"),
  );
}
