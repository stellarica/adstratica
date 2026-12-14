export type DidPrivacyLevel = 'public' | 'private' | 'friends' | 'trusted';

export interface DidAlter {
  id: string;
  name: string;
  displayName?: string | null;
  pronouns: string | null;
  role: string | null;
  description: string | null;
  color: string;
  avatarUrl: string | null;
  birthday?: string | null;
  subsystemId: string | null;
  subsystemIds?: string[];
  privacy?: DidPrivacyLevel;
  isArchived: boolean;
  metadata: Record<string, unknown>;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface DidSubsystem {
  id: string;
  name: string;
  description: string | null;
  color: string;
  emoji?: string | null;
  parentSubsystemId: string | null;
  memberIds?: string[];
  createdAtMs: number;
  updatedAtMs: number;
}

export interface DidCustomField {
  id: string;
  name: string;
  type: number;
  order: number;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface DidCustomFront {
  id: string;
  name: string;
  color: string;
  description: string | null;
  avatarUrl: string | null;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface DidFrontSwitch {
  id: string;
  memberIds: string[];
  customFrontIds?: string[];
  customStatus: string | null;
  note: string | null;
  startTimeMs: number;
  endTimeMs: number | null;
  createdAtMs: number;
  updatedAtMs?: number;
}

export interface DidCoFrontState {
  activeSwitches: DidFrontSwitch[];
  activeMemberIds: string[];
  customFrontIds: string[];
  customStatus: string | null;
  note: string | null;
  startedAtMs: number | null;
}

export interface DidFrontAnalyticsEntry {
  memberId: string;
  memberName: string;
  color: string;
  totalDurationMs: number;
  switchCount: number;
  percentage: number;
}

export interface DidSubsystemAnalyticsEntry {
  subsystemId: string;
  subsystemName: string;
  color: string;
  totalDurationMs: number;
  memberCount: number;
  percentage: number;
}

export interface DidCoFrontPairStat {
  memberIds: [string, string];
  memberNames: [string, string];
  durationMs: number;
  percentageOfFronted: number;
}

export interface DidAnalyticsResponse {
  fromMs: number;
  toMs: number;
  totalFrontedMs: number;
  coFrontOverlapMs: number;
  entries: DidFrontAnalyticsEntry[];
  subsystems: DidSubsystemAnalyticsEntry[];
  coFrontPairs: DidCoFrontPairStat[];
}

export interface DidJournalEntry {
  id: string;
  authorMemberIds: string[];
  title: string;
  content: string;
  tags: string[];
  mood: string | null;
  isPrivate: boolean;
  vaultRelPath?: string | null;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface DidPollOption {
  id: string;
  label: string;
}

export interface DidPollVote {
  memberId: string;
  optionId: string;
  comment: string | null;
  votedAtMs: number;
}

export interface DidPoll {
  id: string;
  question: string;
  description: string | null;
  allowMultiple: boolean;
  isClosed: boolean;
  options: DidPollOption[];
  votes: DidPollVote[];
  createdAtMs: number;
  expiresAtMs: number | null;
}

export interface SimplyPluralExportBundle {
  version: string;
  exportedAtMs: number;
  members: Array<Record<string, unknown>>;
  groups: Array<Record<string, unknown>>;
  switches: Array<Record<string, unknown>>;
  frontHistory?: Array<Record<string, unknown>>;
  customFields?: Array<Record<string, unknown>>;
  customFronts?: Array<Record<string, unknown>>;
  notes?: Array<Record<string, unknown>>;
  polls?: Array<Record<string, unknown>>;
}

export interface SimplyPluralImportReport {
  ok: boolean;
  importedMembers: number;
  importedGroups: number;
  importedCustomFields: number;
  importedCustomFronts: number;
  importedSwitches: number;
  importedJournals: number;
  importedPolls: number;
  warnings: string[];
}

export interface CreateDidAlterRequest {
  name: string;
  displayName?: string | null;
  pronouns?: string | null;
  role?: string | null;
  description?: string | null;
  desc?: string | null;
  color?: string;
  avatarUrl?: string | null;
  birthday?: string | null;
  subsystemId?: string | null;
  subsystemIds?: string[];
  privacy?: DidPrivacyLevel;
  isArchived?: boolean;
  metadata?: Record<string, unknown>;
  customFields?: Record<string, unknown>;
}

export type UpdateDidAlterRequest = Partial<CreateDidAlterRequest>;

export interface CreateDidSubsystemRequest {
  name: string;
  description?: string | null;
  desc?: string | null;
  color?: string;
  emoji?: string | null;
  parentSubsystemId?: string | null;
  memberIds?: string[];
}

export type UpdateDidSubsystemRequest = Partial<CreateDidSubsystemRequest>;

export interface SetDidFrontRequest {
  memberIds?: string[];
  customFrontIds?: string[];
  customStatus?: string | null;
  note?: string | null;
}

export interface CreateDidSwitchRequest {
  memberIds?: string[];
  customFrontIds?: string[];
  customStatus?: string | null;
  note?: string | null;
  startTimeMs: number;
  endTimeMs?: number | null;
}

export interface CreateDidJournalRequest {
  authorMemberIds?: string[];
  fronterIds?: string[];
  title: string;
  content: string;
  tags?: string[];
  mood?: string | null;
  isPrivate?: boolean;
}

export type UpdateDidJournalRequest = Partial<CreateDidJournalRequest>;

export interface CreateDidPollRequest {
  question?: string;
  name?: string;
  description?: string | null;
  desc?: string | null;
  allowMultiple?: boolean;
  options: Array<string | { id?: string; label: string }>;
  expiresAtMs?: number | null;
}

export interface VoteDidPollRequest {
  memberId: string;
  optionId?: string;
  option?: string;
  comment?: string | null;
}
