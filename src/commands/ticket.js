import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from "discord.js";
import { get, set } from "../store.js";

export const data = new SlashCommandBuilder()
  .setName("ticket")
  .setDescription("Ticket system")
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addSubcommand((sub) =>
    sub
      .setName("setup")
      .setDescription("Set the ticket category and staff role")
      .addChannelOption((option) =>
        option
          .setName("category")
          .setDescription("Category for ticket channels")
          .setRequired(true)
          .addChannelTypes(ChannelType.GuildCategory),
      )
      .addRoleOption((option) =>
        option.setName("staff").setDescription("Staff role").setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub.setName("panel").setDescription("Post the ticket panel"),
  );

const panelEmbed = () =>
  new EmbedBuilder()
    .setTitle("Support")
    .setDescription("Open a ticket and our team will help you.")
    .setColor(0x6d9bff);
const panelRow = () =>
  new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("ticket:open")
      .setLabel("Open ticket")
      .setStyle(ButtonStyle.Primary),
  );

export async function run(interaction) {
  if (interaction.options.getSubcommand() === "setup") {
    const category = interaction.options.getChannel("category");
    const staff = interaction.options.getRole("staff");
    set(interaction.guildId, { ticketCategory: category.id, ticketStaff: staff.id });
    return interaction.reply({
      content: "Tickets: category <#" + category.id + ">, staff <@&" + staff.id + ">.",
      flags: 64,
    });
  }
  await interaction.channel.send({ embeds: [panelEmbed()], components: [panelRow()] });
  await interaction.reply({ content: "Panel posted.", flags: 64 });
}

export async function button(interaction) {
  const config = get(interaction.guildId);

  if (interaction.customId === "ticket:open") {
    if (!config.ticketCategory)
      return interaction.reply({
        content: "Tickets are not configured. Run /ticket setup.",
        flags: 64,
      });
    const slug = interaction.user.username
      .toLowerCase()
      .replace(/[^a-z0-9-]/g, "")
      .slice(0, 60);
    const name = "ticket-" + slug;
    const existing = interaction.guild.channels.cache.find((c) => c.name === name);
    if (existing)
      return interaction.reply({
        content: "You already have a ticket: <#" + existing.id + ">",
        flags: 64,
      });
    const channel = await interaction.guild.channels.create({
      name,
      type: ChannelType.GuildText,
      parent: config.ticketCategory,
      permissionOverwrites: [
        { id: interaction.guild.id, deny: [PermissionFlagsBits.ViewChannel] },
        {
          id: interaction.user.id,
          allow: [
            PermissionFlagsBits.ViewChannel,
            PermissionFlagsBits.SendMessages,
            PermissionFlagsBits.ReadMessageHistory,
          ],
        },
        ...(config.ticketStaff
          ? [
              {
                id: config.ticketStaff,
                allow: [
                  PermissionFlagsBits.ViewChannel,
                  PermissionFlagsBits.SendMessages,
                  PermissionFlagsBits.ReadMessageHistory,
                ],
              },
            ]
          : []),
      ],
    });
    await channel.send({
      content:
        "<@" + interaction.user.id + ">" +
        (config.ticketStaff ? " <@&" + config.ticketStaff + ">" : ""),
      embeds: [
        new EmbedBuilder()
          .setTitle("Ticket · " + interaction.user.username)
          .setDescription("Describe your issue and a staff member will help.")
          .setColor(0x6d9bff),
      ],
      components: [
        new ActionRowBuilder().addComponents(
          new ButtonBuilder()
            .setCustomId("ticket:close")
            .setLabel("Close")
            .setStyle(ButtonStyle.Danger),
        ),
      ],
    });
    return interaction.reply({ content: "Opened <#" + channel.id + ">", flags: 64 });
  }

  if (interaction.customId === "ticket:close") {
    return interaction.reply({
      content: "Close this ticket?",
      components: [
        new ActionRowBuilder().addComponents(
          new ButtonBuilder()
            .setCustomId("ticket:delete:yes")
            .setLabel("Delete it")
            .setStyle(ButtonStyle.Danger),
          new ButtonBuilder()
            .setCustomId("ticket:delete:no")
            .setLabel("Keep it")
            .setStyle(ButtonStyle.Secondary),
        ),
      ],
    });
  }

  if (interaction.customId.startsWith("ticket:delete:")) {
    if (!interaction.customId.endsWith("yes"))
      return interaction.update({ content: "Ticket kept.", components: [] });
    await interaction.update({ content: "Deleting...", components: [] });
    await interaction.channel.delete().catch(() => {});
  }
}
