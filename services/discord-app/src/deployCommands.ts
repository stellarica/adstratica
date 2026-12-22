import { REST, Routes } from 'discord.js';
import { buildDiscordCommands } from './commands.js';
import { loadDiscordAppConfig } from './config.js';

export async function deployCommands(): Promise<void> {
  const config = loadDiscordAppConfig();
  if (!config.botToken || !config.applicationId) {
    throw new Error('DISCORD_BOT_TOKEN and DISCORD_APPLICATION_ID are required to deploy commands');
  }

  const rest = new REST({ version: '10' }).setToken(config.botToken);
  const body = buildDiscordCommands();

  if (config.devGuildId) {
    await rest.put(Routes.applicationGuildCommands(config.applicationId, config.devGuildId), {
      body,
    });
    console.log(`Deployed ${body.length} commands to guild ${config.devGuildId}`);
  } else {
    await rest.put(Routes.applicationCommands(config.applicationId), { body });
    console.log(`Deployed ${body.length} global Guild + User-Installable commands`);
  }
}

const isMain = process.argv[1]?.endsWith('deployCommands.ts') || process.argv[1]?.endsWith('deployCommands.js');
if (isMain) {
  deployCommands().catch((err) => {
    console.error('Failed to deploy Discord commands:', err);
    process.exit(1);
  });
}
