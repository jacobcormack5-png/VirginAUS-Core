import { randomUUID } from "node:crypto";
import { readFile, mkdir, writeFile, rename } from "node:fs/promises";
import { dirname } from "node:path";
import { type Service, normaliseCode, parseTime, stageTimes, minute, gameLink } from "./virgin.js";

export interface Crew {
  id: string;
  name: string;
  role: string;
  departments?: string[];
  manager: boolean;
}
type RecordFields = Record<string, string>;
type Entry = RecordFields & { id: string };
export type Task = { id: string; kind: string; at: number; values: RecordFields; tries: number };
type DocumentGroup = { id: string; name: string; documents: Entry[] };
const defaultGroups = ["Department handbooks", "Agreements", "Training", "IT support"];
const handbook = defaultGroups[0];
export type Workspace = {
  todos: Entry[];
  notices: Entry[];
  documentGroups: DocumentGroup[];
  crew: Crew[];
  jobs: Entry[];
  applications: Entry[];
  leave: Entry[];
  cases: Entry[];
  flights: Service[];
  tasks: Task[];
};
export const fresh = (): Workspace => ({
  crew: [],
  jobs: [],
  applications: [],
  leave: [],
  cases: [],
  todos: [],
  notices: [],
  documentGroups: defaultGroups.map((name) => ({ id: name, name, documents: [] })),
  flights: [],
  tasks: [],
});

// One writer per bot instance. Publish changes to readers only after the rename succeeds.
export class WorkspaceFile {
  private current = fresh();
  private tail: Promise<void> = Promise.resolve();
  constructor(private path: string) {}
  async init() {
    await mkdir(dirname(this.path), { recursive: true });
    try {
      this.current = { ...fresh(), ...JSON.parse(await readFile(this.path, "utf8")) };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    }
  }
  read() {
    return this.current as Readonly<Workspace>;
  }
  change<T>(fn: (db: Workspace) => T): Promise<T> {
    const operation = this.tail.then(async () => {
      const db = structuredClone(this.current);
      const result = fn(db);
      await writeFile(this.path + ".tmp", JSON.stringify(db), { mode: 0o600 });
      await rename(this.path + ".tmp", this.path);
      this.current = db;
      return result;
    });
    this.tail = operation.then(
      () => {},
      () => {},
    );
    return operation;
  }
}

export class InputError extends Error {}
function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new InputError(message);
}
function fields(data: RecordFields, keys: string[], limit = 1600) {
  const out: RecordFields = {};
  for (const key of keys) {
    const value = data[key];
    check(typeof value === "string" && value.trim() && value.length <= limit, "Invalid or missing " + key);
    out[key] = value.trim();
  }
  return out;
}
export function enrol(db: Workspace, who: Crew) {
  const match = db.crew.find((m) => m.id === who.id);
  if (match) Object.assign(match, who);
  else db.crew.push(who);
}
export function snapshot(db: Workspace, who: Crew, now = Date.now()) {
  const mine = (row: Entry) => who.manager || row.person === who.id;
  return {
    manager: who.manager,
    self: who.id,
    crew: db.crew.map(({ id, name, role }) => ({ id, name, role })),
    jobs: db.jobs
      .filter(
        (j) => who.manager || j.open === "yes" || db.applications.some((a) => a.job === j.id && mine(a)),
      )
      .map((j) => ({ ...j, open: j.open === "yes" })),
    applications: db.applications.filter(mine),
    leave: db.leave.filter(mine),
    cases: db.cases.filter(mine),
    todos: db.todos.filter((t) => t.person === who.id),
    notices: db.notices.filter((n) => who.manager || n.audience === "crew"),
    documentGroups: db.documentGroups.map((group) => ({
      ...group,
      documents: group.documents
        .filter((doc) => who.manager || (doc.live === "yes" &&
          (doc.audience === "crew" && group.id !== handbook || who.departments?.includes(doc.audience))))
        .map((doc) => ({ ...doc, published: doc.live === "yes" })),
    })),
    flights: db.flights
      .filter((f) => f.departure + 15 * minute > now)
      .map((f) => ({
        ...f,
        seats: who.manager ? f.seats : undefined,
        role: f.seats[who.id] || "",
        hosted: Boolean(f.host),
        game: undefined,
        host: undefined,
      })),
    pending: who.manager ? db.tasks.filter((t) => t.at <= now).length : 0,
  };
}

