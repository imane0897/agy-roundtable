export type Speaker = 'user' | 'agy' | 'codex' | 'system';

export type MessageStatus = 'pending' | 'streaming' | 'done' | 'error' | 'cancelled';

export type ReplyMode = 'parallel' | 'agy_first' | 'codex_first';

export type ViewMode = 'timeline' | 'split';

export type TargetAudience = 'all' | 'agy' | 'codex';

export type CodexSandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access';

export type CodexReasoningEffort = '' | 'low' | 'medium' | 'high' | 'xhigh';

export type AgyReasoningEffort = '' | 'low' | 'medium' | 'high' | 'xhigh';

export type AgySessionMode = 'headless' | 'main';

export interface AgyModelOption {
  id: string;
  displayName: string;
  defaultEffort: Exclude<AgyReasoningEffort, ''>;
  supportedEfforts: Array<Exclude<AgyReasoningEffort, ''>>;
  description?: string;
}

export interface CodexModelOption {
  slug: string;
  displayName: string;
  description?: string;
  defaultReasoningEffort?: string;
  supportedReasoningEfforts?: string[];
  priority?: number;
}

export interface ActivityItem {
  id: string;
  kind: 'reasoning' | 'command' | 'file_change' | 'mcp_tool' | 'web_search' | 'status';
  label: string;
  detail?: string;
  status: 'running' | 'done' | 'error';
}

export interface TokenUsage {
  inputTokens?: number;
  cachedInputTokens?: number;
  outputTokens?: number;
  reasoningTokens?: number;
}

export interface RoundtableMessage {
  id: string;
  roundId: string;
  roundNumber: number;
  speaker: Speaker;
  content: string;
  status: MessageStatus;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
  durationMs?: number;
  model?: string;
  sandbox?: CodexSandboxMode;
  reasoningEffort?: CodexReasoningEffort;
  reasoning?: string;
  activities?: ActivityItem[];
  usage?: TokenUsage;
  error?: string;
  target?: TargetAudience;
  kind?: 'normal' | 'crosstalk' | 'relay';
  relayStep?: number;
  relayTotalSteps?: number;
  consensusReached?: boolean;
  /** Background headless conversation ID when AGY ran in headless mode. */
  headlessConversationId?: string;
}

export interface RoundtableSettings {
  replyMode: ReplyMode;
  viewMode: ViewMode;
  codexModel: string;
  codexReasoningEffort: CodexReasoningEffort;
  codexSandbox: CodexSandboxMode;
  followWorkspace: boolean;
  /** Number of automatic alternating back-and-forth rounds (0 = single round only). */
  autoRelayRounds: number;
  /** 'headless' starts an archived background AGY session (no main-chat clutter); 'main' posts into owning chat. */
  agySessionMode: AgySessionMode;
  /** Headless AGY model family/slug ('' = follow owning main conversation's model). */
  agyModel: string;
  /** Headless AGY thinking effort ('' = follow default/main conversation). */
  agyReasoningEffort: AgyReasoningEffort;
  /** In headless mode, inject a compact read-only digest of the owning main conversation if available. */
  syncMainContext: boolean;
}

export interface RelayState {
  id: string;
  status: 'running' | 'paused' | 'done' | 'stopped' | 'error';
  topic: string;
  totalSteps: number;
  completedSteps: number;
  nextSpeaker: 'agy' | 'codex';
  roundStartSpeaker: 'agy' | 'codex';
  currentRoundId: string;
  currentRoundNumber: number;
  /** All message IDs that must finish (status === 'done') before dispatching nextSpeaker. */
  waitForMessageIds: string[];
  /** Message ID currently in flight for the latest relay step (prevents duplicate dispatch). */
  inFlightMessageId?: string;
  lastPeerMessageId?: string;
  /** Ephemeral UI client ID that started/owns this relay (prevents another tab/project from hijacking baton dispatch). */
  ownerClientId?: string;
  /** Conversation ID that initiated this relay, when known. */
  ownerConversationId?: string;
  stopOnConsensus: boolean;
  reason?: string;
  startedAt: string;
  updatedAt: string;
}

