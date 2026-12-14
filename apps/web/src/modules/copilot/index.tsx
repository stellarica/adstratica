import { useEffect } from 'react';
import { Mic } from 'lucide-react';
import type { ModuleManifest } from '../types';
import { copilotActions } from './copilotStore';
import { CopilotPanel } from './CopilotPanel';
import { CopilotSettingsPanel } from './CopilotSettingsPanel';
import { CopilotWorkspace } from './CopilotWorkspace';

function CopilotSidebarWidget() {
  useEffect(() => {
    void copilotActions.hydrate();
  }, []);

  return (
    <div className="space-y-2">
      <div className="text-xs font-semibold">Live Audio Copilot</div>
      <CopilotPanel compact ownsTestId={true} />
    </div>
  );
}

export const copilotModule: ModuleManifest = {
  id: 'copilot',
  label: 'Audio Copilot',
  icon: Mic,
  route: '/copilot',
  order: 6,
  component: CopilotWorkspace,
  settingsPanel: {
    id: 'copilot',
    label: 'Copilot Profiles',
    component: CopilotSettingsPanel,
  },
  sidebarWidget: CopilotSidebarWidget,
  commands: [
    {
      id: 'copilot.open',
      label: 'Go to Live Audio Copilot',
      keywords: ['audio', 'transcript', 'ttrpg', 'lecture', 'meeting'],
      action: (navigate) => navigate('/copilot'),
    },
    {
      id: 'copilot.sidebar',
      label: 'Toggle Copilot Sidebar',
      keywords: ['copilot', 'drawer', 'sidebar', 'audio'],
      action: () => {
        window.dispatchEvent(new CustomEvent('adstratica:toggle-copilot-sidebar'));
      },
    },
    {
      id: 'copilot.recap',
      label: 'Generate Copilot Session Recap',
      keywords: ['copilot', 'recap', 'summary'],
      action: (navigate) => {
        navigate('/copilot');
        void copilotActions.generateRecap();
      },
    },
    {
      id: 'copilot.settings',
      label: 'Open Copilot Profile Settings',
      keywords: ['copilot', 'profiles', 'settings'],
      action: (navigate) => {
        navigate('/settings');
        setTimeout(() => {
          window.dispatchEvent(
            new CustomEvent('adstratica:open-settings-tab', { detail: { tab: 'copilot' } }),
          );
        }, 0);
      },
    },
  ],
};
