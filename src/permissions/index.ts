import {
  GuildMember,
  PermissionFlagsBits,
  type Guild,
  type Role,
} from "discord.js";
import { safeRole, type Settings } from "../config/settings.js";
import { UserError } from "../components/builders/panel.js";

export type Access = "member" | "staff" | "management" | "admin";
export function can(
  member: GuildMember,
  config: Settings,
  access: Access,
): boolean {
  if (access === "member") return true;
  if (
    member.id === member.guild.ownerId ||
    member.permissions.has(PermissionFlagsBits.Administrator)
  )
    return true;
  if (access === "admin") return false;
  const management =
    !!config.managementRole && member.roles.cache.has(config.managementRole);
  return (
    management ||
    (access === "staff" &&
      [config.staffRole, config.moderatorRole, config.supportRole].some(
        (id) => id && member.roles.cache.has(id),
      ))
  );
}
export function requireAccess(
  member: GuildMember,
  config: Settings,
  access: Access,
) {
  if (!can(member, config, access))
    throw new UserError("You do not have permission to use this action.");
}
export function canMentionEveryone(member: GuildMember, config: Settings) {
  return (
    can(member, config, "management") &&
    member.permissions.has(PermissionFlagsBits.MentionEveryone) &&
    (member.id === member.guild.ownerId ||
      (!!config.massMentionRole &&
        member.roles.cache.has(config.massMentionRole)))
  );
}
export function requireTarget(
  actor: GuildMember,
  target: GuildMember,
  config: Settings,
) {
  if (
    target.id === actor.id ||
    target.id === target.guild.ownerId ||
    target.id === target.client.user.id ||
    (config.managementRole && target.roles.cache.has(config.managementRole)) ||
    target.permissions.has(PermissionFlagsBits.Administrator) ||
    !target.manageable ||
    (actor.id !== actor.guild.ownerId &&
      actor.roles.highest.comparePositionTo(target.roles.highest) <= 0)
  )
    throw new UserError(
      "Server role hierarchy or protected roles prevent this action.",
    );
}
export function requireSelfRole(role: Role | null, config: Settings): Role {
  if (!role || !safeRole(role, config))
    throw new UserError("This role cannot be assigned by FSB.");
  return role;
}
export async function member(guild: Guild, id: string) {
  return guild.members.fetch({ user: id, force: true });
}
