import {
  AttachmentBuilder,
  FileBuilder,
  ButtonStyle,
  MessageFlags,
} from "discord.js";
import { db } from "../../database/index.js";
import {
  button,
  buttons,
  https,
  link,
  modal,
  panel,
  stamp,
  UserError,
  defaultUpdateBanner,
  withUpdateBanner,
} from "../../components/builders/panel.js";
import {
  command,
  opt,
  str,
  optional,
  channelId,
  textChannel,
  respond,
  type CommandContext,
  type Context,
} from "../../handlers/types.js";
import {
  canMentionEveryone,
  requireAccess,
  requireSelfRole,
} from "../../permissions/index.js";
import { parseDate, publish } from "../../services/scheduling/index.js";
import { audit } from "../../services/logging/index.js";

type Copy = {
  update?: boolean;
  title: string;
  body: string;
  banner?: string;
  download?: string;
  label?: string;
  changelogUrl?: string;
  roblox?: string;
  released?: string;
  everyone?: boolean;
  role?: string;
  plain?: boolean;
  accent?: number;
  file?: string;
  upload?: { name: string; bytes: string };
  acknowledgement?: string;
};
const recordId = opt("id", "string", true, 50);
const title = opt("title", "string", true, 120);
const body = opt("body", "string", true, 2600);
const destination = opt("channel", "channel", false);
const date = opt("date", "string", true, 35);
const scheduleOptions = [
  date,
  {
    name: "repeat-minutes",
    type: "int" as const,
    required: false,
    min: 15,
    max: 525600,
  },
];
const shared = [
  title,
  body,
  destination,
  opt("banner", "string", false, 512),
  opt("link", "string", false, 512),
  opt("button-label", "string", false, 50),
  opt("plain", "bool", false),
  opt("color", "string", false, 7),
  opt("attachment", "attachment", false),
];
async function copy(ctx: CommandContext): Promise<Copy> {
  const { i } = ctx;
  const accent = optional(i, "color");
  if (accent && !/^#?[0-9a-f]{6}$/i.test(accent))
    throw new UserError("Enter a six-digit hexadecimal color.");
  const attachment = i.options.getAttachment("attachment");
  let upload: Copy["upload"];
  if (attachment) {
    const maxBytes = 2 * 1024 * 1024;
    if (attachment.size > maxBytes)
      throw new UserError("Attachments must be 2 MB or smaller.");
    const url = new URL(https(attachment.url));
    if (
      !["cdn.discordapp.com", "media.discordapp.net"].includes(url.hostname) ||
      url.port ||
      !url.pathname.startsWith("/attachments/")
    )
      throw new UserError("Choose an attachment uploaded through Discord.");
    const response = await fetch(url, {
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    });
    if (
      !response.ok ||
      !response.body ||
      Number(response.headers.get("content-length")) > maxBytes
    )
      throw new UserError("Unable to read that Discord attachment.");
    const reader = response.body.getReader();
    let size = 0;
    const chunks: Uint8Array[] = [];
    try {
      while (true) {
        const item = await reader.read();
        if (item.done) break;
        size += item.value.byteLength;
        if (size > maxBytes)
          throw new UserError("Attachments must be 2 MB or smaller.");
        chunks.push(item.value);
      }
    } finally {
      await reader.cancel();
    }
    upload = {
      name:
        attachment.name.replace(/[^a-zA-Z0-9_.-]/g, "_").slice(0, 90) ||
        "attachment",
      bytes: Buffer.concat(chunks).toString("base64"),
    };
  }
  return {
    title: str(i, "title"),
    body: str(i, "body"),
    ...(optional(i, "banner") ? { banner: https(str(i, "banner")) } : {}),
    ...(optional(i, "link") ? { download: https(str(i, "link")) } : {}),
    ...(optional(i, "button-label") ? { label: str(i, "button-label") } : {}),
    ...(i.options.getBoolean("plain") ? { plain: true } : {}),
    ...(accent ? { accent: parseInt(accent.replace("#", ""), 16) } : {}),
    ...(upload ? { upload } : {}),
  };
}
export function renderCopy(input: unknown) {
  const data = input as Copy;
  const file = data.upload
    ? new AttachmentBuilder(Buffer.from(data.upload.bytes, "base64"), {
        name: data.upload.name,
      })
    : undefined;
  if (data.plain)
    return {
      content: (
        data.title +
        "\n" +
        data.body +
        (data.file ? "\n" + data.file : "")
      ).slice(0, 2000),
      allowedMentions: { parse: [] },
      ...(file ? { files: [file] } : {}),
    };
  const actions = [
    ...(data.download ? [link(data.label ?? "Download", data.download)] : []),
    ...(data.changelogUrl ? [link("View changelog", data.changelogUrl)] : []),
    ...(data.file ? [link("Attachment", data.file)] : []),
    ...(data.acknowledgement
      ? [
          button(
            "pub:ack:" + data.acknowledgement,
            "Acknowledge rules",
            ButtonStyle.Primary,
          ),
        ]
      : []),
  ];
  const useDefault = data.update && !data.banner;
  const payload = panel(
    data.title,
    [
      ...(data.roblox
        ? [
            "A new update is now available.",
            "**Roblox Version** · " + data.roblox,
          ]
        : []),
      ...data.body.split(/^---$/m).map((x) => x.trim()),
      ...(data.released
        ? ["**Released** · " + stamp(new Date(data.released))]
        : []),
    ],
    {
      banner: data.banner ?? (useDefault ? defaultUpdateBanner : undefined),
      accent: data.accent,
      everyone: data.everyone,
      roles: data.role ? [data.role] : [],
      rows: actions.length ? [buttons(...actions)] : [],
    },
  );
  if (file && data.upload)
    payload.components[0].addFileComponents(
      new FileBuilder().setURL("attachment://" + data.upload.name),
    );
  if (useDefault) {
    const rich = withUpdateBanner(payload);
    if (file) rich.files.push(file);
    return rich;
  }
  return file ? { ...payload, files: [file] } : payload;
}
async function lookup(ctx: Context, id: string, kinds: string[]) {
  const record = await db.announcement.findFirst({
    where: { id, guildId: ctx.i.guildId, kind: { in: kinds } },
  });
  if (!record) throw new UserError("This announcement was not found.");
  return record;
}
async function preview(
  ctx: Context,
  id: string,
  data: Copy,
  published = false,
) {
  const payload = renderCopy({ ...data, everyone: false, role: undefined });
  if (!("components" in payload)) {
    if (ctx.i.deferred || ctx.i.replied)
      return ctx.i.editReply(
        panel("Plain text preview", [payload.content ?? ""]),
      );
    return ctx.i.reply({
      ...panel("Plain text preview", [payload.content ?? ""]),
      flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
    });
  }
  payload.components[0].addActionRowComponents(
    buttons(
      button(
        "pub:send:" + id,
        published ? "Save changes" : "Confirm publication",
        ButtonStyle.Primary,
      ),
      button("pub:cancel:" + id, "Keep draft"),
    ),
  );
  if (ctx.i.deferred || ctx.i.replied) return ctx.i.editReply(payload);
  return ctx.i.reply({
    ...payload,
    flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
  });
}
async function write(
  ctx: CommandContext,
  kind: "bot" | "rules",
  edit = false,
  justPreview = false,
) {
  const data = await copy(ctx);
  if (kind === "rules" && ctx.i.options.getBoolean("acknowledge"))
    data.acknowledgement = "pending";
  if (justPreview) {
    const rendered = renderCopy(data);
    if (!("components" in rendered))
      return respond(ctx.i, "Plain text preview", [rendered.content ?? ""]);
    return ctx.i.editReply(rendered);
  }
  const old = edit ? await lookup(ctx, str(ctx.i, "id"), [kind]) : null;
  const channel = await textChannel(
    ctx.i.guild,
    channelId(ctx.i) ??
      old?.channelId ??
      (kind === "rules"
        ? ctx.config.rulesChannel
        : ctx.config.announcementChannel) ??
      ctx.i.channelId,
  );
  const record = old
    ? await db.announcement.update({
        where: { id: old.id },
        data: { data, channelId: old.messageId ? old.channelId : channel.id },
      })
    : await db.announcement.create({
        data: {
          kind,
          guildId: ctx.i.guildId,
          authorId: ctx.actor.id,
          channelId: channel.id,
          data,
        },
      });
  if (kind === "rules")
    return respond(ctx.i, old ? "Rules updated" : "Rules draft saved", [
      record.id,
      "Use /rules publish to confirm publication.",
    ]);
  if (data.plain)
    return ctx.i.editReply(
      panel("Plain text preview", [data.title, data.body, record.id], {
        rows: [
          buttons(
            button(
              "pub:send:" + record.id,
              edit ? "Save changes" : "Confirm publication",
              ButtonStyle.Primary,
            ),
          ),
        ],
      }),
    );
  return preview(ctx, record.id, data, !!old?.messageId);
}
async function remove(ctx: CommandContext, kind: string) {
  const record = await lookup(ctx, str(ctx.i, "id"), [kind]);
  return ctx.i.editReply(
    panel("Confirm deletion", [record.id], {
      rows: [
        buttons(
          button(
            "pub:delete:" + record.id + ":" + ctx.actor.id,
            "Delete",
            ButtonStyle.Danger,
          ),
        ),
      ],
    }),
  );
}
async function schedule(ctx: CommandContext, edit = false) {
  const dueAt = parseDate(str(ctx.i, "date"), ctx.config.timezone);
  if (dueAt <= new Date()) throw new UserError("Choose a future release date.");
  const old = edit
    ? await db.scheduledMessage.findFirst({
        where: {
          id: str(ctx.i, "id"),
          guildId: ctx.i.guildId,
          kind: "announcement",
          state: "pending",
        },
      })
    : null;
  if (edit && !old) throw new UserError("Pending schedule not found.");
  const recordId = optional(ctx.i, "draft");
  const draft = recordId
    ? await lookup(ctx, recordId, ["bot", "update", "rules"])
    : null;
  const data = draft
    ? (draft.data as Copy)
    : old
      ? (old.data as Copy)
      : await copy(ctx);
  if (data.everyone)
    throw new UserError("Remove @everyone from the draft before scheduling.");
  if (data.acknowledgement && draft) data.acknowledgement = draft.id;
  const channel = await textChannel(
    ctx.i.guild,
    channelId(ctx.i) ??
      draft?.channelId ??
      old?.channelId ??
      ctx.config.announcementChannel ??
      ctx.i.channelId,
  );
  const values = {
    dueAt,
    channelId: channel.id,
    data,
    repeatMinutes: ctx.i.options.getInteger("repeat-minutes"),
    authorId: ctx.actor.id,
  };
  if (old) {
    const changed = await db.scheduledMessage.updateMany({
      where: { id: old.id, state: "pending", dueAt: old.dueAt },
      data: values,
    });
    if (!changed.count)
      throw new UserError("This schedule is already being delivered.");
    return respond(ctx.i, "Schedule updated", [old.id, stamp(dueAt)]);
  }
  const row = await db.scheduledMessage.create({
    data: { ...values, guildId: ctx.i.guildId, kind: "announcement" },
  });
  return respond(ctx.i, "Announcement scheduled", [row.id, stamp(dueAt)]);
}
const management = "management" as const;
const scheduleCreateOptions = [...scheduleOptions, ...shared];
export const publishingCommands = [
  command(
    "update",
    "Management",
    "Open the interactive update announcement editor",
    {
      "": {
        access: management,
        modal: true,
        options: [
          destination,
          opt("version", "string", false, 70),
          opt("role", "role", false),
          opt("everyone", "bool", false),
          opt("id", "string", false, 50),
          opt("publish-at", "string", false, 35),
          opt("released-at", "string", false, 35),
          opt("changelog-url", "string", false, 512),
          opt("button-label", "string", false, 50),
        ],
        run: async (ctx) => {
          const { i, actor, config } = ctx;
          const existing = optional(i, "id")
            ? await lookup(ctx, str(i, "id"), ["update"])
            : null;
          const previous = existing?.data as Copy | undefined;
          const channel = await textChannel(
            i.guild,
            channelId(i) ??
              existing?.channelId ??
              config.announcementChannel ??
              i.channelId,
          );
          const everyone =
            i.options.getBoolean("everyone") ?? previous?.everyone ?? false;
          if (everyone && !canMentionEveryone(actor, config))
            throw new UserError("You are not authorized to notify everyone.");
          const role = i.options.getRole("role")?.id ?? previous?.role;
          if (role) requireSelfRole(await i.guild.roles.fetch(role), config);
          const publishAt = optional(i, "publish-at")
            ? parseDate(str(i, "publish-at"), config.timezone)
            : null;
          if (
            publishAt &&
            (publishAt <= new Date() || everyone || existing?.messageId)
          )
            throw new UserError(
              "Choose a future time for an unpublished update without @everyone.",
            );
          const values: Copy = {
            title: optional(i, "version")
              ? "FSB " + str(i, "version")
              : (previous?.title ?? "FSB"),
            body: previous?.body ?? "",
            released: optional(i, "released-at")
              ? parseDate(str(i, "released-at"), config.timezone).toISOString()
              : (previous?.released ?? (publishAt ?? new Date()).toISOString()),
            ...(role ? { role } : {}),
            everyone,
            ...((optional(i, "button-label") ?? previous?.label)
              ? { label: optional(i, "button-label") ?? previous?.label }
              : {}),
            ...((optional(i, "changelog-url") ?? previous?.changelogUrl)
              ? {
                  changelogUrl: https(
                    (optional(i, "changelog-url") ?? previous?.changelogUrl)!,
                  ),
                }
              : {}),
          };
          const session = await db.announcement.create({
            data: {
              authorId: actor.id,
              guildId: i.guildId,
              kind: "update-editor",
              channelId: channel.id,
              data: {
                ...values,
                editId: existing?.id ?? null,
                publishAt: publishAt?.toISOString() ?? null,
              },
            },
          });
          return i.showModal(
            modal("pub:update:" + session.id, "Edit update announcement", [
              {
                id: "title",
                label: "Product name and version",
                max: 120,
                value: values.title,
              },
              {
                id: "roblox",
                label: "Roblox version",
                max: 80,
                value: previous?.roblox,
                optional: true,
              },
              {
                id: "changelog",
                label: "Changelog (--- divides sections)",
                max: 2100,
                paragraph: true,
                value: previous?.body.replace(
                  /^\*\*Changelog\*\*\n|\x60\x60\x60diff\n|\n\x60\x60\x60$/gm,
                  "",
                ),
              },
              {
                id: "download",
                label: "Download URL",
                max: 512,
                value: previous?.download,
                optional: true,
              },
              {
                id: "banner",
                label: "Banner image URL",
                max: 512,
                value: previous?.banner ?? config.banner,
                optional: true,
              },
            ]),
          );
        },
      },
    },
  ),
  command("bot", "Management", "Publish and manage accountable FSB messages", {
    write: {
      access: management,
      options: shared,
      run: (ctx) => write(ctx, "bot"),
    },
    edit: {
      access: management,
      options: [recordId, ...shared],
      run: (ctx) => write(ctx, "bot", true),
    },
    delete: {
      access: management,
      options: [recordId],
      run: (ctx) => remove(ctx, "bot"),
    },
    preview: {
      access: management,
      options: shared,
      run: (ctx) => write(ctx, "bot", false, true),
    },
    schedule: {
      access: management,
      options: scheduleCreateOptions,
      run: (ctx) => schedule(ctx),
    },
  }),
  command(
    "rules",
    "Management",
    "Manage and publish rules with member acknowledgement",
    {
      create: {
        access: management,
        options: [
          ...shared.filter((x) => x.name !== "plain"),
          opt("acknowledge", "bool", false),
        ],
        run: (ctx) => write(ctx, "rules"),
      },
      edit: {
        access: management,
        options: [
          recordId,
          ...shared.filter((x) => x.name !== "plain"),
          opt("acknowledge", "bool", false),
        ],
        run: (ctx) => write(ctx, "rules", true),
      },
      publish: {
        access: management,
        options: [recordId],
        run: async (ctx) => {
          const record = await lookup(ctx, str(ctx.i, "id"), ["rules"]);
          return preview(
            ctx,
            record.id,
            { ...(record.data as Copy), acknowledgement: undefined },
            !!record.messageId,
          );
        },
      },
      preview: {
        access: management,
        options: [recordId],
        run: async (ctx) => {
          const record = await lookup(ctx, str(ctx.i, "id"), ["rules"]);
          return ctx.i.editReply(
            renderCopy({
              ...(record.data as Copy),
              acknowledgement: undefined,
            }),
          );
        },
      },
      delete: {
        access: management,
        options: [recordId],
        run: (ctx) => remove(ctx, "rules"),
      },
    },
  ),
  command(
    "schedule",
    "Management",
    "Manage persistent announcement schedules",
    {
      create: {
        access: management,
        options: [...scheduleOptions, opt("draft"), destination],
        run: (ctx) => schedule(ctx),
      },
      list: {
        access: management,
        run: async ({ i }) => {
          const rows = await db.scheduledMessage.findMany({
            where: { guildId: i.guildId, kind: "announcement" },
            orderBy: { dueAt: "desc" },
            take: 10,
          });
          return respond(
            i,
            "Announcement schedules",
            rows.length
              ? rows.map(
                  (row) =>
                    row.id + " · " + row.state + " · " + stamp(row.dueAt),
                )
              : ["No scheduled announcements."],
          );
        },
      },
      edit: {
        access: management,
        options: [
          recordId,
          ...scheduleOptions,
          opt("draft", "string", false, 50),
          destination,
        ],
        run: (ctx) => schedule(ctx, true),
      },
      preview: {
        access: management,
        options: [recordId],
        run: async ({ i }) => {
          const row = await db.scheduledMessage.findFirst({
            where: {
              id: str(i, "id"),
              guildId: i.guildId,
              kind: "announcement",
            },
          });
          if (!row) throw new UserError("Schedule not found.");
          const rendered = renderCopy({
            ...(row.data as Copy),
            everyone: false,
            role: undefined,
            acknowledgement: undefined,
          });
          if ("content" in rendered)
            return respond(i, "Scheduled message preview", [rendered.content]);
          return i.editReply(rendered);
        },
      },
      cancel: {
        access: management,
        options: [recordId],
        run: async ({ i }) => {
          const result = await db.scheduledMessage.updateMany({
            where: {
              id: str(i, "id"),
              guildId: i.guildId,
              kind: "announcement",
              state: "pending",
            },
            data: { state: "cancelled" },
          });
          if (!result.count) throw new UserError("Pending schedule not found.");
          return respond(i, "Schedule cancelled");
        },
      },
    },
  ),
];

export async function publishingComponent(
  ctx: Context,
  action: string,
  id: string,
  owner?: string,
) {
  const { i, actor, config } = ctx;
  if (action === "ack" && i.isButton()) {
    const record = await lookup(ctx, id, ["rules"]);
    if (!(record.data as Copy).acknowledgement || !record.messageId)
      throw new UserError("This acknowledgement is unavailable.");
    if (config.memberRole)
      await actor.roles.add(
        requireSelfRole(await i.guild.roles.fetch(config.memberRole), config),
      );
    const key = { guildId: i.guildId, ruleId: id, userId: actor.id };
    await db.ruleAcknowledgement.upsert({
      where: { guildId_ruleId_userId: key },
      create: key,
      update: {},
    });
    return respond(i, "Rules acknowledged");
  }
  requireAccess(actor, config, management);
  if (action === "update" && i.isModalSubmit()) {
    const editor = await lookup(ctx, id, ["update-editor"]);
    if (
      editor.authorId !== actor.id ||
      Date.now() - editor.createdAt.getTime() > 900000
    )
      throw new UserError("Open a fresh update editor.");
    const { editId, publishAt, ...base } = editor.data as Copy & {
      editId: string | null;
      publishAt: string | null;
    };
    const field = (name: string) => i.fields.getTextInputValue(name).trim();
    const data: Copy = {
      ...base,
      update: true,
      title: field("title"),
      roblox: field("roblox"),
      body: field("changelog")
        .split(/^---$/m)
        .map(
          (s) =>
            "**Changelog**\n\x60\x60\x60diff\n" +
            s.trim().replace(/\x60\x60\x60/g, "") +
            "\n\x60\x60\x60",
        )
        .join("\n---\n"),
      ...(field("download") ? { download: https(field("download")) } : {}),
      ...(field("banner") ? { banner: https(field("banner")) } : {}),
    };
    if (!data.title || !field("changelog"))
      throw new UserError("Enter a title and changelog.");
    const row = await db.announcement.update({
      where: { id },
      data: { kind: "update", data: { ...data, editId, publishAt } },
    });
    return preview(ctx, row.id, data, !!editId);
  }
  if (!i.isButton()) return;
  if (action === "cancel") return i.update(panel("Draft saved", [id]));
  if (action === "delete") {
    if (owner !== actor.id)
      throw new UserError("Only the requester can confirm deletion.");
    const row = await lookup(ctx, id, ["bot", "rules"]);
    await i.deferUpdate();
    if (row.messageId) {
      const channel = await textChannel(i.guild, row.channelId);
      const message = await channel.messages.fetch(row.messageId);
      if (message.author.id !== i.client.user.id)
        throw new UserError("FSB can only delete its own messages.");
      await message.delete();
    }
    await db.announcement.delete({ where: { id } });
    await audit(i.guild, "Announcement deleted", actor.id, id);
    return i.editReply(panel("Message deleted", []));
  }
  if (action === "send") {
    const record = await lookup(ctx, id, ["update", "rules", "bot"]);
    const data = record.data as Copy & {
      editId?: string | null;
      publishAt?: string | null;
    };
    if (data.everyone && !canMentionEveryone(actor, config))
      throw new UserError("You are not authorized to notify everyone.");
    if (data.role)
      requireSelfRole(await i.guild.roles.fetch(data.role), config);
    await i.deferUpdate();
    if (data.publishAt) {
      const dueAt = parseDate(data.publishAt);
      if (dueAt <= new Date())
        throw new UserError("The scheduled time has passed.");
      await db.scheduledMessage.upsert({
        where: { id },
        create: {
          id,
          guildId: i.guildId,
          channelId: record.channelId,
          authorId: actor.id,
          kind: "announcement",
          data,
          dueAt,
        },
        update: {},
      });
      await audit(i.guild, "Update scheduled", actor.id, id);
      return i.editReply(panel("Update scheduled", [id, stamp(dueAt)]));
    }
    const target = data.editId
      ? await lookup(ctx, data.editId, ["update"])
      : record;
    const channel = await textChannel(i.guild, target.channelId);
    if (data.acknowledgement) data.acknowledgement = target.id;
    const payload = renderCopy({
      ...data,
      everyone: target.messageId ? false : data.everyone,
      role: target.messageId ? undefined : data.role,
    });
    if (target.messageId) {
      const existing = await channel.messages.fetch(target.messageId);
      if (existing.author.id !== i.client.user.id)
        throw new UserError("FSB can only edit its own messages.");
      if (
        existing.flags.has(MessageFlags.IsComponentsV2) &&
        "content" in payload
      )
        throw new UserError(
          "Discord requires Components V2 for edits to this message.",
        );
    }
    const message = target.messageId
      ? await channel.messages.edit(target.messageId, payload)
      : await publish(channel, payload, target.id);
    await db.announcement.update({
      where: { id: target.id },
      data: {
        data: { ...data, editId: null, publishAt: null },
        messageId: message.id,
      },
    });
    if (target.id !== id) await db.announcement.delete({ where: { id } });
    await audit(
      i.guild,
      target.messageId ? "Announcement edited" : "Announcement published",
      actor.id,
      target.id,
    );
    return i.editReply(panel("Announcement saved", [target.id, message.url]));
  }
}
