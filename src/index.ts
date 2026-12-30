import "dotenv/config";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { ActionRowBuilder, AttachmentBuilder, ButtonBuilder, ButtonStyle, ChannelType, Client, EmbedBuilder, Events, GatewayIntentBits, GuildMember, GuildScheduledEventEntityType, GuildScheduledEventPrivacyLevel, MessageFlags, ModalBuilder, REST, RoleSelectMenuBuilder, Routes, TextChannel, TextInputBuilder, TextInputStyle } from "discord.js";
import { commands } from "./commands.js";
import { Flight, newId, Store } from "./store.js";
import { startSupabaseBridge } from "./supabaseBridge.js";

const required = (name: string) => { const value = process.env[name]; if (!value) throw new Error(`Missing ${name}`); return value; };
const token = required("DISCORD_TOKEN");
const clientId = required("DISCORD_CLIENT_ID");
const guildId = required("DISCORD_GUILD_ID");
const ids = (name: string) => new Set((process.env[name] ?? "").split(",").map(v => v.trim()).filter(Boolean));
const adminRoles = ids("ADMIN_ROLE_IDS");
const staffRoles = ids("STAFF_ROLE_IDS");
const departmentRoles = new Set((process.env.DEPARTMENT_ROLE_IDS || "1469401496125968437,1469401496125968438,1469401496125968440").split(",").map(v => v.trim()).filter(Boolean));
const verifiedMemberRole = process.env.VERIFIED_MEMBER_ROLE_ID || "1469401496125968441";
const verificationRequestChannelId = process.env.VERIFICATION_REQUEST_CHANNEL_ID || "1480949438313922661";
const mainGuildId = process.env.MAIN_GUILD_ID || "1456046303044833322";
const commandGuildIds = new Set([guildId, mainGuildId, ...(process.env.COMMAND_GUILD_IDS || "1469402055893324052,1465721609636806883,1456046303044833322,1546567648807227503").split(",").map(v => v.trim()).filter(Boolean)]);
const store = new Store(process.env.DATA_FILE || "data/store.json");
const channels = {
  flightBoard: "1553207618783420557",
  flightOperations: process.env.FLIGHT_OPERATIONS_CHANNEL_ID || "1469401497065226431",
  discipline: process.env.DISCIPLINE_CHANNEL_ID || "1571516271013662730",
  promotions: "1569485412672733234",
  loa: process.env.LOA_CHANNEL_ID || "1571516309097676880",
  allocations: process.env.ALLOCATION_LOG_CHANNEL_ID || "1551715442974916749",
  flightLogs: process.env.FLIGHT_LOG_CHANNEL_ID || "1571514947748368414",
  verification: process.env.VERIFICATION_LOG_CHANNEL_ID || "1552753248597704855",
};
const bannerFiles = {
  infraction: new URL("../assets/infraction.png", import.meta.url),
  suspension: new URL("../assets/suspension.png", import.meta.url),
  termination: new URL("../assets/termination.png", import.meta.url),
  "loa-submitted": new URL("../assets/loa-submitted.png", import.meta.url),
  "loa-approved": new URL("../assets/loa-approved.png", import.meta.url),
  "loa-denied": new URL("../assets/loa-denied.png", import.meta.url),
} as const;
type BannerName = keyof typeof bannerFiles;
const banner = (name: BannerName) => new AttachmentBuilder(fileURLToPath(bannerFiles[name]), { name: `${name}.png` });
const eventImages = [
  new URL("../assets/event-flight-1.jpg", import.meta.url),
  new URL("../assets/event-flight-2.jpg", import.meta.url),
  new URL("../assets/event-flight-3.jpg", import.meta.url),
];

const client = new Client({ intents: [GatewayIntentBits.Guilds] });
const hasRole = (member: GuildMember, roles: Set<string>) => member.roles.cache.some(role => roles.has(role.id));
const isAdmin = (member: GuildMember) => member.permissions.has("Administrator") || hasRole(member, adminRoles);
const isStaff = (member: GuildMember) => isAdmin(member) || hasRole(member, staffRoles);
const parseDate = (value: string) => { const date = new Date(value); if (Number.isNaN(date.valueOf())) throw new Error(`Invalid date: ${value}`); return date; };
const formatFlightNumber = (value: string) => {
  const compact = value.toUpperCase().replace(/\s+/g, "");
  return compact.startsWith("EK") && compact.length > 2 ? `EK ${compact.slice(2)}` : value.trim().toUpperCase();
};
const formatAirportInput = (value: string) => value.length <= 4 ? value.toUpperCase() : value.charAt(0).toUpperCase() + value.slice(1).toLowerCase();
const airportNames: Record<string, string> = {
  DXB: "Dubai International Airport",
  LHR: "London Heathrow Airport",
  LGW: "London Gatwick Airport",
  MAN: "Manchester Airport",
  JFK: "John F. Kennedy International Airport",
  LAX: "Los Angeles International Airport",
  CDG: "Paris Charles de Gaulle Airport",
  AMS: "Amsterdam Airport Schiphol",
  SIN: "Singapore Changi Airport",
  SYD: "Sydney Airport",
};
const airportDisplayName = (value: string) => airportNames[value.toUpperCase()] ?? `${formatAirportInput(value)} International Airport`;
const durationUntil = (value?: string | null) => {
  if (!value) return undefined;
  const match = /^(\d+)([dhw])$/i.exec(value);
  if (!match) throw new Error("Duration must look like 12h, 7d, or 2w.");
  const multiplier = { h: 3_600_000, d: 86_400_000, w: 604_800_000 }[match[2].toLowerCase() as "h" | "d" | "w"];
  return new Date(Date.now() + Number(match[1]) * multiplier).toISOString();
};

async function audit(title: string, fields: Array<{ name: string; value: string; inline?: boolean }>) {
  const channelId = process.env.AUDIT_CHANNEL_ID;
  if (!channelId) return;
  const channel = await client.channels.fetch(channelId).catch(() => null);
  if (channel?.isSendable()) await channel.send({ embeds: [new EmbedBuilder().setColor(0xd71920).setTitle(title).addFields(fields).setTimestamp()] });
}

async function sendToChannel(channelId: string, payload: Parameters<Extract<Awaited<ReturnType<typeof client.channels.fetch>>, { send: unknown }>["send"]>[0]) {
  const channel = await client.channels.fetch(channelId);
  if (!channel?.isSendable()) throw new Error(`Configured channel ${channelId} is unavailable or not sendable.`);
  return channel.send(payload);
}

