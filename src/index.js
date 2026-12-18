import {
  Client,
  Collection,
  Events,
  GatewayIntentBits,
  REST,
  Routes,
} from "discord.js";
import * as status from "./commands/status.js";
import * as welcome from "./commands/welcome.js";
import * as mod from "./commands/mod.js";
import * as ticket from "./commands/ticket.js";
import * as verify from "./commands/verify.js";

try {
  process.loadEnvFile();
} catch {}

const token = process.env.FSM_TOKEN || process.env.DISCORD_TOKEN;
if (!token) throw new Error("Set FSM_TOKEN in .env");

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildMessages,
  ],
});

const entries = [status, welcome, mod, ticket, verify];
const byName = new Collection(entries.map((entry) => [entry.data.name, entry]));

client.once(Events.ClientReady, async (ready) => {
  console.log("FSM ready as " + ready.user.tag);
  try {
    const body = entries.map((entry) => entry.data.toJSON());
    const rest = new REST().setToken(token);
    const guild = process.env.DISCORD_TEST_GUILD?.trim();
    if (guild)
      await rest.put(Routes.applicationGuildCommands(ready.user.id, guild), { body });
    else await rest.put(Routes.applicationCommands(ready.user.id), { body });
    console.log("Registered " + body.length + " commands.");
  } catch (error) {
    console.error("Command registration failed: " + (error?.message || error));
  }
});

client.on(Events.InteractionCreate, async (interaction) => {
  try {
    if (interaction.isChatInputCommand()) {
      const entry = byName.get(interaction.commandName);
      if (entry) await entry.run(interaction);
    } else if (interaction.isButton() && interaction.customId.startsWith("ticket:")) {
      await ticket.button(interaction);
    } else if (interaction.isButton() && interaction.customId.startsWith("verify:")) {
      await verify.button(interaction);
    }
  } catch (error) {
    console.error(error);
    const payload = {
      content: "Something went wrong: " + (error?.message || error),
      flags: 64,
    };
    if (interaction.deferred || interaction.replied)
      await interaction.followUp(payload).catch(() => {});
    else await interaction.reply(payload).catch(() => {});
  }
});

client.on(Events.GuildMemberAdd, (member) => {
  welcome.onJoin(member).catch(() => {});
});

client.login(token);
