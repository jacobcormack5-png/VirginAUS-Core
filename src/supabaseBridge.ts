import { ActionRowBuilder, ButtonBuilder, ButtonStyle, Client, EmbedBuilder, TextChannel } from "discord.js";
import { Store } from "./store.js";

type Channels = {
  flightBoard: string;
  discipline: string;
  loa: string;
  allocations: string;
  flightLogs: string;
};

const ABSENCE_REVIEWER_ROLE_ID = "1481786070428291238";

const getSupabase = () => {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  return url && key ? { url: url.replace(/\/$/, ""), key } : null;
};

export function startSupabaseBridge(client: Client, channels: Channels, store: Store, removeEvent?: (data: Record<string,string>) => Promise<void>) {
  const config = getSupabase();
  if (!config) {
    console.warn("Supabase bridge disabled: SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY is missing");
    return;
  }

  const request = async (path: string, init: RequestInit = {}) => {
    const response = await fetch(config.url + "/rest/v1/" + path, {
      ...init,
      headers: {
        apikey: config.key,
        authorization: "Bearer " + config.key,
        "content-type": "application/json",
        prefer: "return=representation",
        ...(init.headers || {}),
      },
    });
    if (!response.ok) throw new Error("Supabase " + response.status + ": " + await response.text());
    return response.status === 204 ? null : response.json();
  };

  const updateEvent = (id: number, values: Record<string, unknown>) =>
    request("bot_outbox?id=eq." + id, { method: "PATCH", body: JSON.stringify(values) });

  const post = async (channelId: string, payload: any) => {
    const channel = await client.channels.fetch(channelId);
    if (!channel?.isTextBased()) throw new Error("Configured Discord channel is unavailable");
    return (channel as TextChannel).send(payload);
  };

  const dm = async (userId: string | undefined, payload: any) => {
    if (!userId) throw new Error("Crew member has no Discord ID linked to their portal profile");
    const user = await client.users.fetch(userId);
    return user.send(payload);
  };

  const discordTime = (value: string) => {
    const timestamp = Math.floor(new Date(value).valueOf() / 1000);
    return Number.isFinite(timestamp) ? `<t:${timestamp}:F>` : String(value || "Unknown");
  };

  const portalFlightId = (value: unknown) => `PORTAL-${String(value)}`;

  const portalFlightEmbed = (flight: any) => {
    const departure = Math.floor(new Date(flight.departure).valueOf() / 1000);
    const report = departure - 15 * 60;
    return new EmbedBuilder()
      .setColor(flight.status === "cancelled" ? 0x6b7280 : 0xd71920)
      .setTitle(String(flight.number || "Flight"))
      .setDescription("All personnel may request a flight role. Dispatchers should verify qualifications and availability before allocating each position.")
      .addFields(
        { name: "Flight Coordinator", value: flight.dispatcherId ? `<@${flight.dispatcherId}>` : "Awaiting dispatcher" },
        { name: "Aircraft Operated", value: String(flight.aircraft || "To be confirmed"), inline: true },
        { name: "Sector", value: `${flight.origin} to ${flight.destination}`, inline: true },
        { name: "Personnel Duty Report", value: `<t:${report}:F>`, inline: true },
        { name: "Scheduled Departure", value: `<t:${departure}:F>`, inline: true },
        { name: "Flight ID", value: String(flight.id), inline: true },
      )
      .setFooter({ text: flight.status === "cancelled" ? "Cancelled through the Crew Portal" : `${flight.allocations.length}/24 positions allocated` });
  };

  const publishPortalClaimCard = async (data: any) => {
    const id = portalFlightId(data.flight_id);
    const rows = await request(`flights?id=eq.${encodeURIComponent(String(data.flight_id))}&select=aircraft&limit=1`);
    const flight = {
      id,
      number: String(data.flight_code || "Flight"),
      origin: String(data.origin || "Unknown"),
      destination: String(data.destination || "Unknown"),
      departure: String(data.departure_at),
      aircraft: String(rows?.[0]?.aircraft || "To be confirmed"),
      capacity: 24,
      status: "scheduled" as const,
      allocations: [],
    };
    await store.update(db => {
      if (!db.flights.some(item => item.id === id)) db.flights.push(flight);
    });
    const message = await post(channels.flightBoard, {
      embeds: [portalFlightEmbed(flight)],
      components: [new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId(`claim-flight:${id}`).setLabel("Claim flight").setStyle(ButtonStyle.Primary),
      )],
    });
    await store.update(db => {
      const saved = db.flights.find(item => item.id === id);
      if (saved) saved.claimMessageId = message.id;
    });
  };

  const deliver = async (event: any) => {
    const data = event.payload || {};

    if (event.event_type === "discipline.issued") {
      const title = String(data.type || "disciplinary action").replace(/^./, (c: string) => c.toUpperCase());
      await post(channels.discipline, {
        content: data.target_discord_id ? "<@" + data.target_discord_id + ">" : undefined,
        embeds: [new EmbedBuilder()
          .setColor(0xd71920)
          .setTitle("Emirates " + title + " Log")
          .setDescription("A disciplinary action was issued through the Emirates Crew Portal.")
          .addFields(
            { name: "Crew Member", value: String(data.target_name || "Unknown"), inline: true },
            { name: "Issued By", value: String(data.moderator_name || "Crew Portal"), inline: true },
            { name: "Reason", value: String(data.reason || "No reason supplied").slice(0, 1024) },
            { name: "Reference", value: String(data.record_id || event.aggregate_id), inline: true },
          )
          .setTimestamp()],
      });
      await dm(data.target_discord_id, {
        embeds: [new EmbedBuilder()
          .setColor(0xd71920)
          .setTitle("Emirates " + title + " Notice")
          .setDescription(`You have received a **${title.toLowerCase()}** through the Emirates Crew Portal.`)
          .addFields(
            { name: "Reason", value: String(data.reason || "No reason supplied").slice(0, 1024) },
            { name: "Reference ID", value: String(data.record_id || event.aggregate_id), inline: true },
            { name: "Issued By", value: String(data.moderator_name || "Crew Portal"), inline: true },
          )
          .setTimestamp()],
      });
      return;
    }

    if (event.event_type === "discipline.removed") {
      await dm(data.target_discord_id, {
        embeds: [new EmbedBuilder()
          .setColor(0x3fa66b)
          .setTitle("Disciplinary Action Removed")
          .setDescription(`Your **${String(data.type || "disciplinary action")}** has been removed from the Emirates Crew Portal.`)
          .addFields(
            { name: "Original reason", value: String(data.reason || "No reason supplied").slice(0, 1024) },
            { name: "Reference", value: String(data.record_id || event.aggregate_id), inline: true },
          )
          .setTimestamp()],
      });
      return;
    }

    if (event.event_type.startsWith("loa.")) {
      const status = event.event_type.split(".")[1];
      const colours: Record<string, number> = { submitted: 0x5865f2, approved: 0x3fa66b, denied: 0xd71920 };
      await dm(data.target_discord_id, {
        embeds: [new EmbedBuilder()
          .setColor(colours[status] || 0x5865f2)
          .setTitle("Absence Request " + status.replace(/^./, (c: string) => c.toUpperCase()))
          .addFields(
            { name: "Dates", value: String(data.starts_on) + " — " + String(data.ends_on) },
            { name: "Reason", value: String(data.reason || "No reason supplied").slice(0, 1024) },
            ...(data.review_note ? [{ name: "Management Note", value: String(data.review_note).slice(0, 1024) }] : []),
          )
          .setTimestamp()],
      });
      if (status === "submitted") {
        await post(channels.loa, {
          content: `<@&${ABSENCE_REVIEWER_ROLE_ID}> A new absence request has been submitted. Please check it on the portal.`,
          allowedMentions: { roles: [ABSENCE_REVIEWER_ROLE_ID] },
        });
      }
      return;
    }

    if (event.event_type === "allocation.bid" || event.event_type === "allocation.withdrawn") {
      const isBid = event.event_type === "allocation.bid";
      await post(channels.allocations, {
        embeds: [new EmbedBuilder()
          .setColor(0x5865f2)
          .setTitle(isBid ? ":EKN14: Bid" : ":EKN14: Bid Withdrawn")
          .setDescription(isBid
            ? `<@${data.target_discord_id}> has bidded for **${data.role}** for **${data.flight_code}** at ${discordTime(data.departure_at)}.`
            : `<@${data.target_discord_id}> has withdrawn their bid for **${data.role}** for **${data.flight_code}** at ${discordTime(data.departure_at)}.`)
          .setTimestamp()],
      });
      return;
    }

    if (event.event_type === "flight.scheduled" || event.event_type === "flight.deleted") {
      const scheduled = event.event_type === "flight.scheduled";
      if (!scheduled) await removeEvent?.(data);
      const actor = data.created_by_discord_id ? `<@${data.created_by_discord_id}>` : String(data.created_by_name || "A portal user");
      await post(channels.flightLogs, {
        embeds: [new EmbedBuilder()
          .setColor(scheduled ? 0x5865f2 : 0xd71920)
          .setTitle(scheduled ? "<:EKN14:1554552853975146516> Flight Scheduled" : ":EKN14: Flight Deleted")
          .setDescription(scheduled
            ? `${actor} has created flight **${data.flight_code}** for ${discordTime(data.departure_at)}. You can view the allocations in <#${data.allocations_channel_id}>.`
            : `${actor} has deleted flight **${data.flight_code}**, previously scheduled for ${discordTime(data.departure_at)}.`)
          .addFields({ name: "Route", value: String(data.origin || "Unknown") + " → " + String(data.destination || "Unknown") })
          .setTimestamp()],
      });
      if (scheduled) await publishPortalClaimCard(data);
      return;
    }

    throw new Error("Unsupported portal event type: " + event.event_type);
  };

  const poll = async () => {
    try {
      const events = await request("bot_outbox?status=eq.pending&order=created_at.asc&limit=10");
      for (const event of events || []) {
        try {
          await updateEvent(event.id, { status: "processing", attempts: Number(event.attempts || 0) + 1 });
          await deliver(event);
          await updateEvent(event.id, { status: "processed", processed_at: new Date().toISOString(), last_error: null });
        } catch (error) {
          await updateEvent(event.id, {
            status: "failed",
            last_error: error instanceof Error ? error.message.slice(0, 500) : "Unknown delivery error",
          });
        }
      }
    } catch (error) {
      console.error("Supabase bot bridge poll failed:", error);
    }
  };

  client.once("ready", () => {
    console.log("Supabase portal bridge online");
    void poll();
    setInterval(() => void poll(), 10000);
  });
}
