import { Orbit } from 'lucide-react';
import type { ModuleManifest } from '../types';
import { RelationshipsWorkspace } from './RelationshipsWorkspace';

export const relationshipsModule: ModuleManifest = {
  id: 'relationships',
  label: 'Relationships',
  icon: Orbit,
  route: '/relationships',
  order: 5,
  component: RelationshipsWorkspace,
  commands: [
    {
      id: 'relationships.open',
      label: 'Go to Relationships Viewer',
      keywords: ['relationships', 'polycule', 'rings', 'systems', 'network', 'centrality'],
      action: (navigate) => navigate('/relationships'),
    },
    {
      id: 'relationships.ring',
      label: 'Open Relationships Dual-Polarity Ring View',
      keywords: ['ring', 'affinity', 'circles', 'polarity'],
      action: (navigate) => navigate('/relationships?mode=ring'),
    },
    {
      id: 'relationships.network',
      label: 'Open Relationships Social Network & Centrality View',
      keywords: ['network', 'polycule', 'centrality', 'betweenness', 'perspective'],
      action: (navigate) => navigate('/relationships?mode=network'),
    },
  ],
};
