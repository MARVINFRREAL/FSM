import { command, choice, opt, respond, str, user } from "../../handlers/types.js";
import { member } from "../../permissions/index.js";
import { UserError } from "../../components/builders/panel.js";
import type { Settings } from "../../config/settings.js";

const kinds = ["Moderator", "Support", "Staff", "Admin"];

function roleFor(config: Settings, kind: string): string | undefined {
  switch (kind) {
    case "Moderator":
      return config.moderatorRole;
    case "Support":
      return config.supportRole;
    case "Admin":
      return config.managementRole ?? config.staffRole;
    default:
      return config.staffRole;
  }
}

export const team = command(
  "team",
  "Management",
  "Give or take Flux team roles",
  {
    add: {
      access: "admin",
      options: [opt("member", "user"), choice("role", kinds)],
      run: async ({ i, actor, config }) => {
        const target = await member(i.guild, user(i).id);
        if (
          actor.id !== i.guild.ownerId &&
          actor.roles.highest.comparePositionTo(target.roles.highest) <= 0
        )
          throw new UserError("You cannot manage a member ranked above you.");
        const kind = str(i, "role");
        const id = roleFor(config, kind);
        if (!id)
          throw new UserError(
            "Set " + kind + " in /config edit before assigning it.",
          );
        const role = await i.guild.roles.fetch(id).catch(() => null);
        if (!role) throw new UserError("That role no longer exists.");
        await target.roles.add(role);
        return respond(i, kind + " granted", [
          "<@" + target.id + "> → <@&" + role.id + ">",
        ]);
      },
    },
    remove: {
      access: "admin",
      options: [opt("member", "user"), choice("role", kinds)],
      run: async ({ i, actor, config }) => {
        const target = await member(i.guild, user(i).id);
        if (
          actor.id !== i.guild.ownerId &&
          actor.roles.highest.comparePositionTo(target.roles.highest) <= 0
        )
          throw new UserError("You cannot manage a member ranked above you.");
        const kind = str(i, "role");
        const id = roleFor(config, kind);
        if (!id) throw new UserError("That role is not configured.");
        const role = await i.guild.roles.fetch(id).catch(() => null);
        if (!role) throw new UserError("That role no longer exists.");
        await target.roles.remove(role);
        return respond(i, kind + " removed", [
          "<@" + target.id + "> ✕ <@&" + role.id + ">",
        ]);
      },
    },
  },
);
