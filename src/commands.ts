import { ChannelType, SlashCommandBuilder, SlashCommandOptionsOnlyBuilder } from "discord.js";

type CommandWithOptions = SlashCommandBuilder | SlashCommandOptionsOnlyBuilder;
const user = (c: CommandWithOptions) => c.addUserOption(o => o.setName("user").setDescription("Discord member").setRequired(true));
const reason = (c: CommandWithOptions) => c.addStringOption(o => o.setName("reason").setDescription("Reason").setRequired(true).setMaxLength(500));

export const commands = [
  reason(user(new SlashCommandBuilder().setName("promote").setDescription("Promote a member to a new role")))
    .addRoleOption(o => o.setName("role").setDescription("Role the member is being promoted to").setRequired(true)),
  user(new SlashCommandBuilder().setName("role").setDescription("Add or remove a member role"))
    .addRoleOption(o => o.setName("role").setDescription("Role to add or remove").setRequired(true))
    .addStringOption(o => o.setName("action").setDescription("Whether to add or remove the role").setRequired(true).addChoices(
      { name: "Add", value: "add" },
      { name: "Remove", value: "remove" },
    )),
  new SlashCommandBuilder().setName("embed").setDescription("Send a two-part embed message")
    .addAttachmentOption(o => o.setName("image").setDescription("Image displayed in the top embed").setRequired(true))
    .addStringOption(o => o.setName("title").setDescription("Title of the secondary embed").setRequired(true).setMaxLength(256))
    .addStringOption(o => o.setName("description").setDescription("Text in the secondary embed").setRequired(true).setMaxLength(4000))
    .addChannelOption(o => o.setName("channel").setDescription("Destination channel; defaults to the current channel").addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
    .addStringOption(o => o.setName("colour").setDescription("Six-digit hex colour, e.g. D71920").setMinLength(6).setMaxLength(7))
    .addStringOption(o => o.setName("footer").setDescription("Optional footer text").setMaxLength(2048)),
  new SlashCommandBuilder().setName("create-flight").setDescription("Create a flight")
    .addStringOption(o => o.setName("number").setDescription("Flight number").setRequired(true).setMaxLength(20))
    .addStringOption(o => o.setName("origin").setDescription("Departure city or airport code (maximum 6 characters)").setRequired(true).setMaxLength(6))
    .addStringOption(o => o.setName("destination").setDescription("Arrival city or airport code (maximum 6 characters)").setRequired(true).setMaxLength(6))
    .addStringOption(o => o.setName("departure").setDescription("ISO date/time, e.g. 2026-11-10T18:30Z").setRequired(true))
    .addStringOption(o => o.setName("aircraft").setDescription("Aircraft type").setRequired(true).setMaxLength(50)),
  reason(new SlashCommandBuilder().setName("cancel-flight").setDescription("Cancel a flight")
    .addStringOption(o => o.setName("flight-id").setDescription("Flight ID").setRequired(true))),
  new SlashCommandBuilder().setName("loa").setDescription("Leave of absence management")
    .addSubcommand(s => s.setName("submit").setDescription("Submit an LOA request")
      .addStringOption(o => o.setName("start").setDescription("Start date (YYYY-MM-DD)").setRequired(true))
      .addStringOption(o => o.setName("end").setDescription("End date (YYYY-MM-DD)").setRequired(true))
      .addStringOption(o => o.setName("reason").setDescription("Reason").setRequired(true).setMaxLength(500))),
  new SlashCommandBuilder().setName("personnel-verification").setDescription("Open the workforce verification form"),
  new SlashCommandBuilder().setName("profile").setDescription("View a staff profile")
    .addUserOption(o => o.setName("user").setDescription("Member; defaults to you")),
  user(new SlashCommandBuilder().setName("flights-allocate").setDescription("Allocate a member to a flight")
    .addStringOption(o => o.setName("flight-id").setDescription("Select a scheduled flight").setRequired(true).setAutocomplete(true)))
    .addStringOption(o => o.setName("role").setDescription("Flight role").setRequired(true).addChoices(
      { name: "Flight Supervisor", value: "Flight Supervisor" },
      { name: "Cabin Services Manager", value: "Cabin Services Manager" },
      { name: "Turnaround Coordinator", value: "Turnaround Coordinator" },
      { name: "Safety Coordinator", value: "Safety Coordinator" },
      { name: "Flight Deck Supervisor", value: "Flight Deck Supervisor" },
      { name: "Duty Manager", value: "Duty Manager" },
      { name: "Captain", value: "Captain" },
      { name: "First Officer", value: "First Officer" },
      { name: "Cabin Services", value: "Cabin Services" },
      { name: "Airside Operations", value: "Airside Operations" },
      { name: "Personal Assistant", value: "Personal Assistant" },
      { name: "Customer Assistance", value: "Customer Assistance" },
    )),
].map(command => command.setDMPermission(false).toJSON());

export const commandNames = commands.map(c => c.name);
