import { MessageSquare } from 'lucide-react';
import type { ModuleManifest } from '../types';
import { DiscordWorkspace } from './DiscordWorkspace';

export const discordModule: ModuleManifest = {
  id: 'discord',
  label: 'Discord',
  icon: MessageSquare,
  route: '/discord',
  order: 7,
  component: DiscordWorkspace,
  commands: [
    {
      id: 'discord.open',
      label: 'Go to Discord Copilot & Filter Builder',
      keywords: ['discord', 'sql', 'filter', 'discrub', 'firefox', 'ingest', 'bot'],
      action: (navigate) => navigate('/discord'),
    },
  ],
};
