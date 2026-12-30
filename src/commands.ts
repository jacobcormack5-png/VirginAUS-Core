import { ChannelType, SlashCommandBuilder, SlashCommandOptionsOnlyBuilder } from "discord.js";

type CommandWithOptions = SlashCommandBuilder | SlashCommandOptionsOnlyBuilder;
const user = (c: CommandWithOptions) => c.addUserOption(o => o.setName("user").setDescription("Discord member").setRequired(true));
const reason = (c: CommandWithOptions) => c.addStringOption(o => o.setName("reason").setDescription("Reason").setRequired(true).setMaxLength(500));

export const commands = [
  new SlashCommandBuilder().setName("flight_host").setDescription("Host a scheduled Virgin Australia flight and start its passenger announcements")
    .addStringOption(o => o.setName("flight").setDescription("Scheduled VCrew flight, e.g. VA520").setRequired(true).setMaxLength(8))
    .addStringOption(o => o.setName("departure").setDescription("Scheduled departure in UTC (HH:MM, 24-hour clock)").setRequired(true).setMaxLength(5))
    .addStringOption(o => o.setName("game").setDescription("HTTPS link to the flight game").setRequired(true).setMaxLength(500))
    .addStringOption(o=>o.setName("date").setDescription("UTC departure date YYYY-MM-DD if this service repeats").setMaxLength(10)),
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
  new SlashCommandBuilder().setName("personnel-verification").setDescription("Open the workforce verification form"),
  new SlashCommandBuilder().setName("profile").setDescription("View a staff profile")
    .addUserOption(o => o.setName("user").setDescription("Member; defaults to you")),
].map(command => command.setDMPermission(false).toJSON());

export const commandNames = commands.map(c => c.name);
