export type CopilotLanguage = 'auto' | 'es' | 'en';

export type CopilotBuiltinProfileId =
  | 'school-lecture'
  | 'general-notes'
  | 'meeting'
  | 'ttrpg-session';

export interface CopilotProfile {
  id: string;
  name: string;
  description: string;
  builtIn: boolean;
  isBuiltin: boolean;
  promptInstructions: string;
  systemPrompt: string;
  outputSections: string[];
  entityTypes: string[];
  noteTemplate: string;
  speakerLabels: string[];
  defaultLanguage: CopilotLanguage;
  defaultModel: string;
  llmModel: string;
  recapModel: string;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface CopilotProfileCreateRequest {
  id?: string;
  name: string;
  description?: string;
  promptInstructions?: string;
  systemPrompt?: string;
  outputSections?: string[];
  entityTypes?: string[];
  noteTemplate?: string;
  speakerLabels?: string[];
  defaultLanguage?: CopilotLanguage;
  defaultModel?: string;
  llmModel?: string;
  recapModel?: string;
}

export interface CopilotProfileUpdateRequest {
  name?: string;
  description?: string;
  promptInstructions?: string;
  systemPrompt?: string;
  outputSections?: string[];
  entityTypes?: string[];
  noteTemplate?: string;
  speakerLabels?: string[];
  defaultLanguage?: CopilotLanguage;
  defaultModel?: string;
  llmModel?: string;
  recapModel?: string;
}

export type CopilotAudioSource = 'client_stream' | 'pipewire_host' | 'file_upload';

export interface CopilotSession {
  id: string;
  sessionId: string;
  profileId: string;
  title: string;
  language: CopilotLanguage;
  audioSource: CopilotAudioSource;
  vaultNotePath: string | null;
  notePath: string | null;
  targetNotePath: string | null;
  layerId: string | null;
  status: 'idle' | 'active' | 'stopped';
  startedAtMs: number;
  stoppedAtMs: number | null;
}

export interface CopilotSessionCreateRequest {
  profileId?: string;
  title?: string;
  language?: CopilotLanguage;
  audioSource?: CopilotAudioSource;
  notePath?: string;
  targetNotePath?: string;
  vaultNotePath?: string;
  layerId?: string;
  contextFolder?: string;
  contextPaths?: string[];
  contextNoteIds?: string[];
  contextLayerIds?: string[];
  includeTtrpgContext?: boolean;
  maxChars?: number;
  vadThreshold?: number;
}

export interface CopilotTranscriptSegment {
  id: string;
  sessionId: string;
  speaker: string;
  text: string;
  language: string;
  timestampMs: number;
}

export interface CopilotCue {
  id: string;
  sessionId: string;
  category: string;
  title: string;
  text: string;
  body: string;
  pinned: boolean;
  isPinned: boolean;
  dismissed: boolean;
  isDismissed: boolean;
  createdAtMs: number;
}

export interface CopilotEntity {
  id: string;
  sessionId: string;
  name: string;
  aliases: string[];
  type: string;
  entityType: string;
  summary: string;
  matchedPath: string | null;
  existingNoteId: string | number | null;
  linkedNotePath: string | null;
  linkedNodeId: string | null;
  duplicate: boolean;
  createdAtMs: number;
}

export interface CopilotAskRequest {
  question: string;
  contextPaths?: string[];
  contextNotePaths?: string[];
  contextNoteIds?: string[];
  contextLayerIds?: string[];
  includeTtrpgContext?: boolean;
  maxChars?: number;
}

export interface CopilotAskResponse {
  question: string;
  answer: string;
  model: string;
  referencedPaths: string[];
  createdAtMs: number;
}

export interface CopilotRecapRequest {
  notePath?: string;
  targetNotePath?: string;
}

export interface CopilotRecapResponse {
  recap: string;
  recapMarkdown: string;
  model: string;
  createdAtMs: number;
}

export interface CopilotContextCollectRequest {
  contextFolder?: string;
  contextPaths?: string[];
  contextNotePaths?: string[];
  contextNoteIds?: string[];
  contextLayerIds?: string[];
  includeTtrpgContext?: boolean;
  maxChars?: number;
}

export interface CopilotContextCollectResponse {
  contextText: string;
  text: string;
  totalChars: number;
  truncated: boolean;
  referencedPaths: string[];
}

export interface CopilotEntityDedupeInput {
  name: string;
  type?: string;
  entityType?: string;
  aliases?: string[];
}

export interface CopilotEntityDedupeMatch {
  name: string;
  type: string;
  duplicate: boolean;
  matchedPath: string | null;
  existingNoteId: number | string | null;
  matchedTitle: string | null;
}

export interface CopilotEntityDedupeResponse {
  results: CopilotEntityDedupeMatch[];
  entities: CopilotEntityDedupeMatch[];
}

export interface CopilotCreateNodeRequest {
  name?: string;
  type?: string;
  entityType?: string;
  summary?: string;
  aliases?: string[];
  layerId?: string;
  notePath?: string;
}

export interface CopilotCreateNodeResponse {
  id: string;
  nodeId: string;
  notePath: string;
  created: boolean;
  entity: CopilotEntity;
  node: Record<string, unknown>;
}

export interface CopilotConfigDto {
  daemonUrl: string;
  tokenPath: string;
  whisperUrl: string | null;
  agyBin?: string | null;
  hasToken: boolean;
}

export interface CopilotConfigUpdateRequest {
  daemonUrl?: string;
  baseUrl?: string;
  token?: string;
  tokenPath?: string;
  whisperUrl?: string | null;
  agyBin?: string | null;
}

export type CopilotAudioUploadStage =
  | 'decoding'
  | 'transcribing'
  | 'analyzing'
  | 'recapping'
  | 'done';

export type CopilotAudioJobStatus = 'running' | 'done' | 'cancelled' | 'failed';

export interface CopilotAudioJobProgress {
  jobId: string;
  sessionId: string;
  stage: CopilotAudioUploadStage;
  status: CopilotAudioJobStatus;
  percent: number;
  chunkIndex: number;
  totalChunks: number;
  filename?: string;
  durationSec?: number;
  message?: string;
  error?: string;
}

export interface CopilotAudioUploadResponse {
  jobId: string;
  sessionId: string;
  status: CopilotAudioJobStatus;
  filename: string;
  durationSec: number;
  codecName: string;
  formatName: string;
}

export interface CopilotAudioCancelResponse {
  jobId: string;
  sessionId: string;
  status: CopilotAudioJobStatus;
  cancelled: boolean;
}

export type CopilotStreamEventType =
  | 'transcript'
  | 'notes'
  | 'cues'
  | 'entities'
  | 'ask'
  | 'recap'
  | 'progress'
  | 'status'
  | 'error';

export interface CopilotStreamEvent {
  type: CopilotStreamEventType;
  sessionId: string;
  payload: Record<string, unknown>;
  timestampMs: number;
}
