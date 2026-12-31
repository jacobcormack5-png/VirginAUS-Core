import "dotenv/config";
// Snowflakes are strings throughout the portal and Discord gateway.
// Older Railway deployments may still have IDs from another airline.
// Activate the overrides together, after reviewing the complete set.
export function discordSettings(env: NodeJS.ProcessEnv) {
  const enabled = env.VCREW_USE_ENV_IDS?.trim().toLowerCase() === "true";
  const value = (key: string) => (enabled ? env[key]?.trim() : undefined);
  function id(key: string, fallback: string) {
    const raw = value(key) || fallback;
    if (!/^\d{17,20}$/.test(raw)) throw Error("Invalid Discord ID in " + key);
    return raw;
  }
  const list = value("DEPARTMENT_ROLE_IDS");
  const mapped = list
    ? list.split(",").map((s) => s.trim())
    : [
        id("GROUND_CREW_ROLE_ID", "1585474376806047937"),
        id("CABIN_CREW_ROLE_ID", "1585474324171595907"),
        id("FLIGHT_CREW_ROLE_ID", "1585474325484544122"),
      ];
  if (mapped.length !== 3 || new Set(mapped).size !== 3 || mapped.some((n) => !/^\d{17,20}$/.test(n)))
    throw Error("DEPARTMENT_ROLE_IDS must contain three distinct IDs in Ground, Cabin, Flight order.");

  const settings = {
    guilds: {
      main: id("MAIN_GUILD_ID", "1551189817319104562"),
      workforce: id("DISCORD_GUILD_ID", "1584461179898568787"),
      operations: id("OPERATIONS_GUILD_ID", "1584243371168501832"),
      commercial: id("COMMERCIAL_GUILD_ID", "1576224144704413788"),
    },
    roles: {
      suspended: id("SUSPENDED_ROLE_ID", "1587887550541070346"),
      ground: mapped[0],
      cabin: mapped[1],
      flight: mapped[2],
      verified: id("VERIFIED_MEMBER_ROLE_ID", id("VERIFIED_ROLE_ID", "1585475292120612955")),
      management: id("MANAGEMENT_ROLE_ID", "1585227519693562027"),
      review: id("ABSENCE_REVIEW_ROLE_ID", "1584871895675830412"),
    },
    channels: {
      discipline: id("DISCIPLINE_CHANNEL_ID", "1587829760107741368"),
      allocations: id("ALLOCATION_LOG_CHANNEL_ID", "1587829452203753533"),
      creation: id("FLIGHT_LOG_CHANNEL_ID", "1587888253493575872"),
      absence: id("LOA_CHANNEL_ID", "1587888406015246407"),
      itinerary: id("FLIGHT_BOARD_CHANNEL_ID", "1573306715112476682"),
    },
  } as const;

  const staff = new Set<string>([settings.roles.verified]);
  for (const role of (value("STAFF_ROLE_IDS") || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)) {
    if (!/^\d{17,20}$/.test(role)) throw Error("Invalid Discord ID in STAFF_ROLE_IDS");
    staff.add(role);
  }
  return {
    ...settings,
    staff,
    updates: id("FLIGHT_OPERATIONS_CHANNEL_ID", settings.channels.itinerary),
  };
}

export const virgin = discordSettings(process.env);

export const departments = new Map<string, string>([
  [virgin.roles.ground, "Ground crew"],
  [virgin.roles.cabin, "Cabin crew"],
  [virgin.roles.flight, "Flight crew"],
]);

export const VA = "<:virgin:1554454437739626496>";
const arrow = "> <:redarrow:1554455998050082909>";
export const minute = 60_000;

export type Service = {
  id: string;
  code: string;
  from: string;
  to: string;
  gate: string;
  aircraft: string;
  departure: number;
  createdBy: string;
  eventId?: string;
  host?: string;
  game?: string;
  seats: Record<string, string>;
};
export type Stage = "open" | "closed" | "departed" | "arrived";

