import type { RelEntity, RelSystemMember } from './relationships.js';

export type DiscordCopilotMode =
  | 'note_taking'
  | 'knowledge_saving'
  | 'person_profile_editing'
  | 'ttrpg_mode'
  | 'custom';

export type DiscordIngestSource =
  | 'discord_app'
  | 'firefox_extension'
  | 'data_package_zip'
  | 'manual';

export type DiscordCatalogKind = 'guild' | 'channel' | 'thread' | 'dm' | 'user';

export interface DiscordMessageAttachment {
  id: string;
  filename: string;
  url?: string;
  contentType?: string;
  size?: number;
}

export interface DiscordMessageEmbed {
  title?: string;
  description?: string;
  url?: string;
}

export interface DiscordMessageReaction {
  emoji: string;
  count: number;
  users?: string[];
}

export interface DiscordMessageMention {
  id: string;
  username?: string;
  displayName?: string;
}

export interface DiscordNormalizedMessage {
  messageId: string;
  channelId: string;
  channelName?: string;
  guildId?: string | null;
  guildName?: string | null;
  threadId?: string | null;
  threadName?: string | null;
  isDm?: boolean;
  authorId: string;
  authorUsername: string;
  authorDisplayName?: string;
  authorNickname?: string;
  authorIsBot?: boolean;
  content: string;
  timestampMs: number;
  timestamp?: string;
  editedTimestampMs?: number | null;
  attachments?: DiscordMessageAttachment[];
  embeds?: DiscordMessageEmbed[];
  reactions?: DiscordMessageReaction[];
  mentions?: DiscordMessageMention[];
  replyToMessageId?: string | null;
  pinned?: boolean;
  isThreadStarter?: boolean;
  jumpUrl?: string;
}

export interface DiscordCatalogEntry {
  id: string;
  kind: DiscordCatalogKind;
  externalId: string;
  name: string;
  parentId?: string | null;
  metadata?: Record<string, unknown>;
  updatedAtMs: number;
}

export interface DiscordCatalogSyncItem {
  kind: DiscordCatalogKind;
  externalId: string;
  name: string;
  parentId?: string | null;
  metadata?: Record<string, unknown>;
}

export interface DiscordAutocompleteCatalog {
  guilds?: Array<{ id: string; name: string }>;
  channels?: Array<{ id: string; name: string; guildId?: string | null }>;
  threads?: Array<{ id: string; name: string; channelId?: string | null }>;
  dms?: Array<{ id: string; name: string }>;
  users?: Array<{ id: string; username: string; displayName?: string }>;
}

export interface DiscordConfigDto {
  configured: boolean;
  hasBotToken: boolean;
  applicationIdMasked: string | null;
  guildBotEnabled: boolean;
  userInstallEnabled: boolean;
  defaultMode: DiscordCopilotMode;
  defaultProfileId: string | null;
  defaultTargetNote: string | null;
  defaultLayerId: string | null;
  autoApplyProfileDiffs: boolean;
  updatedAtMs: number;
}

export interface UpdateDiscordConfigRequest {
  botToken?: string | null;
  applicationId?: string | null;
  guildBotEnabled?: boolean;
  userInstallEnabled?: boolean;
  defaultMode?: DiscordCopilotMode;
  defaultProfileId?: string | null;
  defaultTargetNote?: string | null;
  defaultLayerId?: string | null;
  autoApplyProfileDiffs?: boolean;
}

export interface DiscordScanRule {
  id: string;
  name: string;
  description: string;
  queryDsl: string;
  mode: DiscordCopilotMode;
  profileId: string | null;
  targetNotePath: string | null;
  targetLayerId: string | null;
  autoApplyProfileDiffs: boolean;
  enabled: boolean;
  lastRunAtMs: number | null;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface CreateDiscordScanRuleRequest {
  name: string;
  description?: string;
  queryDsl: string;
  mode: DiscordCopilotMode;
  profileId?: string | null;
  targetNotePath?: string | null;
  targetLayerId?: string | null;
  autoApplyProfileDiffs?: boolean;
  enabled?: boolean;
}

export interface UpdateDiscordScanRuleRequest {
  name?: string;
  description?: string;
  queryDsl?: string;
  mode?: DiscordCopilotMode;
  profileId?: string | null;
  targetNotePath?: string | null;
  targetLayerId?: string | null;
  autoApplyProfileDiffs?: boolean;
  enabled?: boolean;
}

export type DiscordJobStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';

export interface DiscordScanJobSummary {
  notesWritten?: string[];
  noteNodeIds?: string[];
  targetLayerId?: string | null;
  entitiesLinked?: Array<{ name: string; notePath: string; nodeId?: string; created: boolean }>;
  proposalsCreated?: number;
  proposalsAutoApplied?: number;
  cuesCount?: number;
  markdownPreview?: string;
}

export interface DiscordScanJob {
  id: string;
  ruleId: string | null;
  source: DiscordIngestSource;
  mode: DiscordCopilotMode;
  profileId: string | null;
  queryDsl: string | null;
  targetNotePath: string | null;
  targetLayerId: string | null;
  status: DiscordJobStatus;
  totalReceived: number;
  totalMatched: number;
  totalIngested: number;
  totalDeduped: number;
  summary: DiscordScanJobSummary;
  errorMessage: string | null;
  startedAtMs: number;
  finishedAtMs: number | null;
}

export interface DiscordIngestRequest {
  source: DiscordIngestSource;
  ruleId?: string | null;
  mode?: DiscordCopilotMode;
  profileId?: string | null;
  queryDsl?: string | null;
  targetNotePath?: string | null;
  targetLayerId?: string | null;
  autoApplyProfileDiffs?: boolean;
  messages: DiscordNormalizedMessage[];
}

export interface DiscordIngestResponse {
  job: DiscordScanJob;
  proposals: DiscordProfileProposal[];
}

export interface DiscordProfileDiff {
  pronouns?: string | null;
  description?: string | null;
  notesAppend?: string | null;
  facts?: string[];
  aliases?: string[];
  groupLinks?: string[];
  relationshipHints?: Array<{
    targetName: string;
    relationshipType?: string;
    notes?: string;
  }>;
}

export type DiscordProfileProposalStatus = 'pending' | 'approved' | 'rejected' | 'applied';

export interface DiscordProfileProposal {
  id: string;
  jobId: string | null;
  targetEntityId: string | null;
  targetEntityName: string;
  targetMemberId: string | null;
  discordUserId: string | null;
  discordUsername: string | null;
  diff: DiscordProfileDiff;
  rationale: string;
  confidence: number;
  sourceMessageIds: string[];
  status: DiscordProfileProposalStatus;
  createdAtMs: number;
  reviewedAtMs: number | null;
}

export interface DiscordProposalApproveResponse {
  proposal: DiscordProfileProposal;
  entityId: string;
  entity: RelEntity;
  memberId: string | null;
  member: RelSystemMember | null;
  createdEntity: boolean;
}

export interface DiscordPairingTokenResponse {
  token: string;
  sessionId: string;
  label: string;
  expiresAtMs: number;
}