export function queue(db: Workspace, kind: string, values: RecordFields, at = Date.now()) {
  db.tasks.push({ id: randomUUID(), kind, at, values, tries: 0 });
}

export function changeWorkspace(
  db: Workspace,
  who: Crew,
  action: string,
  raw: RecordFields,
  now = Date.now(),
) {
  const id = randomUUID();
  const actor = who.id;
  const day = new Date(now).toISOString().slice(0, 10);
  const manager = () => check(who.manager, "Workforce Management is required.");
  if (action === "view") return;
  if (action === "todo" || action === "toggleTodo" || action === "deleteTodo") {
    const index = db.todos.findIndex((t) => t.id === raw.id && t.person === actor);
    if (action === "todo" && !raw.id) {
      db.todos.push({ id, person: actor, title: fields(raw, ["title"], 120).title, done: "no" });
    } else {
      const task = db.todos[index];
      check(task, "Task not found.");
      if (action === "deleteTodo") db.todos.splice(index, 1);
      else if (action === "toggleTodo") task.done = task.done === "yes" ? "no" : "yes";
      else task.title = fields(raw, ["title"], 120).title;
    }
    return;
  }
  if (action === "leave") {
    const values = fields(raw, ["start", "end", "type", "reason"]);
    check(
      [values.start, values.end].every(
        (d) =>
          /^\d{4}-\d\d-\d\d$/.test(d) &&
          Number.isFinite(Date.parse(d)) &&
          new Date(d).toISOString().startsWith(d),
      ) && values.end >= values.start,
      "Invalid absence dates.",
    );
    check(
      !db.leave.some(
        (r) =>
          r.person === actor && r.status !== "Declined" && r.start <= values.end && r.end >= values.start,
      ),
      "Overlapping absence request.",
    );
    db.leave.unshift({ ...values, id, person: actor, status: "Pending" });
    queue(db, "absence", { id });
  } else if (action === "apply") {
    const job = db.jobs.find((j) => j.id === raw.job);
    check(job?.open === "yes", "Vacancy closed.");
    check(!db.applications.some((a) => a.person === actor && a.job === job.id), "You have already applied.");
    const details = fields(raw, ["username", "currentRole", "employmentLength", "suitability", "experience"]);
    db.applications.unshift({ ...details, id, person: actor, job: job.id, status: "Pending" });
  } else if (action === "withdraw" || action === "review") {
    check(["leave", "applications"].includes(raw.kind), "Invalid record type.");
    const list = raw.kind === "leave" ? db.leave : db.applications;
    const index = list.findIndex((x) => x.id === raw.id);
    const item = list[index];
    check(item?.status === "Pending", "This record has changed. Reload to review it.");
    if (action === "withdraw") {
      check(item.person === actor, "Only the applicant can withdraw.");
      list.splice(index, 1);
    } else {
      manager();
      check(["Approved", "Declined"].includes(raw.status), "Invalid decision.");
      Object.assign(item, fields(raw, ["status", "decision"]));
    }
  } else if (action === "allocate") {
    const f = db.flights.find((row) => row.id === raw.id);
    check(f && f.departure > now, "Flight no longer available.");
    const user = raw.user || actor;
    if (user !== actor) manager();
    const member = db.crew.find((c) => c.id === user);
    check(member && member.id, "Select a linked crew member.");
    check(!f.seats[user], "Already allocated.");
    check(
      !db.leave.some(
        (r) =>
          r.person === user &&
          r.status !== "Declined" &&
          r.start <= new Date(f.departure).toISOString().slice(0, 10) &&
          r.end >= new Date(f.departure).toISOString().slice(0, 10),
      ),
      "Absence conflict.",
    );
    const role = fields(raw, ["role"], 65).role;
    if (!who.manager) {
      check(
        ["Ground crew", "Cabin crew", "Flight crew"].includes(role) && who.role.split(", ").includes(role),
        "Choose a duty matching your Workforce department. Management allocates the host.",
      );
    }
    check(!/[\r\n]/.test(role), "Choose a valid duty.");
    if (role.toLowerCase() === "host")
      check(
        !Object.values(f.seats).some((r) => r.toLowerCase() === "host"),
        "A host has already been assigned.",
      );
    f.seats[user] = role;
    queue(db, "allocate", { id: f.id, user, actor, role });
  } else {
    manager();
    switch (action) {
      case "notice": {
        const { title, audience } = fields(raw, ["title", "audience"], 120);
        const { body } = fields(raw, ["body"], 4000);
        check(["crew", "management"].includes(audience), "Select a notice audience.");
        const entry = { id, title, audience, body, date: day, author: actor };
        if (raw.id) {
          const index = db.notices.findIndex((n) => n.id === raw.id);
          check(index >= 0, "Notice not found.");
          db.notices.splice(index, 1);
        }
        db.notices.unshift(entry);
        break;
      }
      case "removeNotice": {
        const index = db.notices.findIndex((n) => n.id === raw.id);
        check(index >= 0, "Notice not found.");
        db.notices.splice(index, 1);
        break;
      }
      case "removeCase": {
        const index = db.cases.findIndex((c) => c.id === raw.id);
        check(index >= 0, "Case not found.");
        const [removed] = db.cases.splice(index, 1);
        db.tasks = db.tasks.filter((t) => !t.kind.startsWith("discipline") || t.values.ref !== removed.ref);
        break;
      }
      case "category":
      case "removeCategory": {
        const groups = db.documentGroups;
        const current = groups.find((group) => group.id === raw.id);
        check(!raw.id || current, "Category not found.");
        if (action === "removeCategory") {
          check(current && current.id !== handbook && !current.documents.length, "This category cannot be removed.");
          groups.splice(groups.indexOf(current), 1);
          break;
        }
        const { name } = fields(raw, ["name"], 60);
        check(!/^(all|wellbeing)$/i.test(name) && !groups.some((g) => g !== current &&
          g.name.toLowerCase() === name.toLowerCase()), "Choose another category name.");
        const position = Number(raw.position);
        check(Number.isInteger(position) && position >= 0 && position <= groups.length, "Invalid category position.");
        const group = current || { id, name, documents: [] };
        if (current) groups.splice(groups.indexOf(current), 1);
        group.name = name;
        groups.splice(position, 0, group);
        break;
      }
      case "document":
      case "publishDocument":
      case "removeDocument": {
        const source = db.documentGroups.find((g) => g.documents.some((d) => d.id === raw.id));
        const doc = source?.documents.find((d) => d.id === raw.id);
        check(!raw.id || doc, "Document not found.");
        if (action !== "document") {
          check(source && doc, "Choose a document.");
          if (action === "removeDocument") source.documents.splice(source.documents.indexOf(doc), 1);
          else doc.live = doc.live === "yes" ? "no" : "yes";
          break;
        }
        const target = db.documentGroups.find((g) => g.id === raw.category);
        check(target, "Choose an existing category.");
        const { title, audience } = fields(raw, ["title", "audience"], 120);
        check(["ground", "cabin", "flight", "management", "crew"].includes(audience), "Choose a valid audience.");
        check(target.id !== handbook || audience !== "crew", "Choose a department or Management for this handbook.");
        check(!target.documents.some((d) => d !== doc && d.title.toLowerCase() === title.toLowerCase()), "Title already in use.");
        const body = raw.body?.trim() || "";
        const link = raw.link?.trim() || "";
        check((body || link) && body.length <= 50000 && link.length <= 2048, "Add valid text or a link.");
        if (link) {
          const url = URL.canParse(link) && new URL(link);
          check(url && url.protocol === "https:" && !url.username && !url.password, "Enter a valid HTTPS link.");
        }
        if (source && doc) source.documents.splice(source.documents.indexOf(doc), 1);
        target.documents.push({ id: doc?.id || id, body, link, title, audience, live: raw.visibility === "live" ? "yes" : "no" });
        break;
      }
      case "cancelFlight": {
        const index = db.flights.findIndex((flight) => flight.id === raw.id);
        const flight = db.flights[index];
        check(flight && flight.departure > now, "Only an upcoming flight can be cancelled.");
        db.flights.splice(index, 1);
        // The roster, allocations and pending announcements disappear in one file update.
        db.tasks = db.tasks.filter((task) => task.values.id !== flight.id);
        queue(db, "deleteEvent", { id: flight.id, eventId: flight.eventId || "" });
        break;
      }
      case "schedule": {
        const values = fields(raw, ["from", "to", "gate", "aircraft", "code", "date", "time"], 65);
        const code = normaliseCode(values.code);
        const departure = parseTime(values.date, values.time);
        check(
          values.from.length + values.to.length + code.length <= 89 &&
            !/[\n\r\[\]<>]/.test(values.from + values.to + values.gate),
          "Use short, plain airport and gate names.",
        );
        check(departure > now, "Departure must be in the future.");
        check(values.from.toLowerCase() !== values.to.toLowerCase(), "Select different airports.");
        check(/^\d{3}(?:[A-Z]{1,3})?$/.test(values.aircraft), "Enter a 737 variant such as 800.");
        check(
          !db.flights.some((f) => f.code === code && f.departure === departure),
          "This flight is already scheduled.",
        );
        db.flights.unshift({
          id,
          code,
          from: values.from,
          to: values.to,
          gate: values.gate,
          aircraft: values.aircraft,
          departure,
          createdBy: actor,
          seats: {},
        });
        queue(db, "schedule", { id });
        queue(db, "creation", { id, actor });
        break;
      }
      case "member": {
        const info = fields(raw, ["name", "role"], 80);
        check(!db.crew.some((m) => m.name.toLowerCase() === info.name.toLowerCase()), "Name already listed.");
        db.crew.push({ id: "", manager: false, name: info.name, role: info.role });
        break;
      }
      case "case": {
        const { person, type, reason } = fields(raw, ["person", "type", "reason"]);
        check(
          db.crew.some((m) => m.id === person && m.id),
          "Select a linked Discord account.",
        );
        check(
          ["Infraction", "Suspension", "Termination"].includes(type),
          "Select a valid disciplinary action.",
        );
        const ref = "VA-" + id.slice(0, 8).toUpperCase();
        db.cases.unshift({ id, person, type, reason, status: "Open", date: day, ref });
        const delivery = { person, type, reason, ref };
        queue(db, "discipline", delivery);
        queue(db, "disciplineDM", delivery);
        break;
      }
      case "close": {
        const item = db.cases.find((c) => c.id === raw.id);
        check(item?.status === "Open", "This case is no longer open.");
        Object.assign(item, fields(raw, ["outcome"]), { status: "Closed" });
        break;
      }
      case "job": {
        const data = fields(raw, ["title", "dept", "description"], 3500);
        check(data.title.length <= 90 && data.dept.length <= 90, "Title or department too long.");
        if (raw.id) {
          const job = db.jobs.find((j) => j.id === raw.id);
          check(job, "Vacancy not found.");
          Object.assign(job, data);
        } else db.jobs.unshift({ ...data, id, open: "yes" });
        break;
      }
      case "toggle":
      case "delete": {
        const job = db.jobs.find((j) => j.id === raw.id);
        check(job, "Vacancy not found.");
        if (action === "toggle") job.open = raw.open === "yes" ? "yes" : "no";
        else {
          check(!db.applications.some((a) => a.job === job.id), "This vacancy has applications.");
          db.jobs.splice(db.jobs.indexOf(job), 1);
        }
        break;
      }
      default:
        throw new InputError("Unknown workspace operation.");
    }
  }
}

export function hostFlight(
  db: Workspace,
  actor: Crew,
  number: string,
  utc: string,
  game: string,
  now = Date.now(),
  date?: string,
) {
  const code = normaliseCode(number);
  const candidates = db.flights.filter(
    (f) =>
      f.code === code &&
      (!date || new Date(f.departure).toISOString().slice(0, 10) === date) &&
      f.departure > now &&
      new Date(f.departure).toISOString().slice(11, 16) === utc,
  );
  check(candidates.length < 2, "Multiple flights match. Include the UTC date in /flight_host.");
  const f = candidates.sort((a, b) => a.departure - b.departure)[0];
  check(f, "No upcoming VCrew flight matches that number and departure (UTC).");
  check(
    actor.manager || f.seats[actor.id]?.toLowerCase() === "host",
    "Only the allocated host or Management can host this service.",
  );
  check(!f.host, "This flight already has a host.");
  f.game = gameLink(game);
  f.host = actor.id;
  for (const [stage, at] of stageTimes(f.departure)) queue(db, stage, { id: f.id }, at);
  return f;
}
