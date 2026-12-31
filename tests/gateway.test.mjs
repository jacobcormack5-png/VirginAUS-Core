import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { startVCrew } from "../dist/vcrew.js";
import { virgin } from "../dist/virgin.js";

test("Portal bridge validates credentials and Workforce permissions and delivers to the right channels", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "virgin-core-"));
  process.env.VCREW_CORE_SECRET = randomBytes(32).toString("hex");
  process.env.VCREW_DATA_FILE = join(dir, "operations.json");
  const sent = [];
  const direct = [];
  const deleted = [];
  let present = true;
  const roles = new Set();
  const ids = { id: "123456789123456789", name: "Test staff" };
  const client = {
    isReady: () => true,
    once: () => {},
    user: { id: "bot" },
    rest: {
      delete: async (path) => deleted.push(path),
      get: async (path) => {
        assert.equal(path, "/guilds/" + virgin.guilds.workforce + "/members/" + ids.id);
        if (!present) throw Object.assign(new Error("Unknown Member"), { code: 10007 });
        return { roles: [...roles], nick: ids.name };
      },
    },
    guilds: {
      fetch: async (guild) => {
        assert.equal(guild, virgin.guilds.main);
        return {
          scheduledEvents: {
            fetch: async () => [],
            create: async (event) => {
              assert.match(event.name, /VA520/);
              return { id: "999" };
            },
          },
        };
      },
    },
    users: { send: async (to, data) => direct.push({ to, ...data }) },
    channels: {
      fetch: async (id) => ({ isSendable: () => true, send: async (data) => sent.push({ id, ...data }) }),
    },
  };
  const bridge = startVCrew(client);
  const server = createServer(bridge.endpoint);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    server.close();
    await rm(dir, { recursive: true, force: true });
  });
  const call = async (action, fields = {}, secret = process.env.VCREW_CORE_SECRET) => {
    const res = await fetch("http://127.0.0.1:" + server.address().port + "/api/vcrew", {
      method: "POST",
      headers: { authorization: "Bearer " + secret },
      body: JSON.stringify({ action, fields, discordId: ids.id, manager: true }),
    });
    const data=await res.json()
    return { status: res.status, data };
  };
  assert.equal((await call("access", {}, "incorrect")).status, 401);
  roles.add(virgin.guilds.workforce); // @everyone
  assert.equal((await call("access")).status, 403);
  for (const role of [virgin.roles.ground, virgin.roles.cabin, virgin.roles.flight, virgin.roles.verified, virgin.roles.management]) {
    roles.add(role);
    assert.deepEqual(await call("access"), { status: 200, data: { allowed: true } });
    roles.delete(role);
  }
  assert.equal((await call("view")).status, 403);
  roles.add(virgin.roles.management);
  present = false;
  assert.equal((await call("access")).status, 403);
  assert.equal((await call("view")).status, 403);
  present = true;
  assert.equal((await call("view", {}, "incorrect")).status, 401);
  assert.equal((await call("view")).data.crew[0].name, ids.name);
  assert.equal((await call("view")).data.crew.length, 1);
  roles.add(virgin.roles.suspended);
  roles.add(virgin.roles.verified);
  roles.add(virgin.roles.flight);
  assert.equal((await call("schedule")).status, 403);
  roles.delete(virgin.roles.flight);
  roles.delete(virgin.roles.verified);
  assert.equal((await call("access")).status, 403);
  assert.equal((await call("view")).status, 403);
  roles.delete(virgin.roles.suspended);
  roles.delete(virgin.roles.management);
  // Verified alone grants ordinary portal access, even on a first visit.
  roles.add(virgin.roles.verified);
  assert.equal((await call("access")).status, 200);
  const verified = await call("view");
  assert.equal(verified.status, 200);
  assert.equal(verified.data.manager, false);
  assert.equal(verified.data.crew[0].role, "Verified crew");
  assert.equal((await call("notice", { title: "Test", body: "Test", audience: "crew" })).status, 400);
  roles.add(virgin.roles.suspended);
  assert.equal((await call("view")).status, 403);
  roles.delete(virgin.roles.suspended);
  roles.delete(virgin.roles.verified);
  assert.equal((await call("view")).status, 403);
  roles.add(virgin.roles.verified);
  assert.equal((await call("view")).status, 200);
  roles.add(virgin.roles.management);
  const start = new Date(Date.now() + 45 * 60000).toISOString();
  const schedule = await call("schedule", {
    code: "520",
    from: "SYD",
    to: "BNE",
    gate: "G2",
    aircraft: "800",
    date: start.slice(0, 10),
    time: start.slice(11, 16),
  });
  assert.equal(schedule.status, 200, JSON.stringify(schedule.data.error));
  const id = schedule.data.flights[0].id;
  assert.equal((await call("allocate", { user: ids.id, role: "Host", id })).status, 200);
  assert.equal(
    (await call("leave", { type: "Other", start: "2099-01-01", end: "2099-01-05", reason: "Private reason" }))
      .status,
    200,
  );
  assert.equal((await call("case", { type: "Infraction", person: ids.id, reason: "Late" })).status, 200);
  for (let tries = 0; tries < 100; tries++) {
    if ((await call("view")).data.pending === 0) break;
    await new Promise((r) => setTimeout(r, 12));
  }
  const ch = virgin.channels;
  assert.deepEqual(new Set(sent.map((m) => m.id)), new Set(Object.values(ch)));
  assert.equal(sent.length, 5);
  assert.equal(direct.length, 1);
  assert.equal(direct[0].to, ids.id);
  const log = sent.find((m) => m.id === ch.discipline);
  assert.equal(log.content, undefined);
  assert.equal(direct[0].content, undefined);
  assert.equal(log.embeds.length, 1);
  assert.deepEqual(direct[0].embeds, log.embeds);
  assert.deepEqual(log.allowedMentions.parse, []);
  assert.deepEqual(direct[0].allowedMentions.parse, []);
  assert.match(sent.find((m) => m.id === ch.itinerary).content, /events\/\d+\/999/);
  assert.deepEqual(sent.find((m) => m.id === ch.absence).allowedMentions.roles, [virgin.roles.review]);
  assert(!sent.find((m) => m.id === ch.absence).content.includes("Private reason"));
  roles.delete(virgin.roles.management);
  assert.equal((await call("cancelFlight", { id })).status, 400);
  assert.equal((await call("view")).data.flights.length, 1);
  roles.add(virgin.roles.management);
  const cancelled = await call("cancelFlight", { id });
  assert.equal(cancelled.status, 200);
  assert.deepEqual(cancelled.data.flights, []);
  for (let tries = 0; tries < 100 && !deleted.length; tries++)
    await new Promise((r) => setTimeout(r, 12));
  assert.deepEqual(deleted, ["/guilds/" + virgin.guilds.main + "/scheduled-events/999"]);
  assert.equal((await call("cancelFlight", { id })).status, 400);
  assert.equal((await call("allocate", { id, user: ids.id, role: "Host" })).status, 400);
});
