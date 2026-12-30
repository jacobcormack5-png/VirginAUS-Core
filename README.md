# Virgin Australia Core

## Railway variables

Use .env.example as the reference. Preserve your bot token. VCREW_USE_ENV_IDS=true enables the supplied server, role and destination overrides. Unset it to use the bundled Virgin Australia defaults. A blank setting falls back to the individual default. Only enable overrides after checking every existing Discord ID on the service. COMMAND_GUILD_IDS adds extra servers to the four named guilds. Additional ADMIN_ROLE_IDS grant bot administration only, and STAFF_ROLE_IDS provides additional verified Workforce roles. Portal management always requires MANAGEMENT_ROLE_ID. VERIFIED_ROLE_ID is a fallback for VERIFIED_MEMBER_ROLE_ID. DEPARTMENT_ROLE_IDS is Ground, Cabin, Flight in order. FLIGHT_BOARD_CHANNEL_ID receives the schedule. FLIGHT_OPERATIONS_CHANNEL_ID receives passenger updates and defaults to the flight board. LOA_CHANNEL_ID receives absence requests. Keep management logs private.

## Connect VCrew

Run one always-on Node 20+ web service from this repository. Use `npm ci`, `npm run build`, then `npm start`. The bot logs in through Discord's gateway. There is no Vercel cron job.

1. Set `DISCORD_TOKEN` for the Virgin Australia Core application. Core reads the application ID after login. `DISCORD_CLIENT_ID` is an optional override. The host supplies `PORT`. Use a permanent disk for `VCREW_DATA_FILE` (e.g. `/var/data/vcrew.json`) and `DATA_FILE` (e.g. `/var/data/store.json`). Keep these files outside the checkout. Run only one instance against them.
2. Generate a random server credential, e.g. `openssl rand -hex 32`. Set the same `VCREW_CORE_SECRET` on Core and VCrew's production Vercel environment. Set `VCREW_CORE_URL` on Vercel to this bot's public HTTPS origin. Redeploy both services. Do not expose either server setting in public JS or supply the bot token to VCrew.
3. Install the app with bot and applications.commands in Main, Workforce, Operations and Commercial. IDs, channels and roles are strings in src/virgin.ts. Ensure the previous bot's environment overrides and guild registrations are reviewed before release. The client needs permission to read Workforce members, view and send in the configured text channels, attach files and create external scheduled events in Main. Give permission to mention the absence review role there or make it mentionable. Restrict case and absence logs to authorised staff.
4. Open the portal, sign in with a Workforce crew Discord account and check Management → Crew directory. Core matches the verified Discord ID, refreshes the Workforce display name and departments, and requires Ground, Cabin, Flight, Verified, Management or a configured staff role. VCrew calls the read-only access action for registration and session checks. Suspended takes precedence. Registration is idempotent. Management actions are checked again in Core. New case records generate logs only; use the existing staff commands separately for actual Discord moderation.
5. Test with a private staging guild and test channel overrides before publishing real operations. Run `npm test` for the simulated delivery, timing, permissions and persistence tests. POST /api/vcrew requires the shared server credential. The old Supabase claims bridge is opt-in via VCREW_LEGACY_SUPABASE_URL. Leave that unset for VCrew.

## Flights

Create a flight in VCrew → Management → Flight schedule. Enter a UTC date and HH:MM, gate, route and 737 variant. The bot logs creation, creates the external event in Main and sends the linked itinerary. Assign a linked member the Host duty or use a Workforce manager.

Run `/flight_host flight:VA520 departure:23:55 game:https://www.roblox.com/games/123` with the actual HTTPS game link. Enter the scheduled UTC departure. Use the optional UTC date YYYY-MM-DD if more than one future service matches. Repeating the command cannot start a second host.

Core posts in the itinerary channel. Check-in opens at T−15 minutes (immediately if already within that window). At T it closes check-in with the first supplied PNG, then posts departure with the second PNG. Arrival posts at T+15 minutes. The queue persists across restarts, retries failed posts and skips expired passenger notices. The five-second polling interval and Discord rate limits can delay delivery. Keep the service awake.

## Other operations

Crew allocations, new absence requests and disciplinary actions have separate destinations. The absence alert mentions only the configured reviewer role. The Discord notice contains no absence reason. Vacancy and applicant reviews share the Vacancies area in VCrew. Keep the workspace file private since it contains staff submissions and disciplinary records. The bot stores portal records separately from its pre-existing command history.
