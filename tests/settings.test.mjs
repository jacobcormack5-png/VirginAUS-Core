import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parse } from "dotenv";
import { discordSettings } from "../dist/virgin.js";

test("Railway example matches the Virgin Australia destinations without including credentials", () => {
  const env = parse(readFileSync(".env.example"));
  assert.equal(env.DISCORD_TOKEN, "");
  assert.equal(env.VCREW_CORE_SECRET, "");
  assert.equal(env.VCREW_USE_ENV_IDS, "true");
  assert.deepEqual(discordSettings(env), discordSettings({}));
});

test("Legacy and empty variables leave approved defaults intact until explicitly enabled", () => {
  const previous = discordSettings({});
  const env = {
    DISCORD_GUILD_ID: "111111111111111111",
    LOA_CHANNEL_ID: "222222222222222222",
    STAFF_ROLE_IDS: "333333333333333333",
    MANAGEMENT_ROLE_ID: "444444444444444444",
  };
  assert.deepEqual(discordSettings(env), previous);
  const enabled = { ...env, VCREW_USE_ENV_IDS: "true" };
  const active = discordSettings(enabled);
  assert.equal(active.guilds.workforce, env.DISCORD_GUILD_ID);
  assert.equal(active.channels.absence, env.LOA_CHANNEL_ID);
  assert.equal(active.roles.management, env.MANAGEMENT_ROLE_ID);
  assert(active.staff.has(env.STAFF_ROLE_IDS));
  const board = "111111111111111119";
  assert.equal(discordSettings({ ...enabled, FLIGHT_BOARD_CHANNEL_ID: board }).updates, board);
  assert.equal(
    discordSettings({
      ...enabled,
      FLIGHT_BOARD_CHANNEL_ID: board,
      FLIGHT_OPERATIONS_CHANNEL_ID: env.LOA_CHANNEL_ID,
    }).updates,
    env.LOA_CHANNEL_ID,
  );
  assert.equal(
    discordSettings({ ...enabled, VERIFIED_MEMBER_ROLE_ID: "", VERIFIED_ROLE_ID: board }).roles.verified,
    board,
  );
  assert.throws(() => discordSettings({ ...enabled, DEPARTMENT_ROLE_IDS: "123,456" }), /DEPARTMENT_ROLE_IDS/);
  assert.throws(() => discordSettings({ ...enabled, LOA_CHANNEL_ID: "#absence" }), /LOA_CHANNEL_ID/);
});
