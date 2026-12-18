# Flux FSM

Small Discord server bot (discord.js only). Commands:

- `/status-panel [channel]` - posts the Flux service status.
- `/welcome channel|message|toggle|test` - welcome message with `{user}`, `{server}`, `{count}`.
- `/mod ban|kick|timeout` - basic moderation.
- `/ticket setup|panel` - private ticket channels with a close/delete flow.
- `/verify panel|redeem` - links a Discord account (no key needed) and adds key time later.

Env: `FSM_TOKEN`, optional `DISCORD_TEST_GUILD`, `FLUX_SITE_URL`, `FLUX_API_URL`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` (for /verify).
Settings are stored in `data/settings.json`.

Start: `node src/index.js`