const allocationRoles = [
  { section: "Supervisory Duties", name: "Flight Supervisor", capacity: 2 },
  { section: "Supervisory Duties", name: "Cabin Services Manager", capacity: 1 },
  { section: "Supervisory Duties", name: "Turnaround Coordinator", capacity: 1 },
  { section: "Supervisory Duties", name: "Safety Coordinator", capacity: 1 },
  { section: "Supervisory Duties", name: "Flight Deck Supervisor", capacity: 1 },
  { section: "Supervisory Duties", name: "Duty Manager", capacity: 1 },
  { section: "Departmental Duties", name: "Captain", capacity: 1 },
  { section: "Departmental Duties", name: "First Officer", capacity: 1 },
  { section: "Departmental Duties", name: "Cabin Services", capacity: 6 },
  { section: "Departmental Duties", name: "Airside Operations", capacity: 3 },
  { section: "Departmental Duties", name: "Personal Assistant", capacity: 2 },
  { section: "Departmental Duties", name: "Customer Assistance", capacity: 4 },
] as const;
const totalAllocationCapacity = allocationRoles.reduce((total, role) => total + role.capacity, 0);

const flightEmbed = (flight: Flight) => {
  const departure = Math.floor(new Date(flight.departure).valueOf() / 1000);
  const report = departure - 15 * 60;
  return new EmbedBuilder()
  .setColor(flight.status === "cancelled" ? 0x6b7280 : 0xd71920)
  .setTitle(formatFlightNumber(flight.number))
  .setDescription("All personnel may request a flight role. Dispatchers should verify qualifications and availability before allocating each position.")
  .addFields(
    { name: "Flight Coordinator", value: flight.dispatcherId ? `<@${flight.dispatcherId}>` : "Awaiting dispatcher" },
    { name: "Aircraft Operated", value: flight.aircraft, inline: true },
    { name: "Sector", value: `${flight.origin} to ${flight.destination}`, inline: true },
    { name: "Personnel Duty Report", value: `<t:${report}:F>`, inline: true },
    { name: "Scheduled Departure", value: `<t:${departure}:F>`, inline: true },
    { name: "Flight ID", value: flight.id, inline: true },
  )
  .setFooter({ text: flight.status === "cancelled" ? `Cancelled: ${flight.cancellationReason ?? "No reason"}` : `${flight.allocations.length}/${flight.capacity} positions allocated` });
};

const allocationBoardEmbeds = (flight: Flight) => ["Supervisory Duties", "Departmental Duties"].map(section => {
  const embed = new EmbedBuilder().setColor(0x3c7b91).setTitle(section);
  for (const role of allocationRoles.filter(item => item.section === section)) {
    const assigned = flight.allocations.filter(allocation => allocation.role === role.name);
    const openSlots = Math.max(0, role.capacity - assigned.length);
    const lines = [...assigned.map(allocation => `• <@${allocation.userId}>`), ...Array.from({ length: openSlots }, () => "• *Open position*")];
    embed.addFields({ name: `${role.name} (${assigned.length}/${role.capacity})`, value: lines.join("\n") });
  }
  return embed;
});

async function postDiscipline(title: string, targetId: string, moderatorId: string, reason: string, recordId: string, extra?: string, previousRoles?: string) {
  const bannerName = title.toLowerCase() as "infraction" | "suspension" | "termination";
  if (title === "Termination") {
    const issuedAt = Math.floor(Date.now() / 1000);
    const notice = new EmbedBuilder().setColor(0xd71920).setTitle("<:EKP17:1554203863354179724> Termination").setDescription(
      `> <@${targetId}> has received a termination notice to their personal profile on **<t:${issuedAt}:F>** with their previous roles being ${previousRoles || "No roles recorded"}.`
    ).addFields(
      { name: "Reason", value: reason, inline: true },
      { name: "Reference ID", value: `\`${recordId}\``, inline: true },
      { name: "Issued By", value: `<@${moderatorId}>`, inline: true },
    ).setTimestamp();
    await sendToChannel(channels.discipline, { content: `<@${targetId}>`, embeds: [notice] });
    return;
  }
  const header = new EmbedBuilder().setColor(0xd71920).setImage(`attachment://${bannerName}.png`);
  const notice = new EmbedBuilder().setColor(0xd71920).setTitle(`<:EKP12:1554203763026296952> ${title} Log`).setDescription(
    `The following member has received a penalty to their personal profile following the details below. A member of Human Resources should verify this ${title.toLowerCase()}.`
  ).addFields(
    { name: "Reason", value: reason, inline: true },
    { name: "Reference ID", value: `\`${recordId}\``, inline: true },
    { name: "Issued By", value: `<@${moderatorId}>`, inline: true },
  ).setTimestamp();
  if (extra) notice.addFields({ name: "Details", value: extra });
  await sendToChannel(channels.discipline, { content: `<@${targetId}>`, files: [banner(bannerName)], embeds: [header, notice] });
}

async function notifyDiscipline(targetId: string, title: string, reason: string, recordId: string, extra?: string) {
  const bannerName = title.toLowerCase() as "infraction" | "suspension" | "termination";
  const user = await client.users.fetch(targetId);
  const header = new EmbedBuilder().setColor(0xd71920).setImage(`attachment://${bannerName}.png`);
  const notice = new EmbedBuilder().setColor(0xd71920).setTitle(`${title} Notice`).setDescription(
    `You have received a **${title.toLowerCase()}**.\n\n**Reason:** ${reason}\n\nIf you believe this was issued in error, please open a ticket with staff.\n**Reference ID:** \`${recordId}\``
  ).setTimestamp();
  if (extra) notice.addFields({ name: "Details", value: extra });
  return user.send({ files: [banner(bannerName)], embeds: [header, notice] }).then(() => true).catch(error => { console.warn(`Could not DM ${targetId}:`, error); return false; });
}

