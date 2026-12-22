export interface HealthResponse {
  status: 'ok';
  version: string;
  initialized: boolean;
  uptimeSec: number;
}

export interface AuthStatusResponse {
  initialized: boolean;
  totpEnabled: boolean;
}

export interface AuthSetupRequest {
  username: string;
  displayName: string;
  password: string;
}

export interface AuthLoginRequest {
  username: string;
  password: string;
  totpCode?: string;
  backupCode?: string;
  label?: string;
}

export interface AuthUserDto {
  id: string;
  username: string;
  displayName: string;
  totpEnabled: boolean;
  createdAtMs: number;
  vaultDir?: string;
}

export interface AuthLoginResponse {
  token: string;
  expiresAtMs: number;
  user: AuthUserDto;
}

export interface TotpEnrollRequest {
  currentPassword?: string;
  totpCode?: string;
  backupCode?: string;
}

export interface TotpEnrollResponse {
  secret: string;
  otpauthUri: string;
  qrDataUrl: string;
}

export interface TotpConfirmRequest {
  code: string;
}

export interface TotpConfirmResponse {
  enabled: true;
  backupCodes: string[];
}

export interface TotpDisableRequest {
  password: string;
  code?: string;
  backupCode?: string;
}

export interface ChangePasswordRequest {
  currentPassword: string;
  newPassword: string;
}

export interface VaultNoteDto {
  id: number;
  relPath: string;
  title: string;
  frontmatter: Record<string, unknown>;
  body: string;
  rawMarkdown: string;
  tags: string[];
  aliases: string[];
  contentHash: string;
  diskMtimeMs: number;
  sourceOrigin: 'vault' | 'ttrpg';
  sourceExternalPath: string | null;
  updatedAtMs: number;
}

export interface VaultNoteSummary {
  id: number;
  relPath: string;
  title: string;
  tags: string[];
  aliases: string[];
  sourceOrigin: 'vault' | 'ttrpg';
  updatedAtMs: number;
}

export interface VaultCanvasDto {
  id: number;
  relPath: string;
  nodes: Record<string, unknown>[];
  edges: Record<string, unknown>[];
  extra: Record<string, unknown>;
  contentHash: string;
  diskMtimeMs: number;
  updatedAtMs: number;
}

export interface VaultDiagramSummary {
  id: number;
  relPath: string;
  title: string;
  nodeCount: number;
  connectorCount: number;
  updatedAtMs: number;
}

export interface VaultDiagramDto {
  id: number;
  relPath: string;
  title: string;
  doc: import('./diagram.js').AdstraticaDiagramDoc;
  contentHash: string;
  diskMtimeMs: number;
  updatedAtMs: number;
}

export interface VaultLinkEdge {
  sourcePath: string;
  targetRaw: string;
  targetPath: string | null;
  linkType: 'wikilink' | 'embed' | 'canvas_file';
  aliasText: string | null;
}

export interface VaultSearchResult {
  relPath: string;
  title: string;
  snippet: string;
  rank: number;
  tags: string[];
}

export interface VaultConflictEntry {
  relPath: string;
  conflictCopyPath: string;
  reason: string;
}

export interface VaultSyncReport {
  importedFromDisk: number;
  exportedToDisk: number;
  updatedFromDisk: number;
  updatedToDisk: number;
  deletedFromDb: number;
  deletedFromDisk: number;
  conflicts: VaultConflictEntry[];
  ttrpgImported: number;
  syncedAtMs: number;
}

export interface ApiErrorResponse {
  error: string;
  code?: string;
  totpRequired?: boolean;
  retryAfterSec?: number;
}
