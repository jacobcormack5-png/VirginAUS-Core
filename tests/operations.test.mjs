import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fresh, enrol, changeWorkspace, snapshot, hostFlight, WorkspaceFile } from "../dist/workspace.js";
import {
  announcement,
  itinerary,
  stageTimes,
  disciplineEmbed,
  absenceMessage,
  virgin,
} from "../dist/virgin.js";

const manager = { name: "Manager", id: "100000000000000001", manager: true, role: "Management" };
const crew = { name: "Pilot", id: "100000000000000002", manager: false, role: "Flight crew" };
const base = Date.parse("2030-12-31T23:00:00Z");
const leg = {
  code: "VA520",
  date: "2031-01-01",
  time: "00:05",
  from: "Brisbane",
  to: "Sydney",
  gate: "D1",
  aircraft: "800",
};
const make = () => {
  const db = fresh();
  enrol(db, manager);
  enrol(db, crew);
  return db;
};

test("First login and renames keep a single Discord-linked member and enforce role checks", () => {
  const db = make();
  enrol(db, { ...crew, name: "New name" });
  assert.equal(db.crew.length, 2);
  assert.equal(db.crew[1].name, "New name");
  assert.throws(() => changeWorkspace(db, crew, "schedule", leg, base));
  changeWorkspace(db, manager, "schedule", leg, base);
  const f = db.flights[0];
  assert.throws(() => changeWorkspace(db, crew, "allocate", { id: f.id, role: "Host" }, base));
  changeWorkspace(db, manager, "allocate", { id: f.id, role: "Host", user: crew.id }, base);
  assert.equal(snapshot(db, crew, base).flights[0].role, "Host");
  assert.throws(() =>
    changeWorkspace(db, manager, "allocate", { id: f.id, role: "Host", user: crew.id }, base),
  );
});

test("UTC schedule follows midnight, deduplicates hosts and uses both passenger images", async () => {
  const db = make();
  changeWorkspace(db, manager, "schedule", leg, base);
  const game = "https://www.roblox.com/games/1234";
  assert.throws(() => hostFlight(db, crew, "VA520", "00:05", game, base));
  assert.throws(() => hostFlight(db, manager, "520", "14:05", game, base));
  assert.throws(() => hostFlight(db, manager, "520", "00:05", "file:///test", base));
  const f = hostFlight(db, manager, "VA520", "00:05", game, base);
  assert.throws(() => hostFlight(db, manager, "520", "00:05", game, base));
  assert.deepEqual(
    stageTimes(f.departure).map(([s, t]) => [s, (t - f.departure) / 60000]),
    [
      ["open", -15],
      ["closed", 0],
      ["departed", 0],
      ["arrived", 15],
    ],
  );
  assert.match(announcement(f, "open"), /https:\/\/www.roblox.com/);
  assert.match(announcement(f, "closed"), /Bag drop/i);
  assert.match(announcement(f, "departed"), /departed/i);
  assert.match(announcement(f, "arrived"), /arrived in Sydney/);
  assert.match(itinerary({ ...f, eventId: "123" }), /events\/\d+\/123/);
  for (const name of ["check-in-closed", "departed"]) {
    const bytes = await readFile(new URL("../assets/" + name + ".png", import.meta.url));
    assert.equal(bytes.readUInt32BE(16), 3600);
    assert.equal(bytes.readUInt32BE(20), 567);
  }
});

test("Logs and applications stay private and vacancies retain submissions", () => {
  const db = make();
  changeWorkspace(
    db,
    crew,
    "leave",
    { type: "Other", start: "2031-02-01", end: "2031-02-02", reason: "Away" },
    base,
  );
  assert(absenceMessage.includes(virgin.roles.review));
  assert(!absenceMessage.includes("Away"));
  assert.equal(snapshot(db, { ...crew, id: "999" }, base).leave.length, 0);
  changeWorkspace(
    db,
    manager,
    "case",
    { person: crew.id, type: "Suspension", reason: "Missed check-in" },
    base,
  );
  assert.equal(snapshot(db, crew).cases[0].reason, "Missed check-in");
  assert.deepEqual(snapshot(db, { ...crew, id: "999" }).cases, []);
  assert.throws(() => changeWorkspace(db, crew, "removeCase", { id: db.cases[0].id }, base));
  for (const type of ["Infraction", "Suspension", "Termination"]) {
    const reason = "A".repeat(1600);
    const embed = disciplineEmbed(type, crew.id, reason, db.cases[0].ref);
    assert.equal(embed.title, type);
    assert.equal(embed.color, 0xd71920);
    assert(embed.description.includes("<@" + crew.id + ">"));
    assert(embed.description.includes(reason));
    assert(embed.description.includes("Chief People Officer"));
    assert(embed.description.length <= 4096);
    assert(embed.footer.text.includes(db.cases[0].ref));
  }
  changeWorkspace(db, manager, "job", { title: "Captain", dept: "Flying", description: "Pilot" }, base);
  const job = db.jobs[0].id;
  const answer = {
    job,
    username: "Pilot",
    currentRole: "FO",
    employmentLength: "1 year",
    suitability: "Skills",
    experience: "Training",
  };
  changeWorkspace(db, crew, "apply", answer, base);
  const decision = {
    id: db.applications[0].id,
    kind: "applications",
    status: "Approved",
    decision: "Qualified",
  };
  assert.throws(() => changeWorkspace(db, crew, "review", decision));
  changeWorkspace(db, manager, "review", decision);
  assert.equal(snapshot(db, crew).applications[0].status, "Approved");
  assert.throws(() => changeWorkspace(db, manager, "delete", { id: job }));
});

