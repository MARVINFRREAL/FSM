import { PermissionFlagsBits, SlashCommandBuilder } from "discord.js";

export const data = new SlashCommandBuilder()
  .setName("mod")
  .setDescription("Moderation commands")
  .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
  .addSubcommand((sub) =>
    sub
      .setName("ban")
      .setDescription("Ban a member")
      .addUserOption((option) =>
        option.setName("user").setDescription("Member").setRequired(true),
      )
      .addStringOption((option) =>
        option.setName("reason").setDescription("Reason"),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName("kick")
      .setDescription("Kick a member")
      .addUserOption((option) =>
        option.setName("user").setDescription("Member").setRequired(true),
      )
      .addStringOption((option) =>
        option.setName("reason").setDescription("Reason"),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName("timeout")
      .setDescription("Timeout a member")
      .addUserOption((option) =>
        option.setName("user").setDescription("Member").setRequired(true),
      )
      .addIntegerOption((option) =>
        option
          .setName("minutes")
          .setDescription("Length in minutes")
          .setRequired(true)
          .setMinValue(1)
          .setMaxValue(40320),
      )
      .addStringOption((option) =>
        option.setName("reason").setDescription("Reason"),
      ),
  );

export async function run(interaction) {
  const sub = interaction.options.getSubcommand();
  const user = interaction.options.getUser("user", true);
  const reason = interaction.options.getString("reason") || "No reason given";
  const target = await interaction.guild.members
    .fetch(user.id)
    .catch(() => null);
  if (!target)
    return interaction.reply({
      content: "That member is not in the server.",
      flags: 64,
    });
  if (sub !== "ban" && !target.moderatable)
    return interaction.reply({
      content: "I can't moderate that member (role hierarchy).",
      flags: 64,
    });
  await interaction.deferReply({ flags: 64 });
  if (sub === "ban") await target.ban({ reason });
  else if (sub === "kick") await target.kick(reason);
  else
    await target.timeout(
      interaction.options.getInteger("minutes", true) * 60000,
      reason,
    );
  await interaction.editReply("Done: " + sub + " on " + user.tag);
}
