import {
  channelId,
  command,
  opt,
  respond,
  textChannel,
} from "../../handlers/types.js";
import { panel } from "../../components/builders/panel.js";

// Where each piece of Flux lives. Override with env when a service moves.
const SITE = process.env.FLUX_SITE_URL ?? "https://useprojectflux.vercel.app";
const API = process.env.FLUX_API_URL ?? "https://qifdmqlzxnipxrldutit.supabase.co";
const SUPPORTED_RBX =
  process.env.FLUX_SUPPORTED_RBX ?? "version-dd5930ab197f4590";

type State = "up" | "warn" | "down";
const dot: Record<State, string> = { up: "🟢", warn: "🟡", down: "🔴" };

// Any HTTP answer below 500 means the service is reachable; only a network
// failure or a server error counts as down.
async function reachable(url: string): Promise<State> {
  try {
    const r = await fetch(url, {
      redirect: "follow",
      signal: AbortSignal.timeout(6000),
    });
    return r.status < 500 ? "up" : "down";
  } catch {
    return "down";
  }
}

async function robloxCompatibility(): Promise<State> {
  try {
    const r = await fetch("https://weao.xyz/api/versions/current", {
      headers: { "User-Agent": "WEAO-3PService" },
      signal: AbortSignal.timeout(6000),
    });
    if (!r.ok) return "down";
    const data = (await r.json()) as { Windows?: string };
    if (!data.Windows) return "warn";
    return data.Windows === SUPPORTED_RBX ? "up" : "warn";
  } catch {
    return "down";
  }
}

export const statusPanel = command(
  "status-panel",
  "Utility",
  "Show whether the Flux services are online",
  {
    "": {
      access: "staff",
      options: [opt("channel", "channel", false)],
      run: async ({ i }) => {
        const [website, api, accounts, keys, external, roblox] =
          await Promise.all([
            reachable(SITE),
            reachable(API + "/auth/v1/health"),
            reachable(SITE + "/api/access.js"),
            reachable(API + "/rest/v1/"),
            reachable(SITE + "/manifest.json"),
            robloxCompatibility(),
          ]);
        const rows: [string, State][] = [
          ["Website", website],
          ["API", api],
          ["Accounts", accounts],
          ["Key System", keys],
          ["External", external],
          ["Roblox Compatibility", roblox],
        ];
        const body = rows.map(([name, state]) => dot[state] + " " + name);
        if (roblox === "warn")
          body.push("Roblox has a newer build than Flux supports right now.");
        const view = panel("Flux Status", [
          body.join("\n"),
          "Checked " + new Date().toISOString(),
        ]);

        const target = channelId(i, "channel");
        if (!target) return respond(i, "Flux Status", body);
        const channel = await textChannel(i.guild, target);
        await channel.send(view);
        return respond(i, "Status panel published", ["<#" + channel.id + ">"]);
      },
    },
  },
);
