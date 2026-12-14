import { Network } from 'lucide-react';
import type { ModuleManifest } from '../types';
import { MindspaceWorkspace } from './components/MindspaceWorkspace';

export const mindspaceModule: ModuleManifest = {
  id: 'mindspace',
  label: 'Mind Space',
  icon: Network,
  route: '/mindspace',
  order: 1,
  component: MindspaceWorkspace,
  commands: [
    {
      id: 'mindspace.open',
      label: 'Go to Mind Space',
      keywords: ['canvas', 'vault', 'notes', 'layers', 'latex', 'code', 'pdf'],
      action: (navigate) => navigate('/mindspace'),
    },
  ],
};
