import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { resolve, dirname } from "node:path";
import {
  Client,
  Routes,
  RESTJSONErrorCodes,
  type APIGuildMember,
  GuildScheduledEventEntityType,
  GuildScheduledEventPrivacyLevel,
  MessageFlags,
  type ChatInputCommandInteraction,
} from "discord.js";
import {
  type Crew,
  type Task,
  WorkspaceFile,
  InputError,
  changeWorkspace,
  enrol,
  hostFlight,
  snapshot,
} from "./workspace.js";
import {
  announcement,
  itinerary,
  absenceMessage,
  disciplineEmbed,
  departments,
  virgin,
  minute,
  type Stage,
} from "./virgin.js";

const { guilds, roles, channels } = virgin;

class AccessDenied extends InputError {}
export function startVCrew(client: Client) {
  const file =
    process.env.VCREW_DATA_FILE || resolve(dirname(process.env.DATA_FILE || "data/store.json"), "vcrew.json");
  const store = new WorkspaceFile(file);
  const ready = store.init();
  void ready.catch(() => console.error("Could not open VCrew data. Check the persistent volume."));
  const secret = process.env.VCREW_CORE_SECRET?.trim() || "";
  if (secret.length < 32) console.warn("VCrew workspace needs VCREW_CORE_SECRET (32+ characters)");
  async function identify(id: string): Promise<Crew> {
    if (!/^\d{17,20}$/.test(id)) throw new AccessDenied("Invalid Discord identity.");
    // A member's roles.cache omits IDs absent from the guild role cache.
    // Check the complete Discord response, including newly assigned suspensions.
    const member = await client.rest.get(Routes.guildMember(guilds.workforce, id)).catch((error) => {
      if (error.code === 10007) throw new AccessDenied("Join the Workforce server before accessing VCrew.");
      throw error;
    }) as APIGuildMember;
    const has = (role: string) => member.roles.includes(role);
    if (has(roles.suspended)) throw new AccessDenied("Portal access is suspended.");
    const verified = has(roles.verified);
    const manager = has(roles.management);
    const jobs = [...departments].filter(([role]) => has(role)).map(([, name]) => name);
    if (!verified && !manager && !jobs.length && ![...virgin.staff].some(has))
      throw new AccessDenied("A Workforce Verified or crew role is required.");
    return {
      id,
      name: member.nick || member.user?.global_name || member.user?.username || id,
      manager,
      departments: ["ground", "cabin", "flight"].filter((key) => has(roles[key as "ground" | "cabin" | "flight"])),
      role: [...(manager ? ["Management"] : []), ...jobs].join(", ") || (verified ? "Verified crew" : "Staff"),
    };
  }

  async function endpoint(req: IncomingMessage, res: ServerResponse) {
    const send = (status: number, data: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "private, no-store" });
      res.end(JSON.stringify(data));
    };
    if (req.method !== "POST") return send(405, {});
    if (secret.length < 32 || !client.isReady())
      return send(503, { error: "Core is not configured or is still starting." });
    const expected = Buffer.from("Bearer " + secret);
    const token = Buffer.from(req.headers.authorization || "");
    if (token.length !== expected.length || !timingSafeEqual(token, expected)) return send(401, {});
    try {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 320000) return send(413, {});
        chunks.push(chunk);
      }
      const { discordId, action, fields = {} } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      if (
        typeof discordId !== "string" ||
        typeof action !== "string" ||
        !fields ||
        typeof fields !== "object"
      )
        return send(400, {});
      // Sign-in checks must never enrol members or return workspace records.
      if (action === "access") {
        await identify(discordId);
        return send(200, { allowed: true });
      }
      await ready;
      if (Object.values(fields).some((value) => typeof value !== "string"))
        return send(400, { error: "Invalid form data." });
      const who = await identify(discordId);
      const known = store.read().crew.find((m) => m.id === who.id);
      if (
        action !== "view" ||
        !known ||
        known.name !== who.name ||
        known.role !== who.role ||
        known.manager !== who.manager
      ) {
        await store.change((db) => {
          enrol(db, who);
          changeWorkspace(db, who, action, fields);
        });
      }
      send(200, snapshot(store.read(), who));
      void tick();
    } catch (err) {
      if (err instanceof AccessDenied) return send(403, { error: err.message });
      if (err instanceof InputError) return send(400, { error: err.message });
      if (err instanceof SyntaxError) return send(400, { error: "Invalid request." });
      console.warn("VCrew operation failed", err instanceof Error ? err.name : "unknown");
      send(503, { error: "Core could not complete the operation. Check the bot and Workforce server." });
    }
  }

  async function deliver(task: Task) {
    const v = task.values;
    const post = async (channelId: string, content: string | ReturnType<typeof disciplineEmbed>, file?: string) => {
      const channel = await client.channels.fetch(channelId);
      if (!channel?.isSendable()) throw Error("Cannot send in configured channel");
      const delivery = {
        ...(typeof content === "string" ? { content } : { embeds: [content] }),
        nonce: task.id.replaceAll("-", "").slice(0, 24),
        enforceNonce: true,
        allowedMentions: { parse: [] as never[], roles: task.kind === "absence" ? [roles.review] : [] },
        files: file ? [resolve("assets", file + ".png")] : [],
      };
      if (!store.read().tasks.some((job) => job.id === task.id)) return;
      await channel.send(delivery);
    };
    if (task.kind === "absence") return post(channels.absence, absenceMessage);
    if (task.kind === "disciplineDM") {
      const embed = disciplineEmbed(v.type, v.person, v.reason, v.ref);
      try {
        await client.users.send(v.person, {
          embeds: [embed],
          allowedMentions: { parse: [] },
          nonce: task.id.replaceAll("-", "").slice(0, 24),
          enforceNonce: true,
        });
      } catch (err) {
        if ((err as { code?: number }).code !== 50007) throw err;
        await store.change((db) => {
          const record = db.cases.find((c) => c.ref === v.ref);
          if (record) record.dm = "DM blocked";
        });
      }
      return;
    }
    if (task.kind === "discipline")
      return post(channels.discipline, disciplineEmbed(v.type, v.person, v.reason, v.ref));
    if (task.kind === "deleteEvent") {
      // Read the latest ID in case event creation completed during cancellation.
      const eventId = store.read().tasks.find((job) => job.id === task.id)?.values.eventId;
      if (!eventId) return;
      try {
        await client.rest.delete(Routes.guildScheduledEvent(guilds.main, eventId));
      } catch (error) {
        if ((error as { code?: number }).code !== RESTJSONErrorCodes.UnknownGuildScheduledEvent) throw error;
      }
      return;
    }
    const f = store.read().flights.find((row) => row.id === v.id);
    if (!f) return; // A cancellation can invalidate an already selected task.
    const start = Math.floor(f.departure / 1000);
    if (task.kind === "schedule") {
      if (f.departure <= Date.now()) return;
      const guild = await client.guilds.fetch(guilds.main);
      const name = "VA" + f.code + " · " + f.from + " > " + f.to;
      if (!f.eventId) {
        const existing = (await guild.scheduledEvents.fetch()).find(
          (e) =>
            e.creatorId === client.user?.id && e.name === name && e.scheduledStartTimestamp === f.departure,
        );
        const event =
          existing ||
          (await guild.scheduledEvents.create({
            name,
            entityType: GuildScheduledEventEntityType.External,
            privacyLevel: GuildScheduledEventPrivacyLevel.GuildOnly,
            entityMetadata: { location: f.from + " → " + f.to },
            scheduledStartTime: new Date(f.departure),
            scheduledEndTime: new Date(f.departure + 15 * minute),
            description:
              "Virgin Australia VA" +
              f.code +
              " · Gate " +
              f.gate +
              " · Boeing 737-" +
              f.aircraft +
              " · Check in opens 15 minutes before departure.",
          }));
        const active = await store.change((db) => {
          const flight = db.flights.find((x) => x.id === f.id);
          if (!flight) {
            const deletion = db.tasks.find((t) => t.kind === "deleteEvent" && t.values.id === f.id);
            if (deletion) deletion.values.eventId = event.id;
            return false;
          }
          flight.eventId = event.id;
          return true;
        });
        if (!active) return;
        f.eventId = event.id;
      }
      return post(channels.itinerary, itinerary(f));
    }
    if (task.kind === "creation")
      return post(
        channels.creation,
        "<@" +
          v.actor +
          "> scheduled **VA" +
          f.code +
          "** · " +
          f.from +
          " → " +
          f.to +
          " · <t:" +
          start +
          ":F> · Gate " +
          f.gate +
          " · Boeing 737-" +
          f.aircraft,
      );
    if (task.kind === "allocate")
      return post(
        channels.allocations,
        "<@" +
          v.user +
          "> allocated **" +
          v.role +
          "** on VA" +
          f.code +
          " · <t:" +
          start +
          ":F> by <@" +
          v.actor +
          ">.",
      );
    const utc = Date.now();
    if (task.kind === "open" && utc >= f.departure) return;
    if (task.kind !== "arrived" && utc >= f.departure + 15 * minute) return;
    if (task.kind === "arrived" && utc >= f.departure + 75 * minute) return;
    const stage = task.kind as Stage;
    return post(
      virgin.updates,
      announcement(f, stage),
      stage === "closed" ? "check-in-closed" : stage === "departed" ? "departed" : undefined,
    );
  }

  let sending = false;
  async function tick() {
    if (sending || !client.isReady()) return;
    sending = true;
    try {
      await ready;
      const tasks = store
        .read()
        .tasks.filter((t) => t.at <= Date.now())
        .sort((a, b) => a.at - b.at);
      for (const task of tasks) {
        if (!store.read().tasks.some((job) => job.id === task.id)) continue;
        try {
          await deliver(task);
          await store.change((db) => {
            db.tasks = db.tasks.filter((t) => t.id !== task.id);
          });
        } catch (error) {
          console.warn(
            "VCrew Discord delivery delayed",
            task.kind,
            task.id,
            (error as { code?: unknown }).code || "check permissions",
          );
          await store.change((db) => {
            const job = db.tasks.find((t) => t.id === task.id);
            if (!job) return;
            job.tries++;
            job.at = Date.now() + Math.min(300, 5 * 2 ** Math.min(6, job.tries)) * 1000;
          });
        }
      }
    } catch (err) {
      console.error("VCrew queue unavailable", err instanceof Error ? err.name : "unknown");
    } finally {
      sending = false;
    }
  }
  client.once("clientReady", () => {
    void tick();
    setInterval(() => void tick(), 5000).unref();
  });

  async function host(i: ChatInputCommandInteraction) {
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      if (!Object.values<string>(guilds).includes(i.guildId || ""))
        throw new InputError("Use this in a Virgin Australia server.");
      await ready;
      const actor = await identify(i.user.id);
      const code = i.options.getString("flight", true);
      const utc = i.options.getString("departure", true);
      const game = i.options.getString("game", true);
      const f = await store.change((db) =>
        hostFlight(db, actor, code, utc, game, Date.now(), i.options.getString("date") || undefined),
      );
      const ts = f.departure / 1000;
      await i.editReply(
        "VA" +
          f.code +
          " · Check-in <t:" +
          (ts - 900) +
          ":t> · Close and depart <t:" +
          ts +
          ":t> · Arrival <t:" +
          (ts + 900) +
          ":t> in <#" +
          virgin.updates +
          ">.",
      );
      void tick();
    } catch (error) {
      const detail =
        error instanceof Error && !(error instanceof TypeError) && !("code" in error)
          ? error.message
          : "Check your Workforce membership, flight details and Core configuration.";
      await i.editReply(detail).catch(() => {});
    }
  }
  return { endpoint, host };
}