test("Flight tasks persist across restarts and competing host calls", async () => {
  const dir = await mkdtemp(join(tmpdir(), "vcrew-ci-"));
  try {
    const file = join(dir, "crew.json");
    const db = new WorkspaceFile(file);
    await db.init();
    await db.change((w) => changeWorkspace(w, manager, "schedule", leg, base));
    const res = await Promise.allSettled(
      [1, 2].map(() =>
        db.change((w) => hostFlight(w, manager, "520", "00:05", "https://www.roblox.com/games/123", base)),
      ),
    );
    assert.equal(res.filter((x) => x.status === "fulfilled").length, 1);
    const restored = new WorkspaceFile(file);
    await restored.init();
    assert.equal(restored.read().tasks.length, 6);
    const { id } = restored.read().flights[0];
    await restored.change((w) => changeWorkspace(w, manager, "cancelFlight", { id }, base));
    const reopened = new WorkspaceFile(file);
    await reopened.init();
    assert.deepEqual(reopened.read().flights, []);
    assert.deepEqual(reopened.read().tasks.map((t) => t.kind), ["deleteEvent"]);
    assert.throws(() => hostFlight(reopened.read(), manager, "520", "00:05", "https://www.roblox.com/games/123", base));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("Personal tasks, staff notices and department documents are filtered before transmission", () => {
  const db = fresh();
  const pilot = { ...crew, departments: ["flight"] };
  const other = { ...crew, id: "999", departments: ["cabin"] };
  const update = (who, action, fields) => changeWorkspace(db, who, action, fields, base);
  update(pilot, "todo", { title: "Check roster" });
  const {id} = db.todos[0];
  assert.throws(() => update(other, "deleteTodo", {id}));
  assert.deepEqual(snapshot(db, manager).todos, []);
  update(pilot, "todo", {id, title:"Check gate"});
  update(pilot, "toggleTodo", {id});
  assert.equal(snapshot(db, pilot).todos[0].done, "yes");
  update(pilot, "deleteTodo", {id});
  assert.equal(db.todos.length, 0);

  const notice = { title: "Briefing", body: "Meeting", audience: "management" };
  assert.throws(() => update(pilot, "notice", notice));
  update(manager, "notice", notice);
  assert.deepEqual(snapshot(db, pilot).notices, []);
  update(manager, "notice", { ...notice, id:db.notices[0].id, audience:"crew" });
  assert.equal(snapshot(db, pilot).notices.length, 1);
  update(manager, "removeNotice", {id:db.notices[0].id});
  assert.deepEqual(db.notices, []);

  const doc = {category:db.documentGroups[0].id, title:"Handbook", body:"Private text", audience:"flight",visibility:"live"};
  assert.throws(() => update(pilot, "document", doc));
  assert.throws(() => update(manager, "document", {...doc,audience:"crew"}));
  update(manager, "document", doc);
  const documents = (user) => snapshot(db,user).documentGroups[0].documents;
  assert.equal(documents(pilot)[0].body,doc.body);
  assert.deepEqual(documents(other),[]);
  assert.deepEqual(documents({...pilot, departments:[]}),[]);
  update(manager,"publishDocument",{id:documents(manager)[0].id});
  assert.deepEqual(documents(pilot),[]);
  assert.equal(documents(manager).length,1);
});

test("Removing a disciplinary record clears both pending notifications and private records", () => {
  const db=fresh();
  enrol(db,crew);
  changeWorkspace(db,manager,"case",{person:crew.id,type:"Suspension",reason:"Missed check-in"},base);
  assert.deepEqual(db.tasks.map(t=>t.kind),["discipline","disciplineDM"]);
  changeWorkspace(db,manager,"removeCase",{id:db.cases[0].id},base);
  assert.equal(db.tasks.length,0);
  assert.deepEqual(snapshot(db,crew).cases,[]);
});
