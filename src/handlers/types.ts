import {
  ChannelType,
  SlashCommandBuilder,
  SlashCommandSubcommandBuilder,
  MessageFlags,
  PermissionFlagsBits,
  type ChatInputCommandInteraction,
  type ButtonInteraction,
  type StringSelectMenuInteraction,
  type ModalSubmitInteraction,
  type GuildMember,
} from "discord.js";
import type { Settings } from "../config/settings.js";
import type { Access } from "../permissions/index.js";
import { panel, UserError } from "../components/builders/panel.js";

export type Interaction = (
  | ChatInputCommandInteraction
  | ButtonInteraction
  | StringSelectMenuInteraction
  | ModalSubmitInteraction
) & {
  guild: NonNullable<ChatInputCommandInteraction["guild"]>;
  guildId: string;
};
export type Context<T extends Interaction = Interaction> = {
  i: T;
  actor: GuildMember;
  config: Settings;
};
export type Slash = ChatInputCommandInteraction<"cached">;
export type CommandContext = Context<Slash>;
export type Handler = (ctx: CommandContext) => Promise<unknown>;
type Option = {
  name: string;
  type?: "string" | "user" | "role" | "channel" | "int" | "bool" | "attachment";
  required?: boolean;
  max?: number;
  min?: number;
  choices?: string[];
};
export type Action = {
  run: Handler;
  options?: Option[];
  access?: Access;
  nativePermission?: bigint;
  modal?: boolean;
  description?: string;
};
export type Command = {
  name: string;
  category: string;
  description: string;
  actions: Record<string, Action>;
};
export const opt = (
  name: string,
  type: Option["type"] = "string",
  required = true,
  max?: number,
): Option => ({ name, type, required, max });
export const choice = (
  name: string,
  choices: string[],
  required = true,
): Option => ({ name, choices, required });
export const command = (
  name: string,
  category: string,
  description: string,
  actions: Record<string, Action>,
): Command => ({ name, category, description, actions });
export function serialize(def: Command) {
  const builder = new SlashCommandBuilder()
    .setName(def.name)
    .setDescription(def.description)
    .setContexts(0);
  const actions = Object.values(def.actions);
  const permission = actions[0]?.nativePermission;
  if (actions.every((a) => a.access === "admin"))
    builder.setDefaultMemberPermissions(PermissionFlagsBits.Administrator);
  else if (actions.every((a) => a.access === "management"))
    // Hidden from plain members in the command picker; staff still see it.
    builder.setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild);
  else if (
    permission &&
    actions.every((a) => a.nativePermission === permission)
  )
    builder.setDefaultMemberPermissions(permission);
  function configure(
    target: SlashCommandBuilder | SlashCommandSubcommandBuilder,
    action: Action,
  ) {
    for (const option of [...(action.options ?? [])].sort(
      (a, b) => Number(!!b.required) - Number(!!a.required),
    )) {
      const base = <
        T extends {
          setName(n: string): T;
          setDescription(s: string): T;
          setRequired(b: boolean): T;
        },
      >(
        o: T,
      ) =>
        o
          .setName(option.name)
          .setDescription(option.name.replaceAll("-", " "))
          .setRequired(option.required ?? true);
      switch (option.type) {
        case "user":
          target.addUserOption((o) => base(o));
          break;
        case "role":
          target.addRoleOption((o) => base(o));
          break;
        case "channel":
          target.addChannelOption((o) =>
            base(o).addChannelTypes(
              ChannelType.GuildText,
              ChannelType.GuildAnnouncement,
              ChannelType.GuildCategory,
            ),
          );
          break;
        case "bool":
          target.addBooleanOption((o) => base(o));
          break;
        case "attachment":
          target.addAttachmentOption((o) => base(o));
          break;
        case "int":
          target.addIntegerOption((o) =>
            base(o)
              .setMinValue(option.min ?? 1)
              .setMaxValue(option.max ?? 2147483647),
          );
          break;
        default:
          target.addStringOption((o) => {
            const field = base(o).setMaxLength(option.max ?? 1800);
            if (option.choices)
              field.addChoices(
                ...option.choices.map((value) => ({ name: value, value })),
              );
            return field;
          });
      }
    }
  }
  if (def.actions[""]) configure(builder, def.actions[""]);
  else
    for (const [name, action] of Object.entries(def.actions))
      builder.addSubcommand((sub) => {
        sub
          .setName(name)
          .setDescription(
            action.description ??
              name.replaceAll("-", " ") +
                " " +
                def.name +
                " settings or records",
          );
        configure(sub, action);
        return sub;
      });
  return builder.toJSON();
}
export function respond(
  i: Interaction,
  title: string,
  sections: string[] = [],
) {
  const payload = panel(title, sections);
  if (i.deferred || i.replied) return i.editReply(payload);
  return i.reply({
    ...payload,
    flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
  });
}
export async function textChannel(
  guild: Interaction["guild"],
  id: string | null | undefined,
  privateOnly = false,
) {
  if (!id) throw new UserError("Configure a destination channel first.");
  const channel = await guild.channels.fetch(id).catch(() => null);
  if (
    !channel ||
    (channel.type !== ChannelType.GuildText &&
      channel.type !== ChannelType.GuildAnnouncement)
  )
    throw new UserError("Choose a server text or announcement channel.");
  if (
    privateOnly &&
    channel
      .permissionsFor(guild.roles.everyone)
      ?.has(PermissionFlagsBits.ViewChannel)
  )
    throw new UserError(
      "Configure a private destination for this information.",
    );
  return channel;
}
export const str = (i: Slash, name: string) => i.options.getString(name, true);
export const optional = (i: Slash, name: string) =>
  i.options.getString(name) ?? undefined;
export const user = (i: Slash, name = "member") =>
  i.options.getUser(name, true);
export const integer = (i: Slash, name: string) =>
  i.options.getInteger(name, true);
export const channelId = (i: Slash, name = "channel") =>
  i.options.getChannel(name)?.id;
export const reasonOption = opt("reason", "string", true, 500);
