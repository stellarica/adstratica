import {
  ApplicationCommandType,
  ApplicationIntegrationType,
  ContextMenuCommandBuilder,
  InteractionContextType,
  SlashCommandBuilder,
} from 'discord.js';

const ALL_INTEGRATION_TYPES = [
  ApplicationIntegrationType.GuildInstall,
  ApplicationIntegrationType.UserInstall,
];

const ALL_CONTEXTS = [
  InteractionContextType.Guild,
  InteractionContextType.BotDM,
  InteractionContextType.PrivateChannel,
];

export function buildDiscordCommands() {
  const adstraticaSlash = new SlashCommandBuilder()
    .setName('adstratica')
    .setDescription('Scan and ingest Discord messages into Adstratica Copilot')
    .setIntegrationTypes(...ALL_INTEGRATION_TYPES)
    .setContexts(...ALL_CONTEXTS)
    .addSubcommand((sub) =>
      sub
        .setName('scan')
        .setDescription('Filter messages with SQL-like DSL and run Adstratica Copilot')
        .addStringOption((opt) =>
          opt
            .setName('query')
            .setDescription('SQL-like filter (e.g. FROM * WHERE has = \'link\' LIMIT 50)')
            .setRequired(true)
            .setAutocomplete(true),
        )
        .addStringOption((opt) =>
          opt
            .setName('mode')
            .setDescription('Copilot ingestion mode')
            .setRequired(false)
            .addChoices(
              { name: 'Note Taking', value: 'note_taking' },
              { name: 'Knowledge Saving (Mind Space)', value: 'knowledge_saving' },
              { name: 'Person Profile Editing (Review Queue)', value: 'person_profile_editing' },
              { name: 'TTRPG Mode ([[Wikilinks]])', value: 'ttrpg_mode' },
              { name: 'Custom Copilot Profile', value: 'custom' },
            ),
        )
        .addStringOption((opt) =>
          opt
            .setName('target')
            .setDescription('Optional target vault note path (e.g. discord/session-1.md)')
            .setRequired(false),
        )
        .addIntegerOption((opt) =>
          opt
            .setName('limit')
            .setDescription('Max recent messages to scan from this channel (default 100)')
            .setMinValue(1)
            .setMaxValue(1000)
            .setRequired(false),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('rules')
        .setDescription('List saved Adstratica Discord scan rules'),
    );

  const sendMessageContextMenu = new ContextMenuCommandBuilder()
    .setName('Send to Adstratica')
    .setType(ApplicationCommandType.Message)
    .setIntegrationTypes(...ALL_INTEGRATION_TYPES)
    .setContexts(...ALL_CONTEXTS);

  return [adstraticaSlash.toJSON(), sendMessageContextMenu.toJSON()];
}