function loaEmbed(loa: { id: string; userId: string; start: string; end: string; reason: string; status: "pending" | "approved" | "denied"; reviewerId?: string; reviewReason?: string }) {
  const bannerName: BannerName = loa.status === "pending" ? "loa-submitted" : loa.status === "approved" ? "loa-approved" : "loa-denied";
  const title = loa.status === "pending" ? "Absence Request" : `Absence Request — ${loa.status === "approved" ? "Approved" : "Denied"}`;
  const startTimestamp = Math.floor(new Date(`${loa.start}T00:00:00Z`).valueOf() / 1000);
  const endTimestamp = Math.floor(new Date(`${loa.end}T23:59:59Z`).valueOf() / 1000);
  const duration = `<t:${startTimestamp}:D> to <t:${endTimestamp}:D>`;
  const header = new EmbedBuilder().setColor(0xd71920).setImage(`attachment://${bannerName}.png`);
  const notice = new EmbedBuilder().setColor(0xd71920).setTitle(`<:EKP7:1554203640472805426> ${title}`).setDescription(
    `> <@${loa.userId}> has requested a leave of absence for the duration of **${duration}**. All details for this request have been listed below.`
  ).addFields(
    { name: "Reason", value: loa.reason, inline: true },
    { name: "Reference ID", value: `\`${loa.id}\``, inline: true },
    { name: "Duration", value: duration, inline: true },
    { name: "Notes", value: loa.reviewReason ?? "///", inline: true },
    { name: "Approved By", value: loa.reviewerId ? `<@${loa.reviewerId}>` : "Pending", inline: true },
  );
  return { bannerName, embeds: [header, notice.setTimestamp()] };
}

const loaReviewButtons = (loaId: string, disabled = false) => new ActionRowBuilder<ButtonBuilder>().addComponents(
  new ButtonBuilder().setCustomId(`loa-review:approved:${loaId}`).setLabel("Approve").setStyle(ButtonStyle.Success).setDisabled(disabled),
  new ButtonBuilder().setCustomId(`loa-review:denied:${loaId}`).setLabel("Deny").setStyle(ButtonStyle.Danger).setDisabled(disabled),
);

async function dmLoaUpdate(userId: string, loa: Parameters<typeof loaEmbed>[0]) {
  const user = await client.users.fetch(userId);
  const { bannerName, embeds } = loaEmbed(loa);
  return user.send({ content: loa.status === "pending" ? "Your leave-of-absence request was submitted for review." : `Your leave-of-absence request has been ${loa.status}.`, files: [banner(bannerName)], embeds })
    .then(() => true)
    .catch(error => { console.warn(`Could not DM LOA update to ${userId}:`, error); return false; });
}

async function createFlightEvent(flight: Flight) {
  const start = new Date(flight.departure);
  if (start.valueOf() <= Date.now()) throw new Error("The flight departure must be in the future to create a scheduled event.");
  const guild = await client.guilds.fetch(mainGuildId);
  const imageIndex = [...flight.id].reduce((total, character) => total + character.charCodeAt(0), 0) % eventImages.length;
  const image = await readFile(fileURLToPath(eventImages[imageIndex]));
  return guild.scheduledEvents.create({
    name: formatFlightNumber(flight.number).slice(0, 100),
    description: `<:EKtail:1457013383575376126> **${formatFlightNumber(flight.number)}** has been scheduled to depart from __${airportDisplayName(flight.origin)}__ flying onboard our ${flight.aircraft}. Passengers are recommended to join 15 minutes before the departure time.\n-# Services include a full selection of all premium classes, lounge access and upgrades purchased through our Skywards Loyalty Programme.`,
    image,
    scheduledStartTime: start,
    scheduledEndTime: new Date(start.valueOf() + 3 * 60 * 60 * 1000),
    privacyLevel: GuildScheduledEventPrivacyLevel.GuildOnly,
    entityType: GuildScheduledEventEntityType.External,
    entityMetadata: { location: `${flight.origin} → ${flight.destination}` },
    reason: `Emirates Core flight ${flight.id} claimed`,
  });
}

async function setStatusRoles(member: GuildMember, status: "active" | "suspended" | "terminated") {
  const verified = process.env.VERIFIED_ROLE_ID, suspended = process.env.SUSPENDED_ROLE_ID, terminated = process.env.TERMINATED_ROLE_ID;
  const remove = [verified, suspended, terminated].filter((id): id is string => Boolean(id));
  if (remove.length) await member.roles.remove(remove.filter(id => member.roles.cache.has(id))).catch(() => undefined);
  const add = status === "active" ? verified : status === "suspended" ? suspended : terminated;
  if (add) await member.roles.add(add);
}

let serverCheckRunning = false;
async function runServerCheck() {
  if (serverCheckRunning || !client.isReady()) return;
  serverCheckRunning = true;
  try {
    const guilds = client.guilds.cache.map(guild => ({
      id: guild.id,
      name: guild.name,
      available: guild.available,
      members: guild.memberCount,
    }));
    const uptimeSeconds = Math.floor(process.uptime());
    const record = {
      checkedAt: new Date().toISOString(),
      status: client.ws.status === 0 ? "Online" : `Gateway state ${client.ws.status}`,
      pingMs: Math.round(client.ws.ping),
      uptimeSeconds,
      guilds,
    };
    console.log("Discord server check:", JSON.stringify(record));
    const channelId = process.env.HEALTH_LOG_CHANNEL_ID || process.env.AUDIT_CHANNEL_ID;
    if (channelId) {
      const serverLines = guilds.map(guild => `${guild.available ? "Online" : "Unavailable"} — **${guild.name}** (${guild.members} members)`).join("\n") || "No connected servers";
      await sendToChannel(channelId, { embeds: [new EmbedBuilder().setColor(guilds.every(guild => guild.available) ? 0x2e8b57 : 0xd71920).setTitle("Emirates Core Server Check").addFields(
        { name: "Bot Status", value: record.status, inline: true },
        { name: "Gateway Latency", value: `${record.pingMs} ms`, inline: true },
        { name: "Uptime", value: `${Math.floor(uptimeSeconds / 3600)}h ${Math.floor((uptimeSeconds % 3600) / 60)}m`, inline: true },
        { name: "Connected Servers", value: serverLines.slice(0, 1024) },
      ).setTimestamp()] });
    }
  } catch (error) {
    console.error("Discord server check failed:", error);
  } finally {
    serverCheckRunning = false;
  }
}

