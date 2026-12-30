import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_SETTINGS,
  type ActiveContext,
  type RelayState,
  type RoomSummary,
  type RoundtableMessage,
  type RoundtableRoom,
  type RoundtableSettings,
  type RoundtableStatePayload,
  type RoundtableStoreFile,
  type WorkspaceOption,
} from '../shared/types.js';
import { getAgyModelsCatalog } from './agyModels.js';
import { inspectHeadlessAgyTranscript, resolveTranscriptPath } from './agyTranscript.js';
import { getCodexModelsCatalog, resolveCodexBinary } from './codexModels.js';

interface HookEvent {
  type: 'agy_started' | 'agy_headless_started' | 'agy_finished' | 'room_bind' | 'context_update';
  timestamp: string;
  roomId?: string;
  messageId?: string;
  conversationId?: string;
  headlessConversationId?: string;
  workspacePaths?: string[];
  cwd?: string;
  modelName?: string;
  transcriptPath?: string;
  content?: string;
  usage?: {
    inputTokens?: number;
    cachedInputTokens?: number;
    outputTokens?: number;
  };
}

function nowIso(): string {
  return new Date().toISOString();
}

function makeId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(5).toString('hex')}`;
}

function isExistingDir(p?: string | null): p is string {
  if (!p || typeof p !== 'string') return false;
  try {
    return fs.existsSync(p) && fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function extractContextDir(ctx?: ActiveContext | null): string | undefined {
  if (!ctx) return undefined;
  if (Array.isArray(ctx.workspacePaths)) {
    for (const wp of ctx.workspacePaths) {
      if (isExistingDir(wp)) return wp;
    }
  }
  if (isExistingDir(ctx.cwd)) return ctx.cwd;
  return undefined;
}

function isAutoTitle(title: string): boolean {
  return /^(默认圆桌|三方圆桌 #\d+|圆桌 · .+)$/.test(title.trim());
}

function makeAutoTitle(cwd: string, fallbackIndex = 1): string {
  const base = path.basename(cwd);
  if (base && base !== path.sep && base !== '.') {
    return `圆桌 · ${base}`;
  }
  return `三方圆桌 #${fallbackIndex}`;
}

function normalizeSettings(raw?: Partial<RoundtableSettings> | null): RoundtableSettings {
  const clean: Partial<RoundtableSettings> = {};
  if (raw) {
    for (const [k, v] of Object.entries(raw)) {
      if (v !== undefined) {
        (clean as Record<string, unknown>)[k] = v;
      }
    }
  }
  return { ...DEFAULT_SETTINGS, ...clean };
}

export class RoundtableStore {
  readonly dataDir: string;
  private readonly statePath: string;
  private readonly contextPath: string;
  private readonly conversationsPath: string;
  private readonly inboxDir: string;
  private readonly pendingPromptsDir: string;
  private store: RoundtableStoreFile;
  private activeContext: ActiveContext | undefined;
  private conversations: Record<string, ActiveContext> = {};
  private mcpRoots: string[] = [];

  constructor(dataDir: string) {
    this.dataDir = dataDir;
    this.statePath = path.join(dataDir, 'state.json');
    this.contextPath = path.join(dataDir, 'active-context.json');
    this.conversationsPath = path.join(dataDir, 'conversations.json');
    this.inboxDir = path.join(dataDir, 'hook-inbox');
    this.pendingPromptsDir = path.join(dataDir, 'pending-prompts');

    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.mkdirSync(this.inboxDir, { recursive: true });
    fs.mkdirSync(this.pendingPromptsDir, { recursive: true });

    this.refreshContextFiles();
    this.store = this.loadStateFile();
    this.recoverStaleRunsOnBoot();
    this.drainHookInbox();
  }

  setMcpRoots(roots: string[]): void {
    const valid = roots.filter((r) => isExistingDir(r));
    this.mcpRoots = valid;
  }

