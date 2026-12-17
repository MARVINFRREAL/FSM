import {
  ChannelType,
  EmbedBuilder,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from "discord.js";
import { get, set } from "../store.js";

export const data = new SlashCommandBuilder()
  .setName("welcome")
  .setDescription("Welcome messages for new members")
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addSubcommand((sub) =>
    sub
      .setName("channel")
      .setDescription("Set the welcome channel")
      .addChannelOption((option) =>
        option
          .setName("channel")
          .setDescription("Channel")
          .setRequired(true)
          .addChannelTypes(ChannelType.GuildText),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName("message")
      .setDescription("Set the welcome text: {user} {server} {count}")
      .addStringOption((option) =>
        option
          .setName("text")
          .setDescription("Message")
          .setRequired(true)
          .setMaxLength(1000),
      ),
  )
  .addSubcommand((sub) =>
    sub.setName("toggle").setDescription("Turn welcome messages on or off"),
  )
  .addSubcommand((sub) =>
    sub.setName("test").setDescription("Preview the welcome message"),
  );

export function render(member, guild) {
  const config = get(guild.id);
  const text = (config.welcomeText || "Welcome to {server}, {user}!")
    .replaceAll("{user}", "<@" + member.id + ">")
    .replaceAll("{server}", guild.name)
    .replaceAll("{count}", String(guild.memberCount));
  return new EmbedBuilder()
    .setTitle("Welcome")
    .setDescription(text)
    .setColor(0x6d9bff)
    .setThumbnail(member.displayAvatarURL({ size: 256 }));
}

export async function onJoin(member) {
  const config = get(member.guild.id);
  if (!config.welcomeEnabled || !config.welcomeChannel) return;
  const channel = await member.guild.channels
    .fetch(config.welcomeChannel)
    .catch(() => null);
  if (channel?.isTextBased())
    await channel.send({ embeds: [render(member, member.guild)] }).catch(() => {});
}

export async function run(interaction) {
  const sub = interaction.options.getSubcommand();
  if (sub === "channel") {
    const channel = interaction.options.getChannel("channel");
    set(interaction.guildId, { welcomeChannel: channel.id });
    return interaction.reply({
      content: "Welcome channel set to <#" + channel.id + ">.",
      flags: 64,
    });
  }
  if (sub === "message") {
    set(interaction.guildId, { welcomeText: interaction.options.getString("text") });
    return interaction.reply({ content: "Welcome message saved.", flags: 64 });
  }
  if (sub === "toggle") {
    const enabled = !get(interaction.guildId).welcomeEnabled;
    set(interaction.guildId, { welcomeEnabled: enabled });
    return interaction.reply({
      content: "Welcome messages " + (enabled ? "on" : "off") + ".",
      flags: 64,
    });
  }
  return interaction.reply({
    embeds: [render(interaction.member, interaction.guild)],
    flags: 64,
  });
}