client.once(Events.ClientReady, ready => {
  console.log(`Emirates Core online as ${ready.user.tag}`);
  void runServerCheck();
  setInterval(() => void runServerCheck(), 6 * 60 * 60 * 1000).unref();
});
client.on(Events.Error, error => console.error("Discord client error:", error));
client.on("interactionCreate", async interaction => {
  if (interaction.isAutocomplete() && interaction.commandName === "flights-allocate") {
    const query = interaction.options.getFocused().toLowerCase();
    const choices = store.snapshot().flights
      .filter(flight => flight.status === "scheduled" && Boolean(flight.dispatcherId))
      .filter(flight => `${flight.number} ${flight.origin} ${flight.destination} ${flight.id}`.toLowerCase().includes(query))
      .sort((a, b) => new Date(a.departure).valueOf() - new Date(b.departure).valueOf())
      .slice(0, 25)
      .map(flight => ({
        name: `${formatFlightNumber(flight.number)} | ${flight.origin} to ${flight.destination} | ${new Date(flight.departure).toLocaleString("en-GB", { timeZone: "Europe/London", dateStyle: "medium", timeStyle: "short" })}`.slice(0, 100),
        value: flight.id,
      }));
    await interaction.respond(choices).catch(error => console.warn("Could not send flight autocomplete choices:", error));
    return;
  }
  if (interaction.isChatInputCommand() && interaction.commandName === "personnel-verification") {
    if (!interaction.inGuild() || interaction.channelId !== verificationRequestChannelId) {
      await interaction.reply({ content: `Personnel verification requests must be submitted in <#${verificationRequestChannelId}>.`, flags: MessageFlags.Ephemeral });
      return;
    }
    const modal = new ModalBuilder()
      .setCustomId("personnel-verification-form")
      .setTitle("Personnel Verification")
      .addComponents(
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder().setCustomId("roblox-username").setLabel("Roblox username").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(50),
        ),
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder().setCustomId("roleplay-name").setLabel("Roleplay name").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(100),
        ),
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder().setCustomId("department").setLabel("Requested department").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(100),
        ),
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder().setCustomId("email").setLabel("Email address").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(254),
        ),
      );
    await interaction.showModal(modal);
    return;
  }
  if (interaction.isModalSubmit() && interaction.customId === "personnel-verification-form") {
    try {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      if (!interaction.inGuild() || interaction.channelId !== verificationRequestChannelId) throw new Error(`Personnel verification requests must be submitted in <#${verificationRequestChannelId}>.`);
      const robloxUsername = interaction.fields.getTextInputValue("roblox-username").trim();
      const roleplayName = interaction.fields.getTextInputValue("roleplay-name").trim();
      const department = interaction.fields.getTextInputValue("department").trim();
      const email = interaction.fields.getTextInputValue("email").trim();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("Enter a valid email address.");
      const discordUser = interaction.user;
      const reviewButtons = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId(`personnel-verify:approve:${discordUser.id}`).setLabel("Approve").setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId(`personnel-verify:decline:${discordUser.id}`).setLabel("Decline").setStyle(ButtonStyle.Danger),
      );
      await sendToChannel(channels.verification, {
        content: "<@&1481786070428291238>",
        allowedMentions: { roles: ["1481786070428291238"] },
        embeds: [new EmbedBuilder().setColor(0xd71920).setTitle(
          "<:EKP12:1554203763026296952> Verification Request"
        ).setDescription(
          `> <@${discordUser.id}> has requested verification to be given access to the Workforce Server. All details are listed below.`
        ).addFields(
          { name: "Roblox Username", value: robloxUsername, inline: true },
          { name: "Discord ID", value: `\`${discordUser.id}\``, inline: true },
          { name: "Roleplay Name", value: roleplayName, inline: true },
          { name: "Department", value: department, inline: true },
          { name: "Email", value: email, inline: true },
        ).setTimestamp()],
        components: [reviewButtons],
      });
      await interaction.editReply("Your verification request was submitted for review.");
    } catch (error) {
      console.error(error);
      if (interaction.deferred || interaction.replied) await interaction.editReply(`❌ ${error instanceof Error ? error.message : "Something went wrong."}`).catch(() => undefined);
    }
    return;
  }
  if (interaction.isButton() && interaction.customId.startsWith("personnel-verify:")) {
    try {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      if (!interaction.inGuild()) throw new Error("Verification requests can only be reviewed in a server.");
      const reviewer = await interaction.guild!.members.fetch(interaction.user.id);
      if (!isAdmin(reviewer)) throw new Error("You need an administrator role to review verification requests.");
      const [, decision, targetId] = interaction.customId.split(":");
      if (!targetId || !["approve", "decline"].includes(decision)) throw new Error("Invalid verification review action.");
      if (decision === "decline") {
        const disabled = new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder().setCustomId(`personnel-verify:approve:${targetId}`).setLabel("Approve").setStyle(ButtonStyle.Success).setDisabled(true),
          new ButtonBuilder().setCustomId(`personnel-verify:decline:${targetId}`).setLabel("Decline").setStyle(ButtonStyle.Danger).setDisabled(true),
        );
        await interaction.message.edit({ components: [disabled] });
        await client.users.fetch(targetId).then(user => user.send("Your Emirates personnel verification request was declined.")).catch(() => undefined);
        await interaction.editReply("Verification request declined and the applicant was notified.");
        return;
      }
      const rolePicker = new ActionRowBuilder<RoleSelectMenuBuilder>().addComponents(
        new RoleSelectMenuBuilder()
          .setCustomId(`personnel-roles:${targetId}:${interaction.message.id}`)
          .setPlaceholder("Select the roles to give this user")
          .setMinValues(1)
          .setMaxValues(10),
      );
      await interaction.editReply({ content: `Choose the roles to assign to <@${targetId}>.`, components: [rolePicker] });
    } catch (error) {
      console.error(error);
      if (interaction.deferred || interaction.replied) await interaction.editReply(`❌ ${error instanceof Error ? error.message : "Something went wrong."}`).catch(() => undefined);
    }
    return;
  }
  if (interaction.isRoleSelectMenu() && interaction.customId.startsWith("personnel-roles:")) {
    try {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      if (!interaction.inGuild()) throw new Error("Verification requests can only be reviewed in a server.");
      const reviewer = await interaction.guild!.members.fetch(interaction.user.id);
      if (!isAdmin(reviewer)) throw new Error("You need an administrator role to approve verification requests.");
      const [, targetId, reviewMessageId] = interaction.customId.split(":");
      const target = await interaction.guild!.members.fetch(targetId);
      const botMember = interaction.guild!.members.me;
      const selectedRoles = interaction.values.map(id => interaction.guild!.roles.cache.get(id)).filter(Boolean);
      if (!selectedRoles.length) throw new Error("Select at least one available role.");
      if (!botMember || selectedRoles.some(role => role!.managed || role!.position >= botMember.roles.highest.position)) {
        throw new Error("One or more selected roles cannot be managed by the bot.");
      }
      await setStatusRoles(target, "active");
      await target.roles.add([...selectedRoles.map(role => role!.id), verifiedMemberRole]);
      await store.update(db => {
        db.profiles[target.id] = {
          userId: target.id,
          verified: true,
          status: "active",
          department: selectedRoles.map(role => role!.name).join(", "),
          departmentRoleId: selectedRoles[0]!.id,
          verifiedAt: new Date().toISOString(),
        };
      });
      const reviewChannel = await client.channels.fetch(channels.verification);
      if (reviewChannel?.isTextBased()) {
        const message = await (reviewChannel as TextChannel).messages.fetch(reviewMessageId).catch(() => null);
        if (message) {
          const disabled = new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder().setCustomId(`personnel-verify:approve:${targetId}`).setLabel("Approved").setStyle(ButtonStyle.Success).setDisabled(true),
            new ButtonBuilder().setCustomId(`personnel-verify:decline:${targetId}`).setLabel("Decline").setStyle(ButtonStyle.Danger).setDisabled(true),
          );
          await message.edit({ components: [disabled] });
        }
      }
      await client.users.fetch(targetId).then(user => user.send(`Your Emirates personnel verification was approved. You received: ${selectedRoles.map(role => role!.name).join(", ")}.`)).catch(() => undefined);
      await interaction.editReply(`<@${targetId}> was verified and received ${selectedRoles.map(role => role!.toString()).join(", ")}.`);
    } catch (error) {
      console.error(error);
      if (interaction.deferred || interaction.replied) await interaction.editReply(`❌ ${error instanceof Error ? error.message : "Something went wrong."}`).catch(() => undefined);
    }
    return;
  }
  if (interaction.isButton() && interaction.customId.startsWith("loa-review:")) {
    try {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      if (!interaction.inGuild()) throw new Error("LOA requests can only be reviewed in a server.");
      const member = await interaction.guild!.members.fetch(interaction.user.id);
      if (!isAdmin(member)) throw new Error("You need an administrator role to review LOA requests.");
      const [, decisionValue, loaId] = interaction.customId.split(":");
      const decision = decisionValue as "approved" | "denied";
      if (!loaId || !["approved", "denied"].includes(decision)) throw new Error("Invalid LOA review action.");
      await store.update(db => {
        const loa = db.loas.find(item => item.id === loaId);
        if (!loa) throw new Error("LOA not found.");
        if (loa.status !== "pending") throw new Error("This LOA has already been reviewed.");
        loa.status = decision;
        loa.reviewerId = interaction.user.id;
        loa.reviewReason = decision === "approved" ? "Approved through the LOA review controls." : "Denied through the LOA review controls.";
      });
      const loa = store.snapshot().loas.find(item => item.id === loaId)!;
      const { bannerName, embeds } = loaEmbed(loa);
      await interaction.message.edit({ attachments: [], files: [banner(bannerName)], embeds, components: [loaReviewButtons(loaId, true)] });
      const dmDelivered = await dmLoaUpdate(loa.userId, loa);
      await interaction.editReply(`LOA **${loaId}** ${decision}. The original request was updated and the controls were disabled. DM ${dmDelivered ? "delivered" : "could not be delivered"}.`);
    } catch (error) {
      console.error(error);
      if (interaction.deferred || interaction.replied) await interaction.editReply(`❌ ${error instanceof Error ? error.message : "Something went wrong."}`).catch(() => undefined);
    }
    return;
  }
  if (interaction.isButton() && interaction.customId.startsWith("claim-flight:")) {
    try {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      if (!interaction.inGuild()) throw new Error("Flights can only be claimed in the Emirates server.");
      const member = await interaction.guild!.members.fetch(interaction.user.id);
      if (!isStaff(member)) throw new Error("You need a staff role to claim a flight.");
      const flightId = interaction.customId.slice("claim-flight:".length);
      const current = store.snapshot().flights.find(f => f.id === flightId);
      if (!current) throw new Error("Flight not found.");
      if (current.status !== "scheduled") throw new Error("This flight has been cancelled.");
      if (current.dispatcherId) throw new Error(`This flight is already claimed by <@${current.dispatcherId}>.`);

      const operations = await client.channels.fetch(channels.flightOperations);
      if (!operations || operations.type !== ChannelType.GuildText) throw new Error("The configured flight operations channel must be a standard text channel.");
      const thread = await operations.threads.create({ name: `${formatFlightNumber(current.number)} • ${current.origin}-${current.destination}`, autoArchiveDuration: 1440, reason: `Flight ${current.id} claimed by ${interaction.user.tag}` });
      await store.update(db => { const flight = db.flights.find(f => f.id === flightId); if (!flight || flight.dispatcherId) throw new Error("This flight was claimed at the same time by someone else."); flight.dispatcherId = interaction.user.id; flight.threadId = thread.id; });
      let claimed = store.snapshot().flights.find(f => f.id === flightId)!;
      let eventNotice = "";
      try {
        const event = await createFlightEvent(claimed);
        await store.update(db => { const flight = db.flights.find(f => f.id === flightId); if (flight) flight.eventId = event.id; });
        claimed = store.snapshot().flights.find(f => f.id === flightId)!;
        eventNotice = " A scheduled event was created in the main Emirates server.";
      } catch (error) {
        console.error("Could not create scheduled event:", error);
        eventNotice = " The flight was claimed, but the scheduled event could not be created; check the bot's Manage Events permission and departure time.";
      }
      const allocationMessage = await thread.send({ content: `<@${interaction.user.id}> has claimed dispatch for this flight.`, embeds: [flightEmbed(claimed), ...allocationBoardEmbeds(claimed)] });
      await store.update(db => { const flight = db.flights.find(f => f.id === flightId); if (flight) flight.allocationMessageId = allocationMessage.id; });
      await interaction.message.edit({ embeds: [flightEmbed(claimed)], components: [new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setCustomId(`claim-flight:${flightId}`).setLabel("Claimed").setStyle(ButtonStyle.Secondary).setDisabled(true))] });
      await interaction.editReply(`You claimed **${formatFlightNumber(claimed.number)}**. Continue in <#${thread.id}>.${eventNotice}`);
    } catch (error) {
      console.error(error);
      if (interaction.deferred || interaction.replied) await interaction.editReply(`❌ ${error instanceof Error ? error.message : "Something went wrong."}`).catch(() => undefined);
    }
    return;
  }
  if (!interaction.isChatInputCommand() || !interaction.inGuild()) return;
  try {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  } catch (error) {
    // During a zero-downtime deploy, two bot instances can briefly receive the
    // same interaction. The first acknowledges it and Discord rejects the other.
    console.warn("Could not acknowledge interaction; it may already be handled:", error);
    return;
  }
  try {
    const member = await interaction.guild!.members.fetch(interaction.user.id);
    const adminOnly = new Set(["infract", "suspend", "terminate", "verify", "promote", "role", "embed", "profile"]);
    const staffOnly = new Set(["create-flight", "cancel-flight", "flights-allocate"]);
    if (adminOnly.has(interaction.commandName) && !isAdmin(member)) throw new Error("You need an administrator role to use this command.");
    if (staffOnly.has(interaction.commandName) && !isStaff(member)) throw new Error("You need a staff role to use this command.");

    const now = new Date().toISOString();
    if (interaction.commandName === "infract") {
      const target = interaction.options.getUser("user", true), id = newId("INF");
      const record = { id, userId: target.id, moderatorId: interaction.user.id, reason: interaction.options.getString("reason", true), createdAt: now };
      await store.update(db => db.infractions.push(record));
      const [, dmDelivered] = await Promise.all([postDiscipline("Infraction", target.id, interaction.user.id, record.reason, id), notifyDiscipline(target.id, "Infraction", record.reason, id)]);
      await interaction.editReply(`Infraction **${id}** recorded for ${target}. DM ${dmDelivered ? "delivered" : "could not be delivered (the member may have DMs disabled)"}.`);
    } else if (interaction.commandName === "suspend" || interaction.commandName === "terminate") {
      const target = interaction.options.getMember("user") as GuildMember, action = interaction.commandName;
      const until = action === "suspend" ? durationUntil(interaction.options.getString("duration")) : undefined;
      const reason = interaction.options.getString("reason", true), id = newId(action === "suspend" ? "SUS" : "TER");
      const previousRoles = target.roles.cache
        .filter(role => role.id !== interaction.guildId)
        .sort((a, b) => b.position - a.position)
        .map(role => `<@&${role.id}>`)
        .join(", ") || "No roles recorded";
      await setStatusRoles(target, action === "suspend" ? "suspended" : "terminated");
      await store.update(db => { db.actions.push({ id, userId: target.id, moderatorId: interaction.user.id, action, reason, until, createdAt: now }); db.profiles[target.id] = { ...(db.profiles[target.id] ?? { userId: target.id, verified: false }), status: action === "suspend" ? "suspended" : "terminated" }; });
      const details = until ? `Suspended until <t:${Math.floor(new Date(until).valueOf() / 1000)}:F>` : undefined;
      const [, dmDelivered] = await Promise.all([postDiscipline(action === "suspend" ? "Suspension" : "Termination", target.id, interaction.user.id, reason, id, details, previousRoles), notifyDiscipline(target.id, action === "suspend" ? "Suspension" : "Termination", reason, id, details)]);
      const kicked: string[] = [], failed: string[] = [];
      if (action === "terminate") {
        for (const guild of client.guilds.cache.values()) {
          if (guild.id === mainGuildId) continue;
          const otherMember = await guild.members.fetch(target.id).catch(() => null);
          if (!otherMember) continue;
          await otherMember.kick(`Emirates Core termination ${id}: ${reason}`).then(() => kicked.push(guild.name)).catch(() => failed.push(guild.name));
        }
      }
      const kickResult = action === "terminate" ? ` Removed from ${kicked.length} other server(s).${failed.length ? ` Could not remove from: ${failed.join(", ")}.` : ""}` : "";
      await interaction.editReply(`${target} has been ${action === "suspend" ? "suspended" : "terminated"}. Record: **${id}**. DM ${dmDelivered ? "delivered" : "could not be delivered"}.${kickResult}`);
    } else if (interaction.commandName === "verify") {
      const target = interaction.options.getMember("user") as GuildMember;
      const department = interaction.options.getRole("department", true);
      if (!departmentRoles.has(department.id)) throw new Error("Select one of the approved department roles.");
      const departmentRole = interaction.guild!.roles.cache.get(department.id);
      const memberRole = interaction.guild!.roles.cache.get(verifiedMemberRole);
      if (!departmentRole || !memberRole) throw new Error("The selected department roles are not available in this server.");
      await setStatusRoles(target, "active");
      await target.roles.add([departmentRole, memberRole]);
      await store.update(db => { db.profiles[target.id] = { userId: target.id, verified: true, status: "active", department: department.name, departmentRoleId: department.id, verifiedAt: now }; });
      await interaction.editReply(`${target} is now verified for ${departmentRole} and has received ${memberRole}.`);
    } else if (interaction.commandName === "promote") {
      const target = interaction.options.getMember("user") as GuildMember;
      const selectedRole = interaction.options.getRole("role", true);
      const reason = interaction.options.getString("reason", true);
      const id = newId("PRO");
      const role = interaction.guild!.roles.cache.get(selectedRole.id);
      if (!role) throw new Error("The selected role is unavailable in this server.");
      if (role.managed) throw new Error("That role is managed by an integration and cannot be assigned manually.");
      if (target.roles.cache.has(role.id)) throw new Error("That member already has the selected role.");
      const botMember = interaction.guild!.members.me;
      if (!botMember || role.position >= botMember.roles.highest.position) throw new Error("The bot's highest role must be above the promotion role.");
      await target.roles.add(role, `Promoted by ${interaction.user.tag}: ${reason}`);
      await store.update(db => db.promotions.push({ id, userId: target.id, moderatorId: interaction.user.id, roleId: role.id, roleName: role.name, reason, createdAt: now }));
      const dmDelivered = await target.send({ embeds: [new EmbedBuilder().setColor(0xd4af37).setTitle("Promotion Notice").setDescription(
        `You have been promoted to ${role}.\n\n**Reason:** ${reason}\n**Reference ID:** \`${id}\``
      ).setTimestamp()] }).then(() => true).catch(error => { console.warn(`Could not DM promotion to ${target.id}:`, error); return false; });
      await sendToChannel(channels.promotions, { content: `<@${target.id}>`, embeds: [new EmbedBuilder().setColor(0xd4af37).setTitle("<:EKP12:1554203763026296952> Promotion Log").setDescription(
        "The following member has received a Promotion to their personal profile following the details below. A member of Human Resources should verify this Promotion."
      ).addFields(
        { name: "Reason", value: reason, inline: true },
        { name: "Reference ID", value: `\`${id}\``, inline: true },
        { name: "Dealt By", value: `<@${interaction.user.id}>`, inline: true },
      ).setTimestamp()] });
      await interaction.editReply(`${target} was promoted to ${role}. Record: **${id}**. DM ${dmDelivered ? "delivered" : "could not be delivered"}.`);
    } else if (interaction.commandName === "role") {
      const target = interaction.options.getMember("user") as GuildMember;
      const selectedRole = interaction.options.getRole("role", true);
      const action = interaction.options.getString("action", true) as "add" | "remove";
      const role = interaction.guild!.roles.cache.get(selectedRole.id);
      if (!role) throw new Error("The selected role is unavailable in this server.");
      if (role.id === interaction.guildId || role.managed) throw new Error("That role cannot be managed manually.");
      const botMember = interaction.guild!.members.me;
      if (!botMember || role.position >= botMember.roles.highest.position) throw new Error("The bot's highest role must be above the selected role.");
      if (action === "add") {
        if (target.roles.cache.has(role.id)) throw new Error("That member already has the selected role.");
        await target.roles.add(role, `Role added by ${interaction.user.tag}`);
      } else {
        if (!target.roles.cache.has(role.id)) throw new Error("That member does not have the selected role.");
        await target.roles.remove(role, `Role removed by ${interaction.user.tag}`);
      }
      await audit(`Role ${action === "add" ? "added" : "removed"}`, [
        { name: "Member", value: `<@${target.id}>`, inline: true },
        { name: "Role", value: `<@&${role.id}>`, inline: true },
        { name: "Actioned By", value: `<@${interaction.user.id}>`, inline: true },
      ]);
      await interaction.editReply(`${role} was ${action === "add" ? "added to" : "removed from"} ${target}.`);
    } else if (interaction.commandName === "embed") {
      const image = interaction.options.getAttachment("image", true);
      if (!image.contentType?.startsWith("image/")) throw new Error("The top attachment must be an image.");
      if (image.size > 10 * 1024 * 1024) throw new Error("The image must be 10 MB or smaller.");
      const colourInput = interaction.options.getString("colour")?.replace(/^#/, "") ?? "D71920";
      if (!/^[0-9A-Fa-f]{6}$/.test(colourInput)) throw new Error("Colour must be a six-digit hex value, such as D71920.");
      const colour = Number.parseInt(colourInput, 16);
      const destinationId = interaction.options.getChannel("channel")?.id ?? interaction.channelId;
      const destination = await client.channels.fetch(destinationId);
      if (!destination?.isSendable()) throw new Error("The selected destination cannot receive messages.");
      const imageResponse = await fetch(image.url);
      if (!imageResponse.ok) throw new Error("The uploaded image could not be downloaded.");
      const imageBuffer = Buffer.from(await imageResponse.arrayBuffer());
      const extension = image.contentType === "image/jpeg" ? "jpg" : image.contentType.split("/")[1]?.replace("+xml", "") || "png";
      const attachmentName = `embed-top.${extension}`;
      const secondary = new EmbedBuilder().setColor(colour).setTitle(interaction.options.getString("title", true)).setDescription(interaction.options.getString("description", true));
      const footer = interaction.options.getString("footer");
      if (footer) secondary.setFooter({ text: footer });
      await destination.send({
        files: [new AttachmentBuilder(imageBuffer, { name: attachmentName })],
        embeds: [new EmbedBuilder().setColor(colour).setImage(`attachment://${attachmentName}`), secondary],
      });
      await interaction.editReply(`Embed sent in <#${destination.id}>.`);
    } else if (interaction.commandName === "create-flight") {
      const id = newId("FLT"), departure = parseDate(interaction.options.getString("departure", true)).toISOString();
      const flight = { id, number: formatFlightNumber(interaction.options.getString("number", true)), origin: formatAirportInput(interaction.options.getString("origin", true)), destination: formatAirportInput(interaction.options.getString("destination", true)), departure, aircraft: interaction.options.getString("aircraft", true), capacity: totalAllocationCapacity, status: "scheduled" as const, allocations: [] };
      if (flight.origin === flight.destination) throw new Error("Origin and destination must be different.");
      await store.update(db => { if (db.flights.some(f => f.number === flight.number && f.departure === departure && f.status === "scheduled" && f.claimMessageId)) throw new Error("That flight is already scheduled."); db.flights.push(flight); });
      let message;
      try {
        message = await sendToChannel(channels.flightBoard, { embeds: [flightEmbed(flight)], components: [new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setCustomId(`claim-flight:${id}`).setLabel("Claim flight").setStyle(ButtonStyle.Primary))] });
      } catch (error) {
        await store.update(db => { const index = db.flights.findIndex(f => f.id === id); if (index >= 0) db.flights.splice(index, 1); });
        throw error;
      }
      await store.update(db => { const saved = db.flights.find(f => f.id === id); if (saved) saved.claimMessageId = message.id; });
      await interaction.editReply(`Flight **${flight.number}** created in <#${channels.flightBoard}> (${flight.origin} → ${flight.destination}). ID: **${id}**.`);
    } else if (interaction.commandName === "cancel-flight") {
      const id = interaction.options.getString("flight-id", true), reason = interaction.options.getString("reason", true);
      await store.update(db => { const flight = db.flights.find(f => f.id === id); if (!flight) throw new Error("Flight not found."); if (flight.status === "cancelled") throw new Error("Flight is already cancelled."); flight.status = "cancelled"; flight.cancellationReason = reason; });
      await audit("Flight cancelled", [{ name: "ID", value: id }, { name: "Reason", value: reason }]);
      await interaction.editReply(`Flight **${id}** cancelled.`);
    } else if (interaction.commandName === "loa") {
      const sub = interaction.options.getSubcommand();
      if (sub === "submit") {
        const start = interaction.options.getString("start", true), end = interaction.options.getString("end", true), startDate = parseDate(start), endDate = parseDate(end);
        if (endDate < startDate) throw new Error("LOA end date cannot be before its start date.");
        const id = newId("LOA"), reason = interaction.options.getString("reason", true);
        const loa = { id, userId: interaction.user.id, start, end, reason, status: "pending" as const, createdAt: now };
        const { bannerName, embeds } = loaEmbed(loa);
        const message = await sendToChannel(channels.loa, { content: `<@${interaction.user.id}>`, files: [banner(bannerName)], embeds, components: [loaReviewButtons(id)] });
        await store.update(db => db.loas.push({ ...loa, channelId: channels.loa, messageId: message.id }));
        const dmDelivered = await dmLoaUpdate(interaction.user.id, loa);
        await interaction.editReply(`Your LOA request was submitted for review. ID: **${id}**. DM ${dmDelivered ? "delivered" : "could not be delivered"}.`);
      }
    } else if (interaction.commandName === "profile") {
      const target = interaction.options.getUser("user") ?? interaction.user, db = store.snapshot();
      const profile = db.profiles[target.id] ?? { userId: target.id, verified: false, status: "active" as const };
      const infractions = db.infractions.filter(i => i.userId === target.id);
      const allocations = db.flights.flatMap(f => f.allocations.filter(a => a.userId === target.id).map(a => `${formatFlightNumber(f.number)}: ${a.role}`));
      const embed = new EmbedBuilder().setColor(0xd71920).setTitle(`${target.username}'s profile`).setThumbnail(target.displayAvatarURL()).addFields(
        { name: "Verified", value: profile.verified ? "Yes" : "No", inline: true }, { name: "Status", value: profile.status, inline: true }, { name: "Department", value: profile.department ?? "Not assigned", inline: true }, { name: "Infractions", value: String(infractions.length), inline: true }, { name: "Flight allocations", value: allocations.slice(0, 10).join("\n") || "None" }
      );
      await interaction.editReply({ embeds: [embed] });
    } else if (interaction.commandName === "flights-allocate") {
      const flightId = interaction.options.getString("flight-id", true), target = interaction.options.getUser("user", true), role = interaction.options.getString("role", true);
      const roleDefinition = allocationRoles.find(item => item.name === role);
      if (!roleDefinition) throw new Error("That allocation role is not supported.");
      await store.update(db => { const flight = db.flights.find(f => f.id === flightId); if (!flight) throw new Error("Flight not found."); if (flight.status !== "scheduled") throw new Error("Cannot allocate to a cancelled flight."); if (!flight.dispatcherId) throw new Error("This flight must be claimed before personnel can be allocated."); if (flight.allocations.some(a => a.userId === target.id)) throw new Error("That member is already allocated to this flight."); if (flight.allocations.filter(a => a.role === role).length >= roleDefinition.capacity) throw new Error(`All ${role} positions are already filled.`); flight.allocations.push({ userId: target.id, role, allocatedBy: interaction.user.id, createdAt: now }); });
      const updatedFlight = store.snapshot().flights.find(f => f.id === flightId)!;
      if (updatedFlight.threadId) {
        const thread = await client.channels.fetch(updatedFlight.threadId).catch(() => null);
        if (thread?.isThread() && updatedFlight.allocationMessageId) {
          const allocationMessage = await thread.messages.fetch(updatedFlight.allocationMessageId).catch(() => null);
          if (allocationMessage) await allocationMessage.edit({ content: `<@${updatedFlight.dispatcherId}> is coordinating this flight. Last updated by <@${interaction.user.id}>.`, embeds: [flightEmbed(updatedFlight), ...allocationBoardEmbeds(updatedFlight)] });
        }
      }
      await interaction.editReply(`${target} allocated to **${flightId}** as **${role}**.`);
    }
  } catch (error) {
    console.error(error);
    await interaction.editReply(`❌ ${error instanceof Error ? error.message : "Something went wrong."}`);
  }
});

