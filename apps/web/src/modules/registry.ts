import { calendarModule } from './calendar/index';
import { copilotModule } from './copilot/index';
import { didModule } from './did/index';
import { discordModule } from './discord/index';
import { financeModule } from './finance/index';
import { mihogarModule } from './mihogar/index';
import { mindspaceModule } from './mindspace/index';
import { relationshipsModule } from './relationships/index';
import type { ModuleManifest } from './types';

export const MODULE_MANIFESTS: ModuleManifest[] = [
  mindspaceModule,
  mihogarModule,
  calendarModule,
  didModule,
  relationshipsModule,
  financeModule,
  copilotModule,
  discordModule,
].sort((a, b) => a.order - b.order);
