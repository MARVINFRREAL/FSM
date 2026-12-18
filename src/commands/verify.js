import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  SlashCommandBuilder,
} from "discord.js";
import { get, set } from "../store.js";
import { rpc, supabaseReady } from "../supabase.js";

export const VERIFIED_ROLE = "1573731258221994054";

export const data = new SlashCommandBuilder()
  .setName("verify")
  .setDescription("Verify with your Discord account")
  .addSubcommand((sub) =>
    sub.setName("panel").setDescription("Post the verify panel in this channel"),
  )
  .addSubcommand((sub) =>
    sub
      .setName("redeem")
      .setDescription("Add time to your account with a license key")
      .addStringOption((option) =>
        option.setName("key").setDescription("Your Flux key").setRequired(true),
      ),
  );

const panelEmbed = () =>
  new EmbedBuilder()
    .setTitle("Verification")
    .setDescription(
      "Click **Verify** to link your Discord account.\n" +
        "Already have a key? Use `/verify redeem` to add its time.",
    )
    .setColor(0x6d9bff);

const panelRow = () =>
  new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("verify:start")
      .setLabel("Verify")
      .setStyle(ButtonStyle.Success),
  );

export async function run(interaction) {
  const sub = interaction.options.getSubcommand();
  if (sub === "panel") {
    await interaction.channel.send({ embeds: [panelEmbed()], components: [panelRow()] });
    return interaction.reply({ content: "Verify panel posted.", flags: 64 });
  }

  const key = interaction.options.getString("key", true).trim().toUpperCase();
  await interaction.deferReply({ flags: 64 });
  const result = await rpc("flux_discord_redeem", {
    p_discord_id: interaction.user.id,
    p_key: key,
  });
  if (!result?.ok)
    return interaction.editReply(
      result?.reason === "key_used"
        ? "That key is already registered."
        : "That key is not valid.",
    );
  const days = Number(result.days || 0);
  return interaction.editReply(
    "Key redeemed: " + (days >= 36500 ? "Lifetime" : days * 24 + " hours") + " added to your account.",
  );
}

export async function button(interaction) {
  if (!supabaseReady())
    return interaction.reply({ content: "Verification is not configured yet.", flags: 64 });
  await interaction.deferReply({ flags: 64 });

  const result = await rpc("flux_discord_verify", {
    p_discord_id: interaction.user.id,
    p_username: interaction.user.username,
  });
  if (!result?.ok)
    return interaction.editReply("Could not create your account. Try again later.");

  const roleId = get(interaction.guildId).verifiedRole || VERIFIED_ROLE;
  const role = await interaction.guild.roles.fetch(roleId).catch(() => null);
  const member = await interaction.guild.members.fetch(interaction.user.id);
  if (role) await member.roles.add(role).catch(() => {});

  if (result.key) set(interaction.guildId, {});
  return interaction.editReply(
    "Verified. Your Flux account is linked" +
      (result.key ? " and your key is registered." : ". Add a key any time with /verify redeem."),
  );
}
