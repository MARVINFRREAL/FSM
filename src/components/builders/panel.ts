import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
  SeparatorBuilder,
  StringSelectMenuBuilder,
  TextDisplayBuilder,
  SectionBuilder,
  ThumbnailBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
} from "discord.js";

import { readFileSync } from "node:fs";
import { AttachmentBuilder } from "discord.js";

const updateBanner = readFileSync(
  new URL("../../../../assets/banners/update.png", import.meta.url),
);
export function withUpdateBanner<T>(payload: T) {
  return {
    ...payload,
    files: [new AttachmentBuilder(updateBanner, { name: "fsb-update.png" })],
  };
}
export const defaultUpdateBanner = "attachment://fsb-update.png";
export class UserError extends Error {}
export function https(value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new UserError("Enter a valid HTTPS URL.");
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.href.length > 512
  ) {
    throw new UserError(
      "Enter an HTTPS URL without credentials, up to 512 characters.",
    );
  }
  return url.href;
}
type Row =
  ActionRowBuilder<ButtonBuilder> | ActionRowBuilder<StringSelectMenuBuilder>;
export function panel(
  title: string,
  sections: string[],
  options: {
    rows?: Row[];
    banner?: string;
    thumbnail?: string;
    bannerLast?: boolean;
    accent?: number;
    roles?: string[];
    everyone?: boolean;
  } = {},
) {
  const heading = new TextDisplayBuilder().setContent(
    "## " + title.slice(0, 220),
  );
  const container = new ContainerBuilder();
  container.setAccentColor(options.accent ?? 0x8bcaff);
  if (options.roles?.length || options.everyone) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        [
          ...(options.everyone ? ["@everyone"] : []),
          ...(options.roles ?? []).map((id) => "<@&" + id + ">"),
        ].join(" "),
      ),
    );
  }
  const gallery = options.banner
    ? new MediaGalleryBuilder().addItems(
        new MediaGalleryItemBuilder().setURL(
          options.banner === defaultUpdateBanner
            ? defaultUpdateBanner
            : https(options.banner),
        ),
      )
    : null;
  if (gallery && !options.bannerLast)
    container.addMediaGalleryComponents(gallery);
  if (options.thumbnail)
    container.addSectionComponents(
      new SectionBuilder()
        .addTextDisplayComponents(heading)
        .setThumbnailAccessory(
          new ThumbnailBuilder().setURL(https(options.thumbnail)),
        ),
    );
  else container.addTextDisplayComponents(heading);
  let remaining = 3500 - Math.min(title.length, 220);
  for (const [index, section] of sections
    .filter(Boolean)
    .slice(0, 8)
    .entries()) {
    if (remaining <= 0) break;
    if (index > 0) container.addSeparatorComponents(new SeparatorBuilder());
    const content = section.slice(0, remaining);
    remaining -= content.length;
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(content),
    );
  }
  for (const row of (options.rows ?? []).slice(0, 3)) {
    if (row.components[0] instanceof ButtonBuilder)
      container.addActionRowComponents(row as ActionRowBuilder<ButtonBuilder>);
    else
      container.addActionRowComponents(
        row as ActionRowBuilder<StringSelectMenuBuilder>,
      );
  }
  if (gallery && options.bannerLast)
    container
      .addSeparatorComponents(new SeparatorBuilder())
      .addMediaGalleryComponents(gallery);
  return {
    flags: MessageFlags.IsComponentsV2 as MessageFlags.IsComponentsV2,
    components: [container],
    allowedMentions: {
      parse: options.everyone ? ["everyone" as const] : [],
      roles: options.roles ?? [],
    },
  };
}
export function buttons(...items: ButtonBuilder[]) {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(items);
}
export function button(
  id: string,
  label: string,
  style:
    | ButtonStyle.Primary
    | ButtonStyle.Secondary
    | ButtonStyle.Danger
    | ButtonStyle.Success = ButtonStyle.Secondary,
) {
  return new ButtonBuilder().setCustomId(id).setStyle(style).setLabel(label);
}
export function link(label: string, url: string) {
  return new ButtonBuilder()
    .setStyle(ButtonStyle.Link)
    .setLabel(label)
    .setURL(https(url));
}
export function select(
  id: string,
  choices: Array<{ label: string; value: string }>,
  max = 1,
  min = 1,
) {
  return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(id)
      .setMinValues(min)
      .setMaxValues(max)
      .addOptions(choices),
  );
}
export function modal(
  id: string,
  title: string,
  fields: Array<{
    id: string;
    label: string;
    max: number;
    paragraph?: boolean;
    optional?: boolean;
    value?: string;
  }>,
) {
  return new ModalBuilder()
    .setCustomId(id)
    .setTitle(title)
    .addComponents(
      fields.map((field) => {
        const input = new TextInputBuilder()
          .setCustomId(field.id)
          .setLabel(field.label)
          .setMaxLength(field.max)
          .setRequired(!field.optional)
          .setStyle(
            field.paragraph ? TextInputStyle.Paragraph : TextInputStyle.Short,
          );
        if (field.value) input.setValue(field.value);
        return new ActionRowBuilder<TextInputBuilder>().addComponents(input);
      }),
    );
}
export function stamp(date: Date, style = "F") {
  return "<t:" + Math.floor(date.getTime() / 1000) + ":" + style + ">";
}
export function escapeHtml(value: string) {
  return value.replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!,
  );
}
