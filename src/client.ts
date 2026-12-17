import { Client, GatewayIntentBits as I, Partials } from "discord.js";

// Shared Discord client for both Flux bots (FSB data bot, FSM server bot).
export function createClient(): Client {
  return new Client({
    intents: [
      I.Guilds,
      I.GuildMembers,
      I.GuildMessages,
      I.GuildModeration,
      I.GuildInvites,
      I.GuildExpressions,
      I.MessageContent,
    ],
    partials: [Partials.Message, Partials.Channel, Partials.GuildMember],
    allowedMentions: { parse: [], repliedUser: false },
  });
}
