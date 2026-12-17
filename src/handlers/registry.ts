import { command, type Command } from "./types.js";
import { configCommands } from "../commands/management/config.js";
import { publishingCommands } from "../commands/management/publishing.js";
import { welcomeCommands } from "../commands/management/welcome.js";
import { roblox } from "../commands/roblox/index.js";
import { tickets } from "../commands/tickets/index.js";
import { moderationCommands } from "../commands/moderation/index.js";
import { engagementCommands } from "../commands/community/engagement.js";
import { programCommands, staff } from "../commands/community/programs.js";
import { rolePanels } from "../commands/community/roles.js";
import { analyticsCommands } from "../commands/analytics/index.js";
import { utilityCommands, helpPanel } from "../commands/utility/index.js";
import { statusPanel } from "../commands/status/index.js";
import { team } from "../commands/team/index.js";

export const commands: Command[] = [
  ...configCommands,
  ...publishingCommands,
  ...welcomeCommands,
  roblox,
  tickets,
  ...moderationCommands,
  ...engagementCommands,
  ...programCommands,
  staff,
  rolePanels,
  ...analyticsCommands,
  ...utilityCommands,
  statusPanel,
  team,
  command("help", "Utility", "Browse the commands you can use", {
    "": { run: async (ctx) => ctx.i.editReply(helpPanel(ctx, commands)) },
  }),
];
export const registry = new Map(commands.map((cmd) => [cmd.name, cmd]));
