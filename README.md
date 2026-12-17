# FSB

FSB is a Discord management bot built with TypeScript, discord.js v14, SQLite, and Prisma. It uses Discord Components V2 for public panels and private replies. Servers have separate settings and records.

## Run locally

You need Node.js 24.17 or newer and a Discord application with a bot user. Keep the Discord token in your local environment or deployment secret store.

1. In the Discord Developer Portal, enable **Server Members Intent** and **Message Content Intent**. The member intent supports membership statistics and booster events. Message Content supports spam and word filters and ticket transcripts.
2. Install the app into a server you manage with the `bot` and `applications.commands` scopes. Grant View Channels, Send Messages, Read Message History, and Attach Files. Grant Manage Channels and Manage Roles for tickets and role features, and the applicable moderation permissions for actions you plan to use. Grant Mention Everyone only if approved announcements require it. Put FSB’s role above the ordinary and staff roles it must manage and below roles it should never control.
3. Copy [.env.example](.env.example) to `.env`. Set `DISCORD_TOKEN` and `DISCORD_CLIENT_ID`. These are the only required values.
4. Optionally set `DISCORD_TEST_GUILD` to register commands in one test server. Clear it to register global commands. FSB registers the commands on startup and replaces the command definitions in the selected scope. Use a dedicated FSB Discord application.
5. Run the following from the repository root.

```sh
npm ci
npm start
```

## Docker Compose

Docker is optional. The same two Discord values work with a single bot container.

```sh
docker compose up -d --build
docker compose logs -f bot
```

FSB creates `data/fsb.sqlite` on startup and applies pending schema migrations automatically. Keep the `data` directory on persistent storage and back it up with the bot stopped. The Docker configuration mounts a persistent volume. Run one bot process per data directory. Set `FSB_DATA_DIR` only if your host requires a different writable directory. `GET /healthz` returns 200 when Discord and the local database are ready.

## Configure a Discord server

- Run `/setup` as the server owner or a Discord administrator. Use `/config view` to download the settings list and `/config edit` to change individual values. Role, channel, and category settings accept Discord IDs. A blank value clears a setting. Changes to staff authority roles and `massMentionRole` require an administrator.
- Set up private text channels for `logsChannel`, `moderationChannel`, `ticketLogsChannel`, and `reviewChannel`. Grant access to the appropriate reviewers using Discord channel permissions. FSB checks that the default role cannot view configured private destinations.
- Use `/ticket setup` to assign the support category and an optional separate category for staff reports. Publish the support panel with `/ticket panel`. For category-specific routing, set `ticketCategoryMap` or `ticketRoleMap` to entries like `Bug Reports=DISCORD_ID;Account Support=DISCORD_ID`. Management retains access. Staff reports default to management access.
- Use `/roblox configure` to choose a channel and monitored platforms. Set `WindowsRole`, `MacRole`, `AndroidRole`, and `iOSRole` to ordinary assignable roles. Members opt in with `/roblox subscribe`. `ROBLOX_POLL_SECONDS` controls the minimum interval, with a 30-second lower bound and a 180-second default. The initial observation establishes the baseline. The monitor uses WEAO’s live-version endpoint and official Roblox installation and store links. [WEAO Roblox versions](https://docs.weao.xyz/weao-api-reference/roblox-versions)
- Set `branding` and `banner` for shared branding. The repo includes an original FSB UPDATE banner for update and Roblox announcements. A configured HTTPS banner overrides it. Bot messages can include a Discord upload up to 2 MB, which FSB stores with the draft or schedule for later delivery. To use a different image, set its public HTTPS URL. Program banners appear below the program copy and action button.
- Use `/welcome setup` and `/welcome enable` to start sending welcome messages. Supported placeholders are `{server.name}`, `{server.memberCount}`, `{user.mention}`, `{user.name}`, and `{user.joinedAt}`. Set `rulesLink`, `supportLink`, and `announcementLink` for quick links. When `rulesChannel` is configured, members receive the configured member role through the rules acknowledgement flow.
- Set `timezone` to an IANA name such as `America/Edmonton`. Dates accept ISO 8601 with an explicit offset, or local time when a server time zone is set. Recurring schedules use elapsed minutes and skip missed repetitions after downtime.
- Use `/automod configure` for message and mention thresholds, invite filtering, and word filters. Configure comma-separated `blockedHosts`, `automodExemptRoles`, and `automodExemptChannels` with `/config edit`. AutoMod removes matching content when permitted and can apply a temporary timeout after repeated incidents. Rapid joins and new accounts generate private moderation alerts. Set `automodRaidTimeoutMinutes` to enable a reversible timeout for recently created accounts that join during a burst.
- Configure `retentionDays` for audit history and `transcriptDays` for closed ticket channel and note retention. `logMessageEvents=false` disables message-event audit entries. `logMemberIds=false` reduces identifiers in automatic event logs. Message event logs use metadata. Ticket transcripts contain the ticket’s conversation and are available as private downloads to staff authorized for that ticket.

## Features and operations

| Area              | Commands and behavior                                                                                                                                                                                                                                    |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Publishing        | `/update` opens an editor with preview and publish controls. Keep the draft to save its ID, then use `/update id:<id>` to reopen it. `/bot`, `/rules`, and `/schedule` manage authored messages, acknowledgements, scheduled sends, and published edits. |
| Tickets and staff | `/ticket` manages creation, assignment, participant access, priority, notes, transcripts, closure, reopening, ratings, search, and statistics. `/staff` manages staff roles, profiles, availability, applications, and activity.                         |
| Moderation        | Slash commands cover bans, kicks, timeouts, warnings, purge, channel controls, nicknames, roles, and reports. Use `/case` for private case history.                                                                                                      |
| Community         | `/booster`, `/creator`, and `/reseller` publish configurable programs. `/suggest`, `/poll`, `/giveaway`, and `/roles` provide community panels. Required giveaway roles are checked again when winners are drawn.                                        |
| Analytics         | `/stats` creates persistent voice counters. `/analytics` provides period summaries and JSON export.                                                                                                                                                      |
| Utilities         | `/help` shows command categories available to the invoking member. Other utilities include server and user info, avatars, timestamps, reminders, and temporary AFK status.                                                                               |

Use a private test server for the first live Discord run. Confirm that ordinary members cannot view ticket notes or review channels, that staff can access only their intended ticket categories, and that a rule acknowledgement or self-role cannot grant a privileged role. Exercise announcement previews with notifications disabled first. Recheck permissions after any role hierarchy changes.

Discord applies a short deduplication window to message nonces. FSB stores delivery receipts and recovers pending scheduled jobs on restart. A database or network failure after Discord accepted a send can still require manual reconciliation if recovery occurs after that window.

## Verification

```sh
npm run generate
npm run lint
npm test
```

`npm test` creates its own temporary SQLite database. It covers guild settings, simultaneous ticket creation, claim and closure, WEAO version deduplication, and retrying an expired scheduling lease with a local Discord test double.

Run `npm run format` to apply Prettier. The application entry point is `src/index.ts`, `src/register.ts` contains command registration, and the SQL migration is under [prisma/migrations](prisma/migrations).
