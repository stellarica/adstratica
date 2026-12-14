import { CalendarDays } from 'lucide-react';
import type { ModuleManifest } from '../types';
import { CalendarView } from './CalendarView';

export const calendarModule: ModuleManifest = {
  id: 'calendar',
  label: 'Calendar',
  icon: CalendarDays,
  route: '/calendar',
  order: 3,
  component: CalendarView,
  commands: [
    {
      id: 'calendar.open',
      label: 'Go to Unified Calendar',
      keywords: ['schedule', 'events', 'tasks', 'chores'],
      action: (navigate) => navigate('/calendar'),
    },
  ],
};
