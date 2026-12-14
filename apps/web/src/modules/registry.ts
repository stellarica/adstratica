import { calendarModule } from './calendar/index';
import { copilotModule } from './copilot/index';
import { didModule } from './did/index';
import { financeModule } from './finance/index';
import { mihogarModule } from './mihogar/index';
import { mindspaceModule } from './mindspace/index';
import type { ModuleManifest } from './types';

export const MODULE_MANIFESTS: ModuleManifest[] = [
  mindspaceModule,
  mihogarModule,
  calendarModule,
  didModule,
  financeModule,
  copilotModule,
].sort((a, b) => a.order - b.order);