  private refreshContextFiles(): void {
    if (fs.existsSync(this.contextPath)) {
      try {
        this.activeContext = JSON.parse(fs.readFileSync(this.contextPath, 'utf8')) as ActiveContext;
      } catch {
        // ignore transient read error
      }
    }
    if (fs.existsSync(this.conversationsPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(this.conversationsPath, 'utf8')) as Record<
          string,
          ActiveContext
        >;
        if (parsed && typeof parsed === 'object') {
          this.conversations = parsed;
        }
      } catch {
        // ignore transient read error
      }
    }
  }

  private defaultCwd(preferred?: string): string {
    if (isExistingDir(preferred)) return preferred;
    if (this.mcpRoots.length > 0 && isExistingDir(this.mcpRoots[0])) return this.mcpRoots[0];
    const fromCtx = extractContextDir(this.activeContext);
    if (fromCtx) return fromCtx;
    const envCwd = process.cwd();
    if (isExistingDir(envCwd)) return envCwd;
    return os.homedir();
  }

  private resolveConversationWorkspace(conversationId?: string, preferred?: string): string | undefined {
    if (isExistingDir(preferred)) return preferred;
    if (conversationId && this.conversations[conversationId]) {
      const dir = extractContextDir(this.conversations[conversationId]);
      if (dir) return dir;
    }
    if (this.mcpRoots.length > 0 && isExistingDir(this.mcpRoots[0])) {
      return this.mcpRoots[0];
    }
    return extractContextDir(this.activeContext);
  }

  private createInitialRoom(
    title?: string,
    cwd?: string,
    conversationId?: string,
    index = 1,
  ): RoundtableRoom {
    const now = nowIso();
    const resolvedCwd = this.defaultCwd(cwd);
    return {
      id: makeId('room'),
      title: title?.trim() || makeAutoTitle(resolvedCwd, index),
      createdAt: now,
      updatedAt: now,
      conversationId,
      cwd: resolvedCwd,
      agyModel: this.activeContext?.modelName,
      roundCounter: 0,
      settings: { ...DEFAULT_SETTINGS },
      messages: [],
      pendingFollowup: null,
    };
  }

  private loadStateFile(): RoundtableStoreFile {
    if (fs.existsSync(this.statePath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(this.statePath, 'utf8')) as RoundtableStoreFile;
        if (parsed && parsed.rooms && Object.keys(parsed.rooms).length > 0) {
          if (!parsed.activeRoomId || !parsed.rooms[parsed.activeRoomId]) {
            parsed.activeRoomId = Object.keys(parsed.rooms)[0];
          }
          for (const room of Object.values(parsed.rooms)) {
            room.settings = normalizeSettings(room.settings);
            if (!Array.isArray(room.messages)) room.messages = [];
            if (typeof room.roundCounter !== 'number') {
              room.roundCounter = room.messages.reduce((max, m) => Math.max(max, m.roundNumber || 0), 0);
            }
          }
          return parsed;
        }
      } catch {
        // Fall through to fresh store
      }
    }

    const cwd = this.defaultCwd();
    const room = this.createInitialRoom(undefined, cwd, this.activeContext?.conversationId, 1);
    const fresh: RoundtableStoreFile = {
      version: 1,
      revision: 1,
      activeRoomId: room.id,
      rooms: { [room.id]: room },
    };
    this.saveStateFile(fresh);
    return fresh;
  }

  private recoverStaleRunsOnBoot(): void {
    let changed = false;
    const now = nowIso();
    for (const room of Object.values(this.store.rooms)) {
      for (const msg of room.messages) {
        if (msg.speaker === 'codex' && (msg.status === 'pending' || msg.status === 'streaming')) {
          msg.status = 'error';
          msg.error = msg.error || '服务重启导致上一次 Codex 运行中断，请重试。';
          msg.updatedAt = now;
          msg.completedAt = now;
          changed = true;
        }
      }
      if (room.relay && room.relay.status === 'running') {
        room.relay.status = 'paused';
        room.relay.reason = '服务重启，自动轮流已暂停（可点击继续或结束）。';
        room.relay.updatedAt = now;
        changed = true;
      }
    }
    if (changed) {
      this.bumpRevisionAndSave();
    }
  }

  private saveStateFile(target: RoundtableStoreFile = this.store): void {
    const tmpPath = `${this.statePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(target, null, 2), 'utf8');
    fs.renameSync(tmpPath, this.statePath);
  }

  private bumpRevisionAndSave(): void {
    this.store.revision += 1;
    this.saveStateFile();
  }

  /**
   * Returns the owning main conversation's AGY model for a room without letting unrelated
   * concurrent tabs / background conversations overwrite it.
   */
  getRoomMainAgyModel(room: RoundtableRoom): string | undefined {
    if (room.conversationId) {
      const ownModel = this.conversations[room.conversationId]?.modelName;
      if (ownModel) return ownModel;
      if (this.activeContext?.conversationId === room.conversationId && this.activeContext.modelName) {
        return this.activeContext.modelName;
      }
      if (room.agyModel) return room.agyModel;
    }
    return room.agyModel || this.activeContext?.modelName;
  }

  savePendingPrompt(messageId: string, promptText: string): void {
    if (!messageId || !promptText) return;
    try {
      const safeId = messageId.replace(/[^a-zA-Z0-9_.-]/g, '');
      const fullPath = path.join(this.pendingPromptsDir, `${safeId}.txt`);
      const tmp = `${fullPath}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, promptText, 'utf8');
      fs.renameSync(tmp, fullPath);
      // Opportunistically clean up stale pending prompts older than 1 hour
      const cutoff = Date.now() - 3600_000;
      for (const f of fs.readdirSync(this.pendingPromptsDir)) {
        if (!f.endsWith('.txt')) continue;
        const p = path.join(this.pendingPromptsDir, f);
        try {
          if (fs.statSync(p).mtimeMs < cutoff) fs.unlinkSync(p);
        } catch {
          // ignore
        }
      }
    } catch {
      // non-fatal
    }
  }

  cleanupPendingPrompt(messageId?: string): void {
    if (!messageId) return;
    try {
      const safeId = messageId.replace(/[^a-zA-Z0-9_.-]/g, '');
      const fullPath = path.join(this.pendingPromptsDir, `${safeId}.txt`);
      if (fs.existsSync(fullPath)) fs.unlinkSync(fullPath);
    } catch {
      // ignore
    }
  }

  /**
   * Keeps a room's cwd & model synced with its owning main conversation when followWorkspace is enabled.
   */
  private syncRoomWithConversation(room: RoundtableRoom, preferredCwd?: string): boolean {
    room.settings = normalizeSettings(room.settings);
    let changed = false;

    const activeConvId = this.activeContext?.conversationId;
    const activeDir = extractContextDir(this.activeContext);

    // If the room is still completely empty, NOT explicitly bound yet, and followWorkspace is enabled,
    // rebind it to the current foreground conversation!
    if (
      room.settings.followWorkspace &&
      room.messages.length === 0 &&
      !room.boundToConversation &&
      activeConvId &&
      room.conversationId !== activeConvId
    ) {
      room.conversationId = activeConvId;
      changed = true;
    }

    const convCtx = room.conversationId
      ? this.conversations[room.conversationId] ||
        (this.activeContext?.conversationId === room.conversationId ? this.activeContext : undefined)
      : this.activeContext;
    if (convCtx?.modelName && room.agyModel !== convCtx.modelName) {
      room.agyModel = convCtx.modelName;
      changed = true;
    }

    if (room.settings.followWorkspace) {
      const targetCwd =
        (isExistingDir(preferredCwd) ? preferredCwd : undefined) ||
        (room.conversationId ? extractContextDir(this.conversations[room.conversationId]) : undefined) ||
        (this.mcpRoots.length > 0 && isExistingDir(this.mcpRoots[0]) ? this.mcpRoots[0] : undefined) ||
        activeDir;

      if (targetCwd && room.cwd !== targetCwd) {
        room.cwd = targetCwd;
        room.codexSessionId = undefined;
        if (room.messages.length === 0 && isAutoTitle(room.title)) {
          room.title = makeAutoTitle(targetCwd);
        }
        changed = true;
      }
    }

    if (changed) {
      room.updatedAt = nowIso();
    }
    return changed;
  }

  /**
   * Drains events written by AGY lifecycle hooks (SessionStart / PreInvocation / Stop).
   */
  drainHookInbox(): boolean {
    this.refreshContextFiles();

    let files: string[] = [];
    try {
      files = fs
        .readdirSync(this.inboxDir)
        .filter((f) => f.endsWith('.json'))
        .sort();
    } catch {
      return false;
    }

    let changed = false;
    for (const file of files) {
      const fullPath = path.join(this.inboxDir, file);
      let event: HookEvent | null = null;
      try {
        event = JSON.parse(fs.readFileSync(fullPath, 'utf8')) as HookEvent;
      } catch {
        try {
          const stat = fs.statSync(fullPath);
          if (Date.now() - stat.mtimeMs > 5000) fs.unlinkSync(fullPath);
        } catch {
          // ignore
        }
        continue;
      }

      try {
        fs.unlinkSync(fullPath);
      } catch {
        // ignore
      }

      if (!event) continue;
      if (this.applyHookEvent(event)) {
        changed = true;
      }
    }

    // Keep the active room synced with its owning conversation workspace
    const active = this.store.rooms[this.store.activeRoomId];
    if (active && this.syncRoomWithConversation(active)) {
      changed = true;
    }

    if (changed) {
      this.bumpRevisionAndSave();
    }
    return changed;
  }

  private findTargetRoomForEvent(event: HookEvent): RoundtableRoom | undefined {
    if (event.roomId && this.store.rooms[event.roomId]) {
      return this.store.rooms[event.roomId];
    }
    const rooms = Object.values(this.store.rooms);
    if (event.conversationId) {
      const withPending = rooms.find(
        (r) =>
          r.conversationId === event.conversationId &&
          r.messages.some((m) => m.speaker === 'agy' && (m.status === 'pending' || m.status === 'streaming')),
      );
      if (withPending) return withPending;
      const bound = rooms.find((r) => r.conversationId === event.conversationId);
      if (bound) return bound;
    }
    const active = this.store.rooms[this.store.activeRoomId];
    if (
      active &&
      active.messages.some((m) => m.speaker === 'agy' && (m.status === 'pending' || m.status === 'streaming'))
    ) {
      return active;
    }
    return active;
  }

  private applyHookEvent(event: HookEvent): boolean {
    const room = this.findTargetRoomForEvent(event);
    if (!room) return false;

    let changed = false;
    const now = nowIso();
    const eventDir =
      (Array.isArray(event.workspacePaths) && event.workspacePaths.find((p) => isExistingDir(p))) ||
      (isExistingDir(event.cwd) ? event.cwd : undefined);

    if (event.type === 'room_bind') {
      if (!room.boundToConversation) {
        room.boundToConversation = true;
        changed = true;
      }
      if (event.conversationId && room.conversationId !== event.conversationId) {
        room.conversationId = event.conversationId;
        changed = true;
      }
      if (event.modelName && room.agyModel !== event.modelName) {
        room.agyModel = event.modelName;
        changed = true;
      }
      if (room.settings.followWorkspace !== false && eventDir && room.cwd !== eventDir) {
        room.cwd = eventDir;
        room.codexSessionId = undefined;
        if (isAutoTitle(room.title)) {
          room.title = makeAutoTitle(eventDir);
        }
        changed = true;
      }
      if (changed) room.updatedAt = now;
      return changed;
    }

    if (event.type === 'agy_headless_started') {
      // Only seed room.agyModel (the main conversation's model) if it was unset;
      // never overwrite the main conversation's model with a custom headless override!
      if (event.modelName && !room.agyModel) {
        room.agyModel = event.modelName;
        changed = true;
      }
      // Lock workspace cwd from the headless session (which runs in the exact same project!)
      // WITHOUT overwriting room.conversationId (which stays bound to the user's main chat).
      if (room.settings.followWorkspace !== false && !room.boundToConversation && eventDir) {
        room.boundToConversation = true;
        if (room.cwd !== eventDir) {
          room.cwd = eventDir;
          room.codexSessionId = undefined;
          if (isAutoTitle(room.title)) {
            room.title = makeAutoTitle(eventDir);
          }
        }
        changed = true;
      }
      const targetMsg =
        (event.messageId
          ? room.messages.find(
              (m) =>
                m.id === event.messageId &&
                m.speaker === 'agy' &&
                (m.status === 'pending' || m.status === 'streaming'),
            )
          : undefined) ||
        [...room.messages]
          .reverse()
          .find((m) => m.speaker === 'agy' && (m.status === 'pending' || m.status === 'streaming'));
      if (targetMsg) {
        targetMsg.status = 'streaming';
        if (event.headlessConversationId) {
          targetMsg.headlessConversationId = event.headlessConversationId;
        }
        if (event.modelName) targetMsg.model = event.modelName;
        if (!targetMsg.activities || targetMsg.activities.length === 0) {
          targetMsg.activities = [
            {
              id: 'agy_boot',
              kind: 'status',
              label: event.modelName
                ? `无头后台 AGY (${event.modelName}) 已启动，正在思考…`
                : '无头后台 AGY 会话已启动，正在思考…',
              status: 'running',
            },
          ];
        }
        targetMsg.updatedAt = now;
        room.updatedAt = now;
        changed = true;
      }
      return changed;
    }

    if (event.modelName && !event.headlessConversationId && room.agyModel !== event.modelName) {
      if (!room.conversationId || !event.conversationId || room.conversationId === event.conversationId) {
        room.agyModel = event.modelName;
        changed = true;
      }
    }
    if (event.conversationId && !room.conversationId) {
      room.conversationId = event.conversationId;
      changed = true;
    }
    if (
      room.settings.followWorkspace !== false &&
      eventDir &&
      room.conversationId === event.conversationId &&
      room.cwd !== eventDir
    ) {
      room.cwd = eventDir;
      room.codexSessionId = undefined;
      changed = true;
    }

    if (event.type === 'agy_started') {
      const pending =
        (event.messageId
          ? room.messages.find(
              (m) => m.id === event.messageId && m.speaker === 'agy' && m.status === 'pending',
            )
          : undefined) ||
        [...room.messages]
          .reverse()
          .find((m) => m.speaker === 'agy' && m.status === 'pending');
      if (pending) {
        pending.status = 'streaming';
        if (event.modelName) pending.model = event.modelName;
        pending.updatedAt = now;
        room.updatedAt = now;
        changed = true;
      }
    } else if (event.type === 'agy_finished' && event.content && event.content.trim().length > 0) {
      const openAgy =
        (event.messageId
          ? room.messages.find(
              (m) =>
                m.id === event.messageId &&
                m.speaker === 'agy' &&
                (m.status === 'pending' || m.status === 'streaming'),
            )
          : undefined) ||
        [...room.messages]
          .reverse()
          .find((m) => m.speaker === 'agy' && (m.status === 'pending' || m.status === 'streaming'));
      if (openAgy) {
        openAgy.content = event.content.trim();
        openAgy.status = 'done';
        if (event.headlessConversationId) {
          openAgy.headlessConversationId = event.headlessConversationId;
        }
        if (event.modelName) openAgy.model = event.modelName;
        if (event.usage) openAgy.usage = event.usage;
        if (openAgy.activities) {
          openAgy.activities = openAgy.activities.map((a) =>
            a.status === 'running' ? { ...a, status: 'done' as const } : a,
          );
        }
        openAgy.updatedAt = now;
        openAgy.completedAt = now;
        openAgy.durationMs = Math.max(0, Date.parse(now) - Date.parse(openAgy.createdAt));
        room.updatedAt = now;
        changed = true;
      }
    }

    return changed;
  }

  getRoom(roomId?: string): RoundtableRoom {
    this.drainHookInbox();
    let room: RoundtableRoom | undefined;
    if (roomId && this.store.rooms[roomId]) {
      room = this.store.rooms[roomId];
    } else {
      room = this.store.rooms[this.store.activeRoomId] || Object.values(this.store.rooms)[0];
      if (room) this.store.activeRoomId = room.id;
    }
    if (!room) {
      room = this.createInitialRoom(undefined, undefined, this.activeContext?.conversationId, 1);
      this.store.rooms[room.id] = room;
      this.store.activeRoomId = room.id;
      this.bumpRevisionAndSave();
      return room;
    }
    if (this.syncRoomWithConversation(room)) {
      this.bumpRevisionAndSave();
    }
    return room;
  }

  ensureRoomForOpen(opts?: {
    roomId?: string;
    title?: string;
    workspacePath?: string;
    conversationId?: string;
    mcpRootCwd?: string;
  }): RoundtableRoom {
    this.drainHookInbox();
    const ctx = this.activeContext;
    const explicitConvId = opts?.conversationId?.trim() || undefined;
    const explicitWs = isExistingDir(opts?.workspacePath) ? opts?.workspacePath : undefined;
    const preferredCwd =
      explicitWs || (isExistingDir(opts?.mcpRootCwd) ? opts?.mcpRootCwd : undefined);
    const hasExplicitBind = Boolean(explicitConvId || explicitWs);

    if (opts?.roomId && this.store.rooms[opts.roomId]) {
      this.store.activeRoomId = opts.roomId;
      const room = this.store.rooms[opts.roomId];
      if (explicitConvId) room.conversationId = explicitConvId;
      if (hasExplicitBind) room.boundToConversation = true;
      if (preferredCwd && room.cwd !== preferredCwd) {
        room.cwd = preferredCwd;
        room.codexSessionId = undefined;
      }
      this.syncRoomWithConversation(room, preferredCwd);
      this.bumpRevisionAndSave();
      return room;
    }

    const targetConvId = explicitConvId || ctx?.conversationId;
    const targetCwd = this.resolveConversationWorkspace(targetConvId, preferredCwd) || this.defaultCwd();

    // 1. If a room is already linked to the target main conversation, open & sync it
    if (targetConvId) {
      const linked = Object.values(this.store.rooms).find((r) => r.conversationId === targetConvId);
      if (linked) {
        this.store.activeRoomId = linked.id;
        if (hasExplicitBind) linked.boundToConversation = true;
        this.syncRoomWithConversation(linked, preferredCwd);
        if (opts?.title && linked.messages.length === 0) {
          linked.title = opts.title.trim();
        }
        this.bumpRevisionAndSave();
        return linked;
      }
    }

    const active = this.getRoom();

    // 2. If active room is empty, rebind it cleanly to this conversation & workspace
    if (active.messages.length === 0) {
      if (targetConvId) active.conversationId = targetConvId;
      if (hasExplicitBind) active.boundToConversation = true;
      if (active.settings.followWorkspace !== false && active.cwd !== targetCwd) {
        active.cwd = targetCwd;
        active.codexSessionId = undefined;
      }
      if (opts?.title?.trim()) {
        active.title = opts.title.trim();
      } else if (isAutoTitle(active.title)) {
        active.title = makeAutoTitle(active.cwd);
      }
      if (ctx?.modelName) active.agyModel = ctx.modelName;
      active.updatedAt = nowIso();
      this.bumpRevisionAndSave();
      return active;
    }

    // 3. Active room belongs to a different conversation (or different workspace) with messages:
    //    auto-create a dedicated room bound to this conversation so workspaces never clash!
    if (
      (targetConvId && active.conversationId && active.conversationId !== targetConvId) ||
      (preferredCwd && active.cwd !== preferredCwd)
    ) {
      const count = Object.keys(this.store.rooms).length + 1;
      const fresh = this.createInitialRoom(
        opts?.title?.trim() || makeAutoTitle(targetCwd, count),
        targetCwd,
        targetConvId,
        count,
      );
      if (hasExplicitBind) fresh.boundToConversation = true;
      fresh.settings = { ...normalizeSettings(active.settings), followWorkspace: true };
      this.store.rooms[fresh.id] = fresh;
      this.store.activeRoomId = fresh.id;
      this.bumpRevisionAndSave();
      return fresh;
    }

    // 4. Same conversation or unbound room
    if (targetConvId && !active.conversationId) {
      active.conversationId = targetConvId;
    }
    if (hasExplicitBind) active.boundToConversation = true;
    this.syncRoomWithConversation(active, preferredCwd);
    this.bumpRevisionAndSave();
    return active;
  }

  createRoom(opts?: { title?: string; cwd?: string }): RoundtableRoom {
    this.drainHookInbox();
    const count = Object.keys(this.store.rooms).length + 1;
    const current = this.getRoom();
    const explicitCwd = opts?.cwd?.trim();
    const resolvedCwd =
      explicitCwd ||
      this.resolveConversationWorkspace(this.activeContext?.conversationId) ||
      current.cwd ||
      this.defaultCwd();

    const room = this.createInitialRoom(
      opts?.title?.trim() || makeAutoTitle(resolvedCwd, count),
      resolvedCwd,
      this.activeContext?.conversationId,
      count,
    );
    room.settings = {
      ...normalizeSettings(current.settings),
      followWorkspace: explicitCwd ? false : true,
    };
    this.store.rooms[room.id] = room;
    this.store.activeRoomId = room.id;
    this.bumpRevisionAndSave();
    return room;
  }

  selectRoom(roomId: string): RoundtableRoom {
    this.drainHookInbox();
    if (!this.store.rooms[roomId]) {
      throw new Error(`Room not found: ${roomId}`);
    }
    this.store.activeRoomId = roomId;
    const room = this.store.rooms[roomId];
    this.syncRoomWithConversation(room);
    this.bumpRevisionAndSave();
    return room;
  }

  renameRoom(roomId: string, title: string): RoundtableRoom {
    const room = this.getRoom(roomId);
    room.title = title.trim() || room.title;
    room.updatedAt = nowIso();
    this.bumpRevisionAndSave();
    return room;
  }

  deleteRoom(roomId: string): RoundtableRoom {
    this.drainHookInbox();
    delete this.store.rooms[roomId];
    const remaining = Object.values(this.store.rooms).sort((a, b) =>
      b.updatedAt.localeCompare(a.updatedAt),
    );
    if (remaining.length === 0) {
      const cwd = this.resolveConversationWorkspace(this.activeContext?.conversationId) || this.defaultCwd();
      const fresh = this.createInitialRoom(undefined, cwd, this.activeContext?.conversationId, 1);
      this.store.rooms[fresh.id] = fresh;
      this.store.activeRoomId = fresh.id;
    } else if (this.store.activeRoomId === roomId || !this.store.rooms[this.store.activeRoomId]) {
      this.store.activeRoomId = remaining[0].id;
    }
    this.bumpRevisionAndSave();
    return this.store.rooms[this.store.activeRoomId];
  }

  resetCodexSession(roomId: string): RoundtableRoom {
    const room = this.getRoom(roomId);
    room.codexSessionId = undefined;
    room.updatedAt = nowIso();
    this.bumpRevisionAndSave();
    return room;
  }

  clearMessages(roomId: string): RoundtableRoom {
    const room = this.getRoom(roomId);
    room.messages = [];
    room.roundCounter = 0;
    room.codexSessionId = undefined;
    room.pendingFollowup = null;
    room.relay = null;
    room.updatedAt = nowIso();
    this.bumpRevisionAndSave();
    return room;
  }

  updateSettings(
    roomId: string,
    patch: Partial<RoundtableSettings> & { cwd?: string; title?: string },
  ): RoundtableRoom {
    const room = this.getRoom(roomId);
    room.settings = normalizeSettings(room.settings);

    const { cwd, title, ...rawSettings } = patch;
    // Only merge defined keys so partial updates never wipe existing settings!
    const definedSettings: Partial<RoundtableSettings> = {};
    for (const [k, v] of Object.entries(rawSettings)) {
      if (v !== undefined) {
        (definedSettings as Record<string, unknown>)[k] = v;
      }
    }

    if (typeof title === 'string' && title.trim()) {
      room.title = title.trim();
    }

    room.settings = { ...room.settings, ...definedSettings };

    if (typeof cwd === 'string' && cwd.trim()) {
      const resolved = cwd.trim().startsWith('~')
        ? path.join(os.homedir(), cwd.trim().slice(1))
        : path.resolve(cwd.trim());
      if (!isExistingDir(resolved)) {
        throw new Error(`工作目录不存在或不是目录：${resolved}`);
      }
      if (room.cwd !== resolved) {
        room.cwd = resolved;
        room.codexSessionId = undefined;
      }
      // Explicitly editing cwd switches to manual pin unless caller explicitly asked to followWorkspace
      if (definedSettings.followWorkspace === undefined) {
        room.settings.followWorkspace = false;
      }
    } else if (definedSettings.followWorkspace === true) {
      // Immediately snap back to the current main conversation workspace
      const mainCwd =
        (this.activeContext?.conversationId
          ? extractContextDir(this.conversations[this.activeContext.conversationId])
          : undefined) ||
        extractContextDir(this.activeContext) ||
        this.resolveConversationWorkspace(room.conversationId);
      if (this.activeContext?.conversationId) {
        room.conversationId = this.activeContext.conversationId;
      }
      if (mainCwd && room.cwd !== mainCwd) {
        room.cwd = mainCwd;
        room.codexSessionId = undefined;
      }
    }

    room.updatedAt = nowIso();
    this.bumpRevisionAndSave();
    return room;
  }

  nextRound(roomId: string): { roundId: string; roundNumber: number } {
    const room = this.getRoom(roomId);
    room.roundCounter += 1;
    const roundNumber = room.roundCounter;
    const roundId = makeId(`r${roundNumber}`);
    room.updatedAt = nowIso();
    this.bumpRevisionAndSave();
    return { roundId, roundNumber };
  }

  appendMessage(
    roomId: string,
    msg: Omit<RoundtableMessage, 'id' | 'createdAt' | 'updatedAt'> & { id?: string },
  ): RoundtableMessage {
    const room = this.getRoom(roomId);
    const now = nowIso();
    const full: RoundtableMessage = {
      ...msg,
      id: msg.id || makeId(msg.speaker),
      createdAt: now,
      updatedAt: now,
    };
    room.messages.push(full);
    if (msg.roundNumber > room.roundCounter) {
      room.roundCounter = msg.roundNumber;
    }
    room.updatedAt = now;
    this.bumpRevisionAndSave();
    return full;
  }

  updateMessage(
    roomId: string,
    messageId: string,
    updater: (msg: RoundtableMessage) => void,
    persist = true,
  ): RoundtableMessage | undefined {
    const room = this.store.rooms[roomId];
    if (!room) return undefined;
    const msg = room.messages.find((m) => m.id === messageId);
    if (!msg) return undefined;
    updater(msg);
    const now = nowIso();
    msg.updatedAt = now;
    if (msg.status === 'done' || msg.status === 'error' || msg.status === 'cancelled') {
      if (!msg.completedAt) msg.completedAt = now;
      if (msg.durationMs === undefined) {
        msg.durationMs = Math.max(0, Date.parse(msg.completedAt) - Date.parse(msg.createdAt));
      }
    }
    room.updatedAt = now;
    if (persist) {
      this.bumpRevisionAndSave();
    } else {
      this.store.revision += 1;
    }
    return msg;
  }

  setCodexSessionId(roomId: string, sessionId: string): void {
    const room = this.store.rooms[roomId];
    if (!room || room.codexSessionId === sessionId) return;
    room.codexSessionId = sessionId;
    room.updatedAt = nowIso();
    this.bumpRevisionAndSave();
  }

  setPendingFollowup(roomId: string, followup: RoundtableRoom['pendingFollowup']): void {
    const room = this.store.rooms[roomId];
    if (!room) return;
    room.pendingFollowup = followup ?? null;
    room.updatedAt = nowIso();
    this.bumpRevisionAndSave();
  }

  setRelay(roomId: string, relay: RelayState | null): void {
    const room = this.store.rooms[roomId];
    if (!room) return;
    room.relay = relay;
    room.updatedAt = nowIso();
    this.bumpRevisionAndSave();
  }

  updateRelay(roomId: string, updater: (relay: RelayState) => void): RelayState | null {
    const room = this.store.rooms[roomId];
    if (!room || !room.relay) return null;
    updater(room.relay);
    room.relay.updatedAt = nowIso();
    room.updatedAt = room.relay.updatedAt;
    this.bumpRevisionAndSave();
    return room.relay;
  }

  /**
   * Evaluates an active auto-relay state machine for a room:
   * - Pauses safely if any waited message errored or was cancelled.
   * - Advances completedSteps when an in-flight relay step finishes.
   * - Stops early on `[CONSENSUS]` (after >= 2 steps) or when completedSteps >= totalSteps.
   * - Returns which speaker is ready to be dispatched next (`'agy' | 'codex' | null`).
   */
  evaluateRelay(roomId: string): { readyFor: 'agy' | 'codex' | null; relay: RelayState | null } {
    this.drainHookInbox();
    const room = this.store.rooms[roomId];
    if (!room || !room.relay) return { readyFor: null, relay: null };

    const relay = room.relay;
    if (relay.status !== 'running') {
      return { readyFor: null, relay };
    }

    const now = nowIso();
    const waitedMsgs = relay.waitForMessageIds
      .map((id) => room.messages.find((m) => m.id === id))
      .filter((m): m is RoundtableMessage => Boolean(m));

    // Pause cleanly if any waited speaker errored or was cancelled
    const failed = waitedMsgs.find((m) => m.status === 'error' || m.status === 'cancelled');
    if (failed) {
      relay.status = 'paused';
      relay.reason =
        failed.status === 'cancelled'
          ? '本轮有发言被中止，自动轮流已暂停（可点击继续或结束）。'
          : '本轮有发言执行异常，自动轮流已暂停（可排查后点击继续）。';
      relay.updatedAt = now;
      room.updatedAt = now;
      this.bumpRevisionAndSave();
      return { readyFor: null, relay };
    }

    // Still waiting for in-progress speaker(s)
    if (waitedMsgs.some((m) => m.status === 'pending' || m.status === 'streaming')) {
      return { readyFor: null, relay };
    }

    // All waited messages are done! Process completion of the latest step if not already accounted for
    let changed = false;
    if (relay.inFlightMessageId) {
      const finishedMsg = room.messages.find((m) => m.id === relay.inFlightMessageId);
      relay.inFlightMessageId = undefined;
      relay.waitForMessageIds = [];
      changed = true;

      if (finishedMsg && finishedMsg.status === 'done') {
        relay.completedSteps += 1;
        relay.lastPeerMessageId = finishedMsg.id;

        const hasConsensusTag =
          relay.stopOnConsensus &&
          relay.completedSteps >= 2 &&
          /\[CONSENSUS\]/i.test(finishedMsg.content || '');

        if (hasConsensusTag) {
          finishedMsg.consensusReached = true;
          relay.status = 'done';
          relay.reason = `双方已达成共识，自动轮流提前收尾（共 ${relay.completedSteps} 棒）`;
          relay.updatedAt = now;
          this.appendMessage(room.id, {
            roundId: finishedMsg.roundId,
            roundNumber: finishedMsg.roundNumber,
            speaker: 'system',
            content: `✅ 双方已达成共识，自动轮流提前收尾（共 ${relay.completedSteps} 棒）`,
            status: 'done',
            kind: 'relay',
          });
          return { readyFor: null, relay };
        }

        if (relay.completedSteps >= relay.totalSteps) {
          relay.status = 'done';
          relay.reason = `自动轮流讨论已完成（共 ${relay.completedSteps} 棒）`;
          relay.updatedAt = now;
          this.appendMessage(room.id, {
            roundId: finishedMsg.roundId,
            roundNumber: finishedMsg.roundNumber,
            speaker: 'system',
            content: `✅ 自动轮流讨论已完成（共 ${relay.completedSteps} 棒）`,
            status: 'done',
            kind: 'relay',
          });
          return { readyFor: null, relay };
        }
      }
    } else if (relay.waitForMessageIds.length > 0) {
      // Transitioning from initial parallel Round #N -> Step 1 of alternating relay
      const peerSpeaker = relay.nextSpeaker === 'codex' ? 'agy' : 'codex';
      const peerMsg = waitedMsgs.find((m) => m.speaker === peerSpeaker) || waitedMsgs[waitedMsgs.length - 1];
      if (peerMsg) {
        relay.lastPeerMessageId = peerMsg.id;
      }
      relay.waitForMessageIds = [];
      changed = true;
    }

    // Safety guard: auto-pause if a relay sat idle > 15 minutes (e.g., panel closed overnight)
    const lastTouchedMs = Date.parse(relay.updatedAt || relay.startedAt);
    if (Number.isFinite(lastTouchedMs) && Date.now() - lastTouchedMs > 15 * 60 * 1000) {
      relay.status = 'paused';
      relay.reason = '自动轮流静默超时，已自动暂停（可点击继续）。';
      relay.updatedAt = now;
      room.updatedAt = now;
      this.bumpRevisionAndSave();
      return { readyFor: null, relay };
    }

    if (changed) {
      relay.updatedAt = now;
      room.updatedAt = now;
      this.bumpRevisionAndSave();
    }

    if (relay.completedSteps >= relay.totalSteps) {
      relay.status = 'done';
      relay.updatedAt = now;
      room.updatedAt = now;
      this.bumpRevisionAndSave();
      return { readyFor: null, relay };
    }

    return { readyFor: relay.nextSpeaker, relay };
  }

  postAgyReply(params: {
    roomId?: string;
    messageId?: string;
    content: string;
    model?: string;
  }): { room: RoundtableRoom; message: RoundtableMessage } {
    this.drainHookInbox();
    const room = this.getRoom(params.roomId);
    const now = nowIso();

    let target: RoundtableMessage | undefined;
    if (params.messageId) {
      target = room.messages.find((m) => m.id === params.messageId);
    }
    if (!target) {
      target = [...room.messages]
        .reverse()
        .find((m) => m.speaker === 'agy' && (m.status === 'pending' || m.status === 'streaming'));
    }

    // Never let an unrelated concurrent tab's activeContext.modelName taint this room's AGY reply!
    const roomMainModel = this.getRoomMainAgyModel(room);

    if (target) {
      const resolvedModel = params.model || target.model || roomMainModel;
      target.content = params.content.trim();
      target.status = 'done';
      if (resolvedModel) target.model = resolvedModel;
      if (!target.headlessConversationId && resolvedModel && !room.agyModel) {
        room.agyModel = resolvedModel;
      }
      if (target.activities) {
        target.activities = target.activities.map((a) =>
          a.status === 'running' ? { ...a, status: 'done' as const } : a,
        );
      }
      target.updatedAt = now;
      target.completedAt = now;
      target.durationMs = Math.max(0, Date.parse(now) - Date.parse(target.createdAt));
      room.updatedAt = now;
      this.cleanupPendingPrompt(target.id);
      this.bumpRevisionAndSave();
      return { room, message: target };
    }

    const latestRoundMsg = room.messages[room.messages.length - 1];
    const roundNumber = latestRoundMsg ? latestRoundMsg.roundNumber : ++room.roundCounter;
    const roundId = latestRoundMsg ? latestRoundMsg.roundId : makeId(`r${roundNumber}`);
    const fallbackModel = params.model || roomMainModel;

    const created = this.appendMessage(room.id, {
      roundId,
      roundNumber,
      speaker: 'agy',
      content: params.content.trim(),
      status: 'done',
      completedAt: now,
      durationMs: 0,
      model: fallbackModel,
    });
    return { room, message: created };
  }

  attachHeadlessAgySession(params: {
    roomId?: string;
    messageId: string;
    headlessConversationId?: string;
    error?: string;
  }): RoundtableRoom {
    this.drainHookInbox();
    const room = this.getRoom(params.roomId);
    const msg = room.messages.find((m) => m.id === params.messageId && m.speaker === 'agy');
    if (!msg) return room;

    const now = nowIso();
    if (params.error) {
      if (msg.status === 'pending' || msg.status === 'streaming') {
        msg.status = 'error';
        msg.error = params.error;
        msg.updatedAt = now;
        msg.completedAt = now;
        msg.durationMs = Math.max(0, Date.parse(now) - Date.parse(msg.createdAt));
        room.updatedAt = now;
        this.cleanupPendingPrompt(msg.id);
        this.bumpRevisionAndSave();
      }
      return room;
    }

    if (params.headlessConversationId) {
      let changed = false;
      // Do NOT overwrite headlessConversationId if hooks/run_hook.py already redirected to an exact-model conversation!
      if (!msg.headlessConversationId) {
        msg.headlessConversationId = params.headlessConversationId;
        changed = true;
      }
      if (msg.status === 'pending') {
        msg.status = 'streaming';
        changed = true;
      }
      if (!msg.activities || msg.activities.length === 0) {
        msg.activities = [
          {
            id: 'agy_boot',
            kind: 'status',
            label: msg.model
              ? `无头后台 AGY (${msg.model}) 已启动，正在思考…`
              : '无头后台 AGY 会话已启动，正在思考…',
            status: 'running',
          },
        ];
        changed = true;
      }
      if (changed) {
        msg.updatedAt = now;
        room.updatedAt = now;
        this.bumpRevisionAndSave();
      }
    }
    return room;
  }

  /**
   * Tails any open headless AGY message's transcript.jsonl on disk so the Roundtable panel
   * displays live tool/thinking activities and recovers completion even if hooks fail.
   */
  syncOpenHeadlessAgyMessages(roomId?: string): boolean {
    const room = this.store.rooms[roomId || this.store.activeRoomId];
    if (!room) return false;

    let changed = false;
    const now = nowIso();

    for (const msg of room.messages) {
      if (
        msg.speaker !== 'agy' ||
        (msg.status !== 'pending' && msg.status !== 'streaming') ||
        !msg.headlessConversationId
      ) {
        continue;
      }

      const snap = inspectHeadlessAgyTranscript(msg.headlessConversationId);
      if (!snap) continue;

      if (msg.status === 'pending') {
        msg.status = 'streaming';
        changed = true;
      }
      if (snap.model && msg.model !== snap.model) {
        msg.model = snap.model;
        if (!room.agyModel) room.agyModel = snap.model;
        changed = true;
      }
      if (snap.activities.length > 0) {
        const prevSig = JSON.stringify(msg.activities || []);
        const nextSig = JSON.stringify(snap.activities);
        if (prevSig !== nextSig) {
          msg.activities = snap.activities;
          changed = true;
        }
      }

      // Safety-net completion: if AGY produced a DONE final text reply without calling
      // roundtable_post_agy_reply and the transcript file has been quiet for >= 2.5s
      if (snap.finalContent && !snap.postedViaTool) {
        const hasRunningAct = snap.activities.some((a) => a.status === 'running');
        if (!hasRunningAct) {
          let quietEnough = false;
          try {
            const tPath = resolveTranscriptPath(msg.headlessConversationId);
            const stat = fs.statSync(tPath);
            quietEnough = Date.now() - stat.mtimeMs >= 2500;
          } catch {
            // ignore
          }
          if (quietEnough) {
            msg.content = snap.finalContent;
            msg.status = 'done';
            if (snap.usage) msg.usage = snap.usage;
            if (msg.activities) {
              msg.activities = msg.activities.map((a) =>
                a.status === 'running' ? { ...a, status: 'done' as const } : a,
              );
            }
            msg.completedAt = now;
            msg.durationMs = Math.max(0, Date.parse(now) - Date.parse(msg.createdAt));
            changed = true;
          }
        }
      }

      if (changed) {
        msg.updatedAt = now;
        room.updatedAt = now;
      }
    }

    if (changed) {
      this.bumpRevisionAndSave();
    }
    return changed;
  }

  private collectKnownWorkspaces(): WorkspaceOption[] {
    const byDir = new Map<string, WorkspaceOption>();

    const add = (dir?: string, conversationId?: string, updatedAt?: string) => {
      if (!isExistingDir(dir)) return;
      const existing = byDir.get(dir);
      if (!existing || (updatedAt && (!existing.updatedAt || updatedAt > existing.updatedAt))) {
        byDir.set(dir, {
          cwd: dir,
          label: path.basename(dir) || dir,
          conversationId,
          updatedAt,
        });
      }
    };

    for (const root of this.mcpRoots) {
      add(root, undefined, nowIso());
    }
    if (this.activeContext) {
      add(extractContextDir(this.activeContext), this.activeContext.conversationId, this.activeContext.updatedAt);
    }
    for (const [convId, ctx] of Object.entries(this.conversations)) {
      add(extractContextDir(ctx), convId, ctx.updatedAt);
    }

    return Array.from(byDir.values()).sort((a, b) =>
      (b.updatedAt || '').localeCompare(a.updatedAt || ''),
    );
  }

  buildStatePayload(opts: {
    roomId?: string;
    sinceRevision?: number;
    runningCodexMessageIds: string[];
  }): RoundtableStatePayload {
    this.drainHookInbox();
    const room = this.getRoom(opts.roomId);

    let readyFollowup: RoundtableStatePayload['readyFollowup'] = null;
    if (room.pendingFollowup && !room.pendingFollowup.triggered) {
      const src = room.messages.find((m) => m.id === room.pendingFollowup!.sourceMessageId);
      if (src && src.status === 'done') {
        readyFollowup = {
          roomId: room.id,
          roundId: room.pendingFollowup.roundId,
          nextSpeaker: room.pendingFollowup.nextSpeaker,
          sourceMessageId: room.pendingFollowup.sourceMessageId,
          targetMessageId: room.pendingFollowup.targetMessageId,
        };
      }
    }

    const { readyFor, relay } = this.evaluateRelay(room.id);
    const readyRelay: RoundtableStatePayload['readyRelay'] =
      readyFor && relay
        ? {
            roomId: room.id,
            relayId: relay.id,
            nextSpeaker: readyFor,
            completedSteps: relay.completedSteps,
            totalSteps: relay.totalSteps,
          }
        : null;

    const revAfter = this.store.revision;
    const codexInfo = resolveCodexBinary();
    const catalog = getCodexModelsCatalog();

    if (
      typeof opts.sinceRevision === 'number' &&
      opts.sinceRevision === revAfter &&
      !readyFollowup &&
      !readyRelay
    ) {
      return {
        revision: revAfter,
        unchanged: true,
        rooms: [],
        codexModels: [],
        codexConfigDefaultModel: catalog.defaultModel,
        codexAvailable: Boolean(codexInfo.bin),
        codexVersion: codexInfo.version,
        agyModels: [],
        activeContext: this.activeContext,
        runningCodexMessageIds: opts.runningCodexMessageIds,
        readyFollowup: null,
        readyRelay: null,
      };
    }

    const rooms: RoomSummary[] = Object.values(this.store.rooms)
      .map((r) => ({
        id: r.id,
        title: r.title,
        updatedAt: r.updatedAt,
        messageCount: r.messages.length,
        conversationId: r.conversationId,
        cwd: r.cwd,
        hasRunning:
          r.messages.some((m) => m.status === 'pending' || m.status === 'streaming') ||
          r.relay?.status === 'running',
      }))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

    return {
      revision: revAfter,
      unchanged: false,
      room,
      rooms,
      codexModels: catalog.models,
      codexConfigDefaultModel: catalog.defaultModel,
      codexAvailable: Boolean(codexInfo.bin),
      codexVersion: codexInfo.version,
      agyModels: getAgyModelsCatalog(),
      activeContext: this.activeContext,
      knownWorkspaces: this.collectKnownWorkspaces(),
      runningCodexMessageIds: opts.runningCodexMessageIds,
      readyFollowup,
      readyRelay,
    };
  }
}