await store.init();
if (process.env.PORT) {
  const port = Number(process.env.PORT);
  createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    const sendJson = (status: number, body: unknown) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    };

    if (url.pathname === "/health") {
      sendJson(200, { status: "ok", bot: client.user?.tag ?? "starting" });
      return;
    }

    if (url.pathname === "/api/roles" && request.method === "GET") {
      const secret = process.env.PORTAL_API_SECRET;
      if (!secret || request.headers.authorization !== `Bearer ${secret}`) {
        sendJson(401, { error: "Unauthorized" });
        return;
      }
      if (!client.isReady()) {
        sendJson(503, { error: "Discord bot is still starting" });
        return;
      }

      const discordId = url.searchParams.get("discordId")?.trim() ?? "";
      if (!/^\d{17,20}$/.test(discordId)) {
        sendJson(400, { error: "A valid Discord member ID is required" });
        return;
      }

      try {
        const guild = await client.guilds.fetch(guildId);
        const member = await guild.members.fetch(discordId);
        const memberRoles = member.roles.cache
          .filter(role => role.id !== guild.id && !role.managed)
          .sort((left, right) => right.position - left.position)
          .map(role => ({ id: role.id, name: role.name, position: role.position }));

        sendJson(200, {
          discordId,
          displayName: member.displayName,
          primaryRole: memberRoles[0]?.name ?? "Crew Member",
          roles: memberRoles.map(role => role.name),
          roleIds: memberRoles.map(role => role.id),
        });
      } catch (error) {
        console.warn(`Could not fetch Discord roles for ${discordId}:`, error);
        sendJson(404, { error: "Member was not found in the Emirates crew server" });
      }
      return;
    }

    sendJson(404, { error: "Not found" });
  }).listen(port, "0.0.0.0", () => console.log(`Health and portal API listening on port ${port}`));
}
startSupabaseBridge(client, channels, store);
await client.login(token);

const rest = new REST({ version: "10" }).setToken(token);
for (const commandGuildId of commandGuildIds) {
  try {
    await rest.put(Routes.applicationGuildCommands(clientId, commandGuildId), { body: commands });
    console.log(`Registered commands in guild ${commandGuildId}`);
  } catch (error) {
    console.error(`Could not register commands in guild ${commandGuildId}; make sure the bot is invited there:`, error);
  }
}
