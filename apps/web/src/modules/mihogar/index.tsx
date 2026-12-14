import { Box } from 'lucide-react';
import type { ModuleManifest } from '../types';
import { MihogarSettingsPanel } from './MihogarSettingsPanel';
import { MihogarView } from './MihogarView';

export const mihogarModule: ModuleManifest = {
  id: 'mihogar',
  label: '3D Home',
  icon: Box,
  route: '/mihogar',
  order: 2,
  component: MihogarView,
  settingsPanel: {
    id: 'mihogar',
    label: 'MiHogar Sync',
    component: MihogarSettingsPanel,
  },
  commands: [
    {
      id: 'mihogar.open',
      label: 'Go to 3D Home & Inventory',
      keywords: ['home', '3d', 'inventory', 'mihogar'],
      action: (navigate) => navigate('/mihogar'),
    },
  ],
};
