import { EmbedBuilder } from "discord.js";
import type { Flight } from "./store.js";

// The flight board is an informational channel, not a dispatcher claim board.
export function flightScheduledEmbed(flight: Pick<Flight, "id" | "number" | "origin" | "destination" | "departure" | "aircraft">) {
  const departure = Math.floor(Date.parse(flight.departure) / 1000);
  const departureText = Number.isFinite(departure) ? `<t:${departure}:F>` : "To be confirmed";
  return new EmbedBuilder()
    .setColor(0xd71920)
    .setTitle("Flight Scheduled")
    .setDescription(`Flight **${flight.number}** has been scheduled.`)
    .addFields(
      { name: "Sector", value: `${flight.origin} → ${flight.destination}` },
      { name: "Aircraft", value: flight.aircraft || "To be confirmed", inline: true },
      { name: "Scheduled Departure", value: departureText, inline: true },
      { name: "Flight ID", value: flight.id, inline: true },
    );
}
