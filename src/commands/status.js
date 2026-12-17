import {
  ChannelType,
  EmbedBuilder,
  SlashCommandBuilder,
} from "discord.js";

const SITE = process.env.FLUX_SITE_URL || "https://useprojectflux.vercel.app";
const API = process.env.FLUX_API_URL || "https://qifdmqlzxnipxrldutit.supabase.co";

export const data = new SlashCommandBuilder()
  .setName("status-panel")
  .setDescription("Post the Flux service status")
  .addChannelOption((option) =>
    option
      .setName("channel")
      .setDescription("Where to post it (default: here)")
      .addChannelTypes(ChannelType.GuildText),
  );

async function reachable(url) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(6000) });
    return response.status < 500;
  } catch {
    return false;
  }
}

export async function run(interaction) {
  await interaction.deferReply({ flags: 64 });
  const [website, api, external] = await Promise.all([
    reachable(SITE),
    reachable(API + "/auth/v1/health"),
    reachable(SITE + "/manifest.json"),
  ]);
  const line = (name, ok) => (ok ? "🟢 " : "🔴 ") + name;
  const embed = new EmbedBuilder()
    .setTitle("Flux Status")
    .setColor(0x6d9bff)
    .setDescription(
      [
        line("Website", website),
        line("API", api),
        line("External", external),
        "🟢 Discord bot",
      ].join("\n"),
    )
    .setFooter({ text: "Checked " + new Date().toISOString() });
  const channel = interaction.options.getChannel("channel") || interaction.channel;
  await channel.send({ embeds: [embed] });
  await interaction.editReply("Posted in <#" + channel.id + ">.");
}
