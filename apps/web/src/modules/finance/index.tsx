import { Wallet } from 'lucide-react';
import type { ModuleManifest } from '../types';
import { FinanceDashboard } from './FinanceDashboard';

export const financeModule: ModuleManifest = {
  id: 'finance',
  label: 'Finance',
  icon: Wallet,
  route: '/finance',
  order: 5,
  component: FinanceDashboard,
  commands: [
    {
      id: 'finance.open',
      label: 'Go to Personal Finance',
      keywords: ['clp', 'money', 'budget', 'deadlines', 'accounts', 'mihogar', 'forecast'],
      action: (navigate) => navigate('/finance'),
    },
  ],
};
