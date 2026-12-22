import type { ComponentType } from 'react';

export interface ModuleCommand {
  id: string;
  label: string;
  keywords?: string[];
  shortcut?: string;
  action: (navigate: (route: string) => void) => void;
}

export interface ModuleSettingsPanel {
  id: string;
  label: string;
  component: ComponentType;
}

export interface ModuleManifest {
  id:
    | 'mihogar'
    | 'calendar'
    | 'did'
    | 'finance'
    | 'mindspace'
    | 'copilot'
    | 'relationships'
    | 'discord';
  label: string;
  icon: ComponentType<{ className?: string }>;
  route: string;
  order: number;
  component: ComponentType;
  commands: ModuleCommand[];
  settingsPanel?: ModuleSettingsPanel;
  sidebarWidget?: ComponentType;
}
