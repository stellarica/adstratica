import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface ServerConfig {
  port: number;
  host: string;
  dataDir: string;
  dbPath: string;
  vaultDir: string;
  ttrpgDir: string;
  webDistDir: string;
  releasesDir: string;
  serverVersion: string;
  sessionTtlMs: number;
  enableWatcher: boolean;
}

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_WEB_DIST = path.resolve(THIS_DIR, '../../web/dist');

export function resolveServerConfig(overrides?: Partial<ServerConfig>): ServerConfig {
  const home = os.homedir();
  const dataDir = overrides?.dataDir ?? process.env.ADSTRATICA_DATA_DIR ?? path.join(home, 'Adstratica', 'data');
  const dbPath = overrides?.dbPath ?? process.env.ADSTRATICA_DB_PATH ?? path.join(dataDir, 'adstratica.db');
  const vaultDir = overrides?.vaultDir ?? process.env.ADSTRATICA_VAULT_DIR ?? path.join(home, 'Adstratica', 'vault');
  const ttrpgDir = overrides?.ttrpgDir ?? process.env.ADSTRATICA_TTRPG_DIR ?? path.join(home, 'TTRPG');
  const releasesDir =
    overrides?.releasesDir ?? process.env.ADSTRATICA_RELEASES_DIR ?? path.join(dataDir, 'releases');

  return {
    port: overrides?.port ?? Number(process.env.PORT ?? 3000),
    host: overrides?.host ?? process.env.HOST ?? '127.0.0.1',
    dataDir,
    dbPath,
    vaultDir,
    ttrpgDir,
    webDistDir: overrides?.webDistDir ?? process.env.ADSTRATICA_WEB_DIST ?? DEFAULT_WEB_DIST,
    releasesDir,
    serverVersion: overrides?.serverVersion ?? process.env.ADSTRATICA_VERSION ?? '0.2.1',
    sessionTtlMs: overrides?.sessionTtlMs ?? 30 * 24 * 60 * 60 * 1000,
    enableWatcher: overrides?.enableWatcher ?? true,
  };
}
