# Emirates Core

A TypeScript Discord operations bot for staff management and E-Crew flight, allocation and absence notifications.

## Commands

- `/infract` — record an infraction and notify the member by DM
- `/suspend` — set a staff member to suspended, optionally for `12h`, `7d`, or `2w`
- `/terminate` — set a staff member to terminated
- `/verify` — verify a member with an approved department role, grant the verified-member role, and restore active status
- `/promote` — administrator-only promotion to a selected Discord role with a recorded reason and member DM
- `/role` — administrator-only role management with add and remove actions
- `/embed` — administrator-only two-part message with a top image embed and a secondary text embed
- `/personnel-verification` — submit a workforce verification request with Roblox username, Discord member, roleplay name, department, and email
- `/profile` — administrator-only view of verification, status, infraction count, and flight allocations

## Setup

1. Install Node.js 20 or later and run `npm install`.
2. Copy `.env.example` to `.env` and fill in the Discord application values.
3. Invite the bot from the Discord Developer Portal with the `bot` and `applications.commands` scopes.
4. Give the bot **Manage Roles**, **Create Public Threads**, **Send Messages in Threads**, and **Kick Members**. Place its role above managed staff roles and members it may remove.
5. Run `npm run dev` for development or `npm run build && npm start` for production.

Commands register to `DISCORD_GUILD_ID` at startup, so updates normally appear immediately. Data is stored atomically in `data/store.json`; set `DATA_FILE` to place it elsewhere. For more than one bot process, replace the file store with a shared database.

The bot runs a Discord server health check at startup and every hour. Set `HEALTH_LOG_CHANNEL_ID` to record status, gateway latency, uptime, connected servers, and member counts in Discord. If omitted, it falls back to `AUDIT_CHANNEL_ID`; checks are always written to the Render console logs.

Set `VERIFICATION_CHANNEL_ID` to a private Human Resources channel before using `/personnel-verification`, because verification requests include applicant email addresses.

## Access model

Members with a role in `ADMIN_ROLE_IDS` can use the administrator commands. Discord server administrators have full access. Flight scheduling, cancellation, claiming, allocations and leave-of-absence submissions and reviews are managed in E-Crew.

Infractions, suspensions, and terminations are posted to `DISCIPLINE_CHANNEL_ID` and sent to the affected member by DM with the matching status banner when their privacy settings permit it. E-Crew absence submissions notify the configured `LOA_CHANNEL_ID`, and the bot sends absence status updates to the applicant by DM.

The flight board (channel `1553207618783420557`) displays schedule announcements only. Flights created through the Crew Portal are claimed in eCrew; the bot watches portal claims to create scheduled events in the main Emirates server. All flight and allocation actions are handled in E-Crew. The bot needs **Manage Events** in the main server.

Commands register in `DISCORD_GUILD_ID`, `MAIN_GUILD_ID`, and each server listed in `COMMAND_GUILD_IDS`. The bot must be invited to every listed server with the `bot` and `applications.commands` scopes. A registration failure for one server is logged without stopping the bot in the other servers.

Suspensions update the configured Discord roles. Terminations update the role in the main Emirates server and attempt to kick the member from every other server shared with the bot. The bot must be invited to those servers with **Kick Members** permission, and its highest role must be above the member being removed. `DISCORD_GUILD_ID` is always treated as the main Emirates server and is excluded from cross-server removal.