export interface PendingFollowup {
  roundId: string;
  roundNumber: number;
  waitingFor: 'agy' | 'codex';
  nextSpeaker: 'agy' | 'codex';
  userPrompt: string;
  sourceMessageId: string;
  targetMessageId: string;
  /** Ephemeral UI client ID that started this sequential round. */
  ownerClientId?: string;
  triggered?: boolean;
}

export interface RoundtableRoom {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  conversationId?: string;
  boundToConversation?: boolean;
  /** Canonical project workspace path that owns this room (strict project isolation key). */
  projectPath?: string;
  cwd: string;
  codexSessionId?: string;
  agyModel?: string;
  roundCounter: number;
  settings: RoundtableSettings;
  messages: RoundtableMessage[];
  pendingFollowup?: PendingFollowup | null;
  relay?: RelayState | null;
}

export interface RoomSummary {
  id: string;
  title: string;
  updatedAt: string;
  messageCount: number;
  conversationId?: string;
  projectPath?: string;
  cwd: string;
  hasRunning: boolean;
}

export interface ActiveContext {
  conversationId?: string;
  workspacePaths?: string[];
  cwd?: string;
  modelName?: string;
  transcriptPath?: string;
  updatedAt?: string;
}

export interface RoundtableStoreFile {
  version: 1;
  revision: number;
  activeRoomId: string;
  /** Last active room ID per canonical project workspace path. */
  activeRoomByProject?: Record<string, string>;
  rooms: Record<string, RoundtableRoom>;
}

export interface WorkspaceOption {
  cwd: string;
  label: string;
  conversationId?: string;
  updatedAt?: string;
}

export interface RoundtableStatePayload {
  revision: number;
  unchanged?: boolean;
  room?: RoundtableRoom;
  rooms: RoomSummary[];
  /** Canonical workspace path currently scoping this panel's rooms list. */
  scopeWorkspace?: string;
  /** Number of rooms belonging to other projects (hidden when project-scoped). */
  otherProjectsRoomCount?: number;
  /** True when the active relay belongs to another open panel tab (prevents cross-tab baton hijack). */
  relayOwnedByOtherClient?: boolean;
  codexModels: CodexModelOption[];
  codexConfigDefaultModel?: string;
  codexAvailable: boolean;
  codexVersion?: string;
  agyModels: AgyModelOption[];
  activeContext?: ActiveContext;
  knownWorkspaces?: WorkspaceOption[];
  runningCodexMessageIds: string[];
  readyFollowup?: {
    roomId: string;
    roundId: string;
    nextSpeaker: 'agy' | 'codex';
    sourceMessageId: string;
    targetMessageId: string;
  } | null;
  readyRelay?: {
    roomId: string;
    relayId: string;
    nextSpeaker: 'agy' | 'codex';
    completedSteps: number;
    totalSteps: number;
  } | null;
}

export interface SendTurnResponse {
  state: RoundtableStatePayload;
  roundId: string;
  roundNumber: number;
  agyPrompt?: string;
  agyMessageId?: string;
  agySessionMode?: AgySessionMode;
  codexMessageId?: string;
  deferCodexStart?: boolean;
  deferredUserPrompt?: string;
  deferredMode?: 'parallel' | 'codex_only' | 'crosstalk' | 'relay';
  deferredPeerAgyMessageId?: string;
  deferredRelayMeta?: {
    step: number;
    totalSteps: number;
    isFinal: boolean;
    allowConsensus: boolean;
  };
}

export const DEFAULT_SETTINGS: RoundtableSettings = {
  replyMode: 'parallel',
  viewMode: 'timeline',
  codexModel: '',
  codexReasoningEffort: '',
  codexSandbox: 'read-only',
  followWorkspace: true,
  autoRelayRounds: 0,
  agySessionMode: 'headless',
  agyModel: '',
  agyReasoningEffort: '',
  syncMainContext: true,
};
