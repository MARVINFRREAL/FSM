import { test } from "node:test";
import assert from "node:assert/strict";
import { MessageFlags, PermissionFlagsBits } from "discord.js";
import type { GuildMember } from "discord.js";
import {
  button,
  buttons,
  escapeHtml,
  https,
  panel,
  select,
  UserError,
} from "../src/components/builders/panel.js";
import { serialize } from "../src/handlers/types.js";
import { commands } from "../src/handlers/registry.js";
import {
  can,
  canMentionEveryone,
  requireTarget,
} from "../src/permissions/index.js";
import { parseVersions } from "../src/services/roblox/index.js";
import {
  nonce,
  parseDate,
  recurringDue,
} from "../src/services/scheduling/index.js";
import { renderCopy } from "../src/commands/management/publishing.js";
import { draw } from "../src/commands/community/engagement.js";

function mockMember(
  id: string,
  rank: number,
  roles: string[] = [],
  permissions: bigint[] = [],
): GuildMember {
  return {
    id,
    guild: { ownerId: "owner" },
    client: { user: { id: "bot" } },
    manageable: true,
    permissions: { has: (flag: bigint) => permissions.includes(flag) },
    roles: {
      cache: new Map(roles.map((id) => [id, {}])),
      highest: {
        position: rank,
        comparePositionTo: (other: { position: number }) =>
          rank - other.position,
      },
    },
  } as unknown as GuildMember;
}
test("guild roles grant only the configured access tier and mass mentions require explicit authority", () => {
  const config = {
    managementRole: "management",
    staffRole: "staff",
    massMentionRole: "approved",
  };
  assert(can(mockMember("owner", 100), config, "admin"));
  assert(can(mockMember("a", 10, ["staff"]), config, "staff"));
  assert(!can(mockMember("a", 10, ["staff"]), config, "management"));
  assert(!can(mockMember("b", 12, ["management"]), config, "admin"));
  assert(
    !canMentionEveryone(
      mockMember(
        "b",
        12,
        ["management"],
        [PermissionFlagsBits.MentionEveryone],
      ),
      config,
    ),
  );
  assert(
    canMentionEveryone(
      mockMember(
        "b",
        12,
        ["management", "approved"],
        [PermissionFlagsBits.MentionEveryone],
      ),
      config,
    ),
  );
});
test("moderation checks role rank and protects management, the owner, and the bot", () => {
  const mod = mockMember("mod", 10);
  assert.doesNotThrow(() => requireTarget(mod, mockMember("member", 1), {}));
  for (const target of [
    mockMember("owner", 1),
    mockMember("bot", 1),
    mockMember("member", 10),
    mockMember("mgr", 2, ["management"]),
  ])
    assert.throws(
      () => requireTarget(mod, target, { managementRole: "management" }),
      UserError,
    );
});
test("all commands serialize with unique names and required options first", () => {
  const records = commands.map(serialize);
  assert(records.length > 40 && records.length <= 100);
  assert.equal(new Set(records.map((r) => r.name)).size, records.length);
  for (const record of records) {
    assert(record.options!.length <= 25);
    for (const sub of record.options!) {
      if (!("options" in sub) || !sub.options) continue;
      assert(sub.options.length <= 25);
      let optional = false;
      for (const option of sub.options) {
        if (!("required" in option) || !option.required) optional = true;
        else assert(!optional, "Required option after an optional one");
      }
    }
  }
});
test("maximum panel serializes below Discord’s 40 nested component limit", () => {
  const row = buttons(
    ...Array.from({ length: 5 }, (_, n) => button("test:" + n, "Button " + n)),
  );
  const payload = panel(
    "Long panel",
    Array.from({ length: 25 }, () => "x".repeat(250)),
    {
      banner: "https://example.org/banner.png",
      thumbnail: "https://example.org/thumbnail.png",
      everyone: true,
      rows: [
        row,
        row,
        select(
          "test:select",
          Array.from({ length: 25 }, (_, n) => ({
            label: "Option " + n,
            value: String(n),
          })),
        ),
      ],
    },
  );
  const serialized = payload.components.map((c) => c.toJSON());
  function count(value: unknown): number {
    if (!value || typeof value !== "object") return 0;
    if (Array.isArray(value))
      return value.reduce((sum, part) => sum + count(part), 0);
    return (
      ("type" in value ? 1 : 0) +
      Object.values(value).reduce((sum, part) => sum + count(part), 0)
    );
  }
  assert.equal(payload.flags, MessageFlags.IsComponentsV2);
  assert(count(serialized) <= 40);
  assert.equal(panel("FSB", []).components[0].toJSON().accent_color, 0x8bcaff);
  assert.deepEqual(panel("Mentions", ["@everyone"]).allowedMentions.parse, []);
});
test("update publication includes the default image attachment and keeps mentions opt-in", () => {
  const payload = renderCopy({
    title: "FSB v1",
    body: "Release notes",
    update: true,
    download: "https://example.org",
  });
  assert("components" in payload && payload.components.length === 1);
  assert(
    "files" in payload &&
      Array.isArray(payload.files) &&
      payload.files.length === 1,
  );
  assert.match(
    JSON.stringify(payload.components[0].toJSON()),
    /attachment:\/\/fsb-update.png/,
  );
  assert.deepEqual(payload.allowedMentions.parse, []);
});
test("bot message publication attaches a stored Discord upload", () => {
  const payload = renderCopy({
    title: "Team update",
    body: "Attached report",
    upload: {
      name: "report.txt",
      bytes: Buffer.from("report").toString("base64"),
    },
  });
  assert("components" in payload);
  assert(
    "files" in payload &&
      Array.isArray(payload.files) &&
      payload.files.length === 1,
  );
  assert.match(
    JSON.stringify(payload.components[0].toJSON()),
    /attachment:\/\/report.txt/,
  );
});
test("WEAO current-version payloads accept only documented platform fields", () => {
  assert.deepEqual(
    parseVersions({
      Windows: "version-31fc142272764f02",
      Mac: "version-3360cc788ced462d",
      Android: "2.690.721",
      iOS: "2.690.841",
      Other: "3.4",
    }).map((row) => row.platform),
    ["Windows", "Mac", "Android", "iOS"],
  );
  assert.throws(() => parseVersions({ Windows: "invalid" }));
});
test("date parsing and recurrence preserve the original schedule across downtime", () => {
  const due = parseDate("2027-01-15T17:30-07:00");
  assert.equal(due.toISOString(), "2027-01-16T00:30:00.000Z");
  assert.equal(
    recurringDue(due, 30, new Date("2027-01-16T01:44:00Z")).toISOString(),
    "2027-01-16T02:00:00.000Z",
  );
  assert.throws(() => parseDate("tomorrow"), UserError);
  assert.throws(() => parseDate("2027-02-30T00:00Z"), UserError);
  assert.equal(
    parseDate("2027-01-15T17:30", "America/Edmonton").toISOString(),
    due.toISOString(),
  );
  assert.equal(nonce("schedule:release"), nonce("schedule:release"));
  assert.notEqual(nonce("schedule:release"), nonce("schedule:next-release"));
});
test("HTML output escapes untrusted text and links restrict their scheme", () => {
  assert.equal(
    escapeHtml('<img src="x">&'),
    "&lt;img src=&quot;x&quot;&gt;&amp;",
  );
  for (const value of [
    "bad",
    "javascript:alert(1)",
    "https://name:pass@example.com",
    "file:///C:/temp",
  ])
    assert.throws(() => https(value), UserError);
});
test("giveaway draws unique winners from the eligible entries", () => {
  const winners = draw(["a", "a", "b", "c"], 4);
  assert.equal(new Set(winners).size, 3);
  assert.deepEqual(winners.slice().sort(), ["a", "b", "c"]);
});
