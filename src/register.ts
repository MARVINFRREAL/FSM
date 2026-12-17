import "dotenv/config";
import { pathToFileURL } from "node:url";
import { REST, Routes } from "discord.js";
import { commands } from "./handlers/registry.js";
import { serialize } from "./handlers/types.js";

export async function registerCommands(
  token: string,
  clientId: string,
  guildId?: string,
) {
  const body = commands.map(serialize);
  await new REST({ version: "10" })
    .setToken(token)
    .put(
      guildId
        ? Routes.applicationGuildCommands(clientId, guildId)
        : Routes.applicationCommands(clientId),
      { body },
    );
  return body.length;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const { DISCORD_TOKEN, DISCORD_CLIENT_ID, DISCORD_TEST_GUILD } = process.env;
  if (!DISCORD_TOKEN?.trim() || !DISCORD_CLIENT_ID?.trim())
    throw new Error("Set DISCORD_TOKEN and DISCORD_CLIENT_ID in .env.");
  const count = await registerCommands(
    DISCORD_TOKEN.trim(),
    DISCORD_CLIENT_ID.trim(),
    DISCORD_TEST_GUILD?.trim() || undefined,
  );
  console.log("Registered " + count + " FSB commands and command groups.");
}
