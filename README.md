# Emirates Core

A TypeScript Discord operations bot for staff management, flight scheduling, leave requests, and crew allocation.

## Commands

- `/infract` — record an infraction and notify the member by DM
- `/suspend` — set a staff member to suspended, optionally for `12h`, `7d`, or `2w`
- `/terminate` — set a staff member to terminated
- `/verify` — verify a member with an approved department role, grant the verified-member role, and restore active status
- `/promote` — administrator-only promotion to a selected Discord role with a recorded reason and member DM
- `/role` — administrator-only role management with add and remove actions
- `/embed` — administrator-only two-part message with a top image embed and a secondary text embed
- `/create-flight` — schedule a flight and publish a formatted dispatcher claim card
- `/cancel-flight` — cancel a scheduled flight
- `/loa submit` — submit a leave-of-absence request and receive a confirmation DM
- LOA review controls — administrators approve or deny from green/red buttons on the original request; the message is edited and the applicant is notified
- `/personnel-verification` — submit a workforce verification request with Roblox username, Discord member, roleplay name, department, and email
- `/profile` — administrator-only view of verification, status, infraction count, and flight allocations
- `/flights-allocate` — allocate a member into a defined duty slot, then live-update the claimed-flight board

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

Members with a role in `ADMIN_ROLE_IDS` can moderate members, verify users, and review LOAs. Members with `STAFF_ROLE_IDS` can manage and allocate flights. Discord server administrators have full access. LOA submission and profiles are available to everyone in the configured server.

Infractions, suspensions, and terminations are posted to `DISCIPLINE_CHANNEL_ID` and sent to the affected member by DM with the matching status banner when their privacy settings permit it. LOA requests are posted to `LOA_CHANNEL_ID` with the submitted banner. Reviewing an LOA edits that original message to the approved or denied state and sends the applicant the same update by DM.

New flights appear in `FLIGHT_BOARD_CHANNEL_ID`. A dispatcher with a configured staff role can claim the flight, which creates a thread in `FLIGHT_OPERATIONS_CHANNEL_ID` and a scheduled event in `MAIN_GUILD_ID`. Later allocations are posted to that thread with the member and assigned role. The bot needs **Manage Events** in the main server.

The live allocation board groups positions into Supervisory Duties and Departmental Duties. Each role has a fixed capacity, and filled positions replace the open-position placeholders on the original board instead of creating a new board for every allocation.

Commands register in `DISCORD_GUILD_ID`, `MAIN_GUILD_ID`, and each server listed in `COMMAND_GUILD_IDS`. The bot must be invited to every listed server with the `bot` and `applications.commands` scopes. A registration failure for one server is logged without stopping the bot in the other servers.

Suspensions update the configured Discord roles. Terminations update the role in the main Emirates server and attempt to kick the member from every other server shared with the bot. The bot must be invited to those servers with **Kick Members** permission, and its highest role must be above the member being removed. `DISCORD_GUILD_ID` is always treated as the main Emirates server and is excluded from cross-server removal.

## eCrew integration

Set `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` on the bot to enable polling the portal's `bot_outbox`. Set `PORT` and a long random `PORTAL_API_SECRET` on the bot to expose its authenticated `/api/roles` endpoint. In the eCrew deployment, set `EMIRATES_BOT_URL` to the bot's public base URL and `PORTAL_API_SECRET` to the same secret. The bot must be a member of the server identified by `DISCORD_GUILD_ID` so it can fetch crew roles.

The bridge logs `Supabase portal bridge online` after Discord connects. If its credentials are missing, it logs which settings are absent; failed polls log `Supabase bot bridge poll failed`.
