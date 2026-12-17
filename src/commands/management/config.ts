import { AttachmentBuilder } from "discord.js";
import { db } from "../../database/index.js";
import { keys, saveSetting, type Settings } from "../../config/settings.js";
import { command, opt, respond, str } from "../../handlers/types.js";
import {
  buttons,
  button,
  modal,
  panel,
  UserError,
} from "../../components/builders/panel.js";
import { requireAccess } from "../../permissions/index.js";
import type { Context } from "../../handlers/types.js";
import { audit } from "../../services/logging/index.js";

export const configCommands = [
  command("setup", "Management", "Open the server configuration editor", {
    "": {
      access: "admin",
      run: async ({ i }) =>
        i.editReply(
          panel(
            "Configure FSB",
            [
              "Use Edit setting to enter a setting name and its value. Role and channel settings accept Discord IDs.",
              "Use /config view for the full list of settings. Start with managementRole, announcementChannel, logsChannel, and ticketCategory.",
            ],
            { rows: [buttons(button("config:edit", "Edit setting"))] },
          ),
        ),
    },
  }),
  command("config", "Management", "View, update, or reset server settings", {
    view: {
      access: "management",
      run: async ({ i, config }) =>
        i.editReply({
          files: [
            new AttachmentBuilder(
              Buffer.from(
                keys
                  .map((key) => key + " = " + (config[key] || "(unset)"))
                  .join("\n"),
              ),
              { name: "fsb-settings.txt" },
            ),
          ],
        }),
    },
    edit: {
      access: "management",
      options: [
        opt("setting", "string", true, 50),
        opt("value", "string", false, 1000),
      ],
      run: async (ctx) => {
        await change(
          ctx,
          str(ctx.i, "setting"),
          ctx.i.options.getString("value") ?? "",
        );
      },
    },
    reset: {
      access: "admin",
      run: async ({ i }) =>
        i.editReply(
          panel(
            "Reset configuration",
            [
              "This clears the configured settings for this server. Existing records and Discord channels are retained.",
            ],
            {
              rows: [
                buttons(button("config:reset:" + i.user.id, "Reset settings")),
              ],
            },
          ),
        ),
    },
  }),
];

async function change(ctx: Context, key: string, value: string) {
  if (
    [
      "managementRole",
      "massMentionRole",
      "staffRole",
      "moderatorRole",
      "supportRole",
    ].includes(key)
  )
    requireAccess(ctx.actor, ctx.config, "admin");
  else requireAccess(ctx.actor, ctx.config, "management");
  await saveSetting(ctx.i.guild, key as keyof Settings, value.trim());
  await audit(ctx.i.guild, "Configuration updated", ctx.actor.id, key);
  await respond(ctx.i, "Configuration saved", [key]);
}
export async function configComponent(
  ctx: Context,
  action: string,
  owner?: string,
) {
  const { i, actor, config } = ctx;
  if (action === "edit" && i.isButton()) {
    requireAccess(actor, config, "management");
    return i.showModal(
      modal("config:save", "Edit a server setting", [
        { id: "key", label: "Setting name", max: 50 },
        {
          id: "value",
          label: "Value (blank clears it)",
          max: 1000,
          optional: true,
          paragraph: true,
        },
      ]),
    );
  }
  if (action === "save" && i.isModalSubmit())
    return change(
      ctx,
      i.fields.getTextInputValue("key"),
      i.fields.getTextInputValue("value"),
    );
  if (action === "reset" && i.isButton()) {
    requireAccess(actor, config, "admin");
    if (owner !== actor.id)
      throw new UserError("Only the requester can confirm this action.");
    await i.update(panel("Configuration reset", []));
    await db.guildConfig.updateMany({
      where: { guildId: i.guildId },
      data: { settings: {} },
    });
    await audit(i.guild, "Configuration reset", actor.id);
  }
}