export function parseTime(date: string, time: string) {
  if (!/^\d{4}-\d\d-\d\d$/.test(date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time))
    throw Error("Enter a date and time in UTC (YYYY-MM-DD and HH:MM).");
  const stamp = Date.parse(date + "T" + time + ":00Z");
  if (!Number.isFinite(stamp) || new Date(stamp).toISOString().slice(0, 10) !== date)
    throw Error("Enter a valid departure date.");
  return stamp;
}

export function normaliseCode(value: string) {
  const code = value
    .trim()
    .toUpperCase()
    .replace(/^VA\s*/, "");
  if (!/^\d{1,4}[A-Z]?$/.test(code)) throw Error("Enter a flight number such as VA520.");
  return code;
}

export function gameLink(value: string) {
  if (!URL.canParse(value)) throw Error("Enter a valid HTTPS game link.");
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    /[()\s<>]/.test(value) ||
    value.length > 500
  )
    throw Error("Enter a valid HTTPS game link.");
  return url.href;
}

export function stageTimes(departure: number): [Stage, number][] {
  return [
    ["open", departure - 15 * minute],
    ["closed", departure],
    ["departed", departure],
    ["arrived", departure + 15 * minute],
  ];
}

export function itinerary(f: Service) {
  return [
    "## " + VA + " VA" + f.code,
    "# " + f.from + " > " + f.to,
    "",
    "> <:takeoff:1554455290144100513> VA" +
      f.code +
      " will be departing from " +
      f.from +
      " from Gate " +
      f.gate +
      ".",
    "> <:eco:1554455155070468176> <:ecox:1554454955669200926> <:business:1554455465499295755> **Economy, Economy X, Business**",
    "> <:aircraft:1554454842007756851> **Boeing 737-" + f.aircraft + "**",
    "> <:notification:1554454175553814600> **Wifi Onboard**",
    "",
    "> <:click:1554455420351815732> [View flight event](https://discord.com/events/" +
      virgin.guilds.main +
      "/" +
      f.eventId +
      ")",
  ].join("\n");
}

export function announcement(f: Service, stage: Stage) {
  const title = "## " + VA + " VA" + f.code;
  const route = "\n\n# " + f.from + " > " + f.to + "\n\n" + arrow;
  const code = "VA" + f.code;
  const message = {
    open:
      title +
      " | Check in open" +
      route +
      " **Check in for " +
      code +
      " to " +
      f.to +
      " is now open.**\n" +
      arrow +
      " [Join the game](" +
      f.game +
      ")",
    closed: title + " | Check In Closed" + route + " Bag drop for " + code + " is now closed.",
    departed:
      title +
      route +
      " **" +
      code +
      " to " +
      f.to +
      " has now departed. Thank you.**\n\n" +
      arrow +
      " Didn’t get to join? Don’t worry, there are many more flights to come. Join us next time!",
    arrived:
      title +
      "\n\n# " +
      code +
      " from " +
      f.from +
      " has now arrived in " +
      f.to +
      ".\n\n" +
      arrow +
      " Thank you to everyone who joined us. We wish you a pleasant rest of your day, and can’t wait to welcome you onboard whenever you next choose to fly with us.",
  };
  return message[stage];
}

export function disciplineEmbed(type: string, user: string, reason: string, id: string) {
  const penalty = type === "Suspension" ? "a suspension" : type === "Termination" ? "a termination" : "an infraction";
  return {
    color: 0xd71920,
    title: type,
    description: [
      VA + " <@" + user + "> has received " + penalty + ".",
      "",
      "**Reason**",
      reason,
      "",
      "<:14289805411260825801:1584865016384069632> If you think this was a mistake, please open a support ticket and ask for the Chief People Officer.",
    ].join("\n"),
    footer: { text: "Case ID · " + id },
  };
}
export const absenceMessage =
  "<@&" +
  virgin.roles.review +
  "> A new absence request has been submitted, please review it on [VCrew](https://vcrew.vercel.app)";
