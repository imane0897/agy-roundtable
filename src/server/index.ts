import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  registerAppResource,
  registerAppTool,
  RESOURCE_MIME_TYPE,
} from '@modelcontextprotocol/ext-apps/server';
import { z } from 'zod';
import type {
  AgyReasoningEffort,
  AgySessionMode,
  CodexReasoningEffort,
  CodexSandboxMode,
  RelayState,
  ReplyMode,
  RoundtableMessage,
  RoundtableRoom,
  SendTurnResponse,
  TargetAudience,
  ViewMode,
} from '../shared/types.js';
import { resolveTargetAgyModel } from './agyModels.js';
import { readMainConversationDigest } from './agyTranscript.js';
import { CodexRunner } from './codexRunner.js';
import {
  extractContextFromExtra,
  normalizeWorkspacePath,
  sameWorkspacePath,
} from './contextResolver.js';
import { buildAgyPrompt, exportRoomMarkdown, type RelayPromptMeta } from './prompts.js';
import { RoundtableStore } from './store.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGIN_ROOT = path.resolve(__dirname, '..');

function parseArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx >= 0 && process.argv[idx + 1]) return process.argv[idx + 1];
  const prefix = `${flag}=`;
  const hit = process.argv.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : undefined;
}

const DATA_DIR =
  parseArg('--data-dir') ||
  process.env.ROUNDTABLE_DATA_DIR ||
  process.env.PLUGIN_DATA ||
  path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', 'roundtable');

const APP_URI = 'ui://roundtable/app.html';

const store = new RoundtableStore(DATA_DIR);
const codexRunner = new CodexRunner(store);

function readUiHtml(): string {
  const htmlPath =
    process.env.ROUNDTABLE_APP_HTML || path.join(PLUGIN_ROOT, 'dist', 'index.html');
  if (fs.existsSync(htmlPath)) {
    return fs.readFileSync(htmlPath, 'utf8');
  }
  return `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Roundtable</title></head>
<body style="font-family:system-ui;padding:24px;">
  <h3>Roundtable UI 尚未构建</h3>
  <p>未找到前端文件：<code>${htmlPath}</code>。请在项目目录执行 <code>npm run build</code>。</p>
</body>
</html>`;
}

interface StateQueryOpts {
  sinceRevision?: number;
  scopeWorkspace?: string;
  includeAllProjects?: boolean;
  clientId?: string;
}

function makeState(roomId?: string, opts?: StateQueryOpts | number) {
  const normalized: StateQueryOpts =
    typeof opts === 'number' ? { sinceRevision: opts } : opts || {};
  return store.buildStatePayload({
    roomId,
    sinceRevision: normalized.sinceRevision,
    scopeWorkspace: normalized.scopeWorkspace,
    includeAllProjects: normalized.includeAllProjects,
    clientId: normalized.clientId,
    runningCodexMessageIds: codexRunner.getRunningMessageIds(),
  });
}

function getAgySessionMode(room: RoundtableRoom): AgySessionMode {
  return room.settings.agySessionMode === 'main' ? 'main' : 'headless';
}

function getEffectiveAgyModelForRoom(room: RoundtableRoom): string | undefined {
  const mainConvModel = store.getRoomMainAgyModel(room);
  if (getAgySessionMode(room) === 'main') {
    return mainConvModel;
  }
  return (
    resolveTargetAgyModel({
      selectedModel: room.settings.agyModel,
      selectedEffort: room.settings.agyReasoningEffort,
      mainConvModel,
    }) || mainConvModel
  );
}

function buildRoomAgyPrompt(params: {
  room: RoundtableRoom;
  roundNumber: number;
  agyMessageId: string;
  userPrompt: string;
  mode: 'parallel' | 'codex_first' | 'agy_only' | 'crosstalk' | 'relay';
  peerCodexMessage?: RoundtableMessage | null;
  relayMeta?: RelayPromptMeta;
}): { agyPrompt: string; agySessionMode: AgySessionMode; targetModel?: string } {
  const agySessionMode = getAgySessionMode(params.room);
  const headless = agySessionMode === 'headless';
  const mainConvModel = store.getRoomMainAgyModel(params.room);
  const targetModel = headless
    ? resolveTargetAgyModel({
        selectedModel: params.room.settings.agyModel,
        selectedEffort: params.room.settings.agyReasoningEffort,
        mainConvModel,
      })
    : undefined;
  const mainContextDigest =
    headless && params.room.settings.syncMainContext !== false
      ? readMainConversationDigest(params.room.conversationId)
      : undefined;

  const agyPrompt = buildAgyPrompt({
    ...params,
    headless,
    targetModel,
    mainContextDigest,
  });

  if (headless) {
    // Save full untruncated prompt so hooks/run_hook.py can route to the exact model+effort cleanly
    store.savePendingPrompt(params.agyMessageId, agyPrompt);
    if (targetModel) {
      store.updateMessage(params.room.id, params.agyMessageId, (m) => {
        m.model = targetModel;
      });
    }
  }

  return { agyPrompt, agySessionMode, targetModel };
}

function makeRelayId(): string {
  return `relay_${crypto.randomBytes(5).toString('hex')}`;
}

function dispatchNextRelayStep(
  roomId: string,
  opts?: { expectedRelayId?: string; expectedCompletedSteps?: number },
): {
  dispatched: boolean;
  speaker?: 'agy' | 'codex';
  agyPrompt?: string;
  agySessionMode?: AgySessionMode;
  messageId?: string;
} {
  const { readyFor, relay } = store.evaluateRelay(roomId);
  if (!readyFor || !relay) return { dispatched: false };

  if (opts?.expectedRelayId && relay.id !== opts.expectedRelayId) {
    return { dispatched: false };
  }
  if (
    typeof opts?.expectedCompletedSteps === 'number' &&
    relay.completedSteps !== opts.expectedCompletedSteps
  ) {
    return { dispatched: false };
  }

  const room = store.getRoom(roomId);
  const nextSpeaker = readyFor;
  const nextStep = relay.completedSteps + 1;
  const isFinal = nextStep >= relay.totalSteps;
  const allowConsensus = relay.stopOnConsensus && nextStep >= 2;
  const relayMeta: RelayPromptMeta = {
    step: nextStep,
    totalSteps: relay.totalSteps,
    isFinal,
    allowConsensus,
  };

  // Reuse currentRoundId if nextSpeaker hasn't spoken in it yet; otherwise start a fresh round
  let roundId = relay.currentRoundId;
  let roundNumber = relay.currentRoundNumber;
  const alreadySpokeInCurrentRound =
    !roundId ||
    room.messages.some((m) => m.roundId === roundId && m.speaker === nextSpeaker);
  if (alreadySpokeInCurrentRound) {
    const allocated = store.nextRound(roomId);
    roundId = allocated.roundId;
    roundNumber = allocated.roundNumber;
  }

  const otherSpeaker: 'agy' | 'codex' = nextSpeaker === 'agy' ? 'codex' : 'agy';
  const freshRoom = store.getRoom(roomId);
  const peerMsg =
    (relay.lastPeerMessageId
      ? freshRoom.messages.find((m) => m.id === relay.lastPeerMessageId && m.speaker === otherSpeaker)
      : undefined) ||
    [...freshRoom.messages].reverse().find((m) => m.speaker === otherSpeaker && m.status === 'done') ||
    null;

  if (nextSpeaker === 'codex') {
    const codexMsg = store.appendMessage(roomId, {
      roundId,
      roundNumber,
      speaker: 'codex',
      content: '',
      status: 'pending',
      model: freshRoom.settings.codexModel || 'codex-default',
      sandbox: freshRoom.settings.codexSandbox,
      reasoningEffort: freshRoom.settings.codexReasoningEffort,
      kind: 'relay',
      relayStep: nextStep,
      relayTotalSteps: relay.totalSteps,
    });

    store.updateRelay(roomId, (r) => {
      r.currentRoundId = roundId;
      r.currentRoundNumber = roundNumber;
      r.waitForMessageIds = [codexMsg.id];
      r.inFlightMessageId = codexMsg.id;
      r.nextSpeaker = 'agy';
    });

    codexRunner.start({
      roomId,
      messageId: codexMsg.id,
      roundNumber,
      userPrompt: relay.topic,
      mode: 'relay',
      peerAgyMessageId: peerMsg?.id,
      relayMeta,
    });

    return { dispatched: true, speaker: 'codex', messageId: codexMsg.id };
  }

  // nextSpeaker === 'agy'
  const agyMsg = store.appendMessage(roomId, {
    roundId,
    roundNumber,
    speaker: 'agy',
    content: '',
    status: 'pending',
    model: getEffectiveAgyModelForRoom(freshRoom),
    kind: 'relay',
    relayStep: nextStep,
    relayTotalSteps: relay.totalSteps,
  });

  store.updateRelay(roomId, (r) => {
    r.currentRoundId = roundId;
    r.currentRoundNumber = roundNumber;
    r.waitForMessageIds = [agyMsg.id];
    r.inFlightMessageId = agyMsg.id;
    r.nextSpeaker = 'codex';
  });

  const { agyPrompt, agySessionMode } = buildRoomAgyPrompt({
    room: store.getRoom(roomId),
    roundNumber,
    agyMessageId: agyMsg.id,
    userPrompt: relay.topic,
    mode: 'relay',
    peerCodexMessage: peerMsg,
    relayMeta,
  });

  return { dispatched: true, speaker: 'agy', agyPrompt, agySessionMode, messageId: agyMsg.id };
}

function maybeAutoAdvanceRelayForCodex(roomId: string): boolean {
  const { readyFor } = store.evaluateRelay(roomId);
  if (readyFor === 'codex') {
    const res = dispatchNextRelayStep(roomId);
    return res.dispatched;
  }
  return false;
}

function maybeAutoTriggerCodexFollowup(roomId: string): void {
  const room = store.getRoom(roomId);
  const pf = room.pendingFollowup;
  if (pf && !pf.triggered && pf.waitingFor === 'agy' && pf.nextSpeaker === 'codex') {
    const agyMsg = room.messages.find((m) => m.id === pf.sourceMessageId);
    if (agyMsg && agyMsg.status === 'done') {
      store.setPendingFollowup(roomId, { ...pf, triggered: true });
      codexRunner.start({
        roomId,
        messageId: pf.targetMessageId,
        roundNumber: pf.roundNumber,
        userPrompt: pf.userPrompt,
        mode: 'agy_first',
        peerAgyMessageId: pf.sourceMessageId,
      });
    }
  }
  maybeAutoAdvanceRelayForCodex(roomId);
}

const server = new McpServer({
  name: 'roundtable',
  version: '0.1.0',
});

// 1. Register the self-contained MCP App HTML resource
registerAppResource(
  server,
  'Roundtable UI',
  APP_URI,
  {
    _meta: {
      ui: {
        prefersBorder: false,
      },
    },
  },
  async () => ({
    contents: [
      {
        uri: APP_URI,
        mimeType: RESOURCE_MIME_TYPE,
        text: readUiHtml(),
        _meta: {
          ui: {
            prefersBorder: false,
          },
        },
      },
    ],
  }),
);

// 2. Entrypoint & model-callable tool: open / focus the Roundtable UI panel
const openSchema = z.object({
  roomId: z.string().optional().describe('Optional existing room ID to open.'),
  title: z.string().optional().describe('Optional title if starting a fresh empty room.'),
  workspacePath: z.string().optional().describe('Optional workspace directory for Codex.'),
  conversationId: z.string().optional().describe('Optional current AGY conversation ID for exact room binding.'),
});

async function refreshMcpRootsIfSupported(): Promise<string | undefined> {
  try {
    const caps = server.server.getClientCapabilities();
    if (!caps?.roots) return undefined;
    const res = await server.server.listRoots();
    const dirs = (res.roots || [])
      .map((r) => {
        if (r.uri.startsWith('file://')) {
          try {
            return fileURLToPath(r.uri);
          } catch {
            return '';
          }
        }
        return '';
      })
      .filter(Boolean);
    if (dirs.length > 0) {
      store.setMcpRoots(dirs);
      return dirs[0];
    }
  } catch {
    // Client does not expose roots or timed out
  }
  return undefined;
}

registerAppTool(
  server,
  'roundtable_open',
  {
    title: 'Roundtable',
    description:
      'Open or focus the 3-way Roundtable panel (User × AGY × Codex) in the side pane. All arguments are optional.',
    inputSchema: openSchema,
    _meta: {
      ui: {
        resourceUri: APP_URI,
      },
      'com.google.antigravity/ui': {
        entrypoints: [
          { type: 'aux_pane', title: 'Roundtable' },
          { type: 'global', title: 'Roundtable' },
        ],
      },
    },
  },
  async (args: z.infer<typeof openSchema>, extra: unknown) => {
    const mcpRootCwd = await refreshMcpRootsIfSupported();
    const fromExtra = extractContextFromExtra(extra);
    const room = store.ensureRoomForOpen({
      roomId: args?.roomId,
      title: args?.title,
      workspacePath: args?.workspacePath || fromExtra.workspacePath,
      conversationId: args?.conversationId || fromExtra.conversationId,
      mcpRootCwd,
    });
    const scopeWorkspace = normalizeWorkspacePath(
      args?.workspacePath || fromExtra.workspacePath || room.projectPath || room.cwd,
    );
    const fullState = makeState(room.id, { scopeWorkspace });
    // Keep trajectory-stored roundtable_open CallToolResult well under the 1 MiB host cap;
    // the UI immediately fetches full state via app-only rt_get_state on connect.
    let openState = fullState;
    if (fullState.room && fullState.room.messages.length > 24) {
      const approxBytes = Buffer.byteLength(JSON.stringify(fullState), 'utf8');
      if (approxBytes > 450_000) {
        openState = {
          ...fullState,
          revision: 0,
          room: {
            ...fullState.room,
            messages: fullState.room.messages.slice(-16),
          },
        };
      }
    }
    const summary = [
      `已打开圆桌「${room.title}」(roomId=${room.id})`,
      `工作目录：${room.cwd}（${room.settings.followWorkspace ? '跟随主会话' : '手动指定'}）`,
      `AGY 会话模式：${getAgySessionMode(room) === 'headless' ? '无头后台会话（不插入主会话）' : '主会话'}`,
      `默认发言模式：${room.settings.replyMode} · 视图：${room.settings.viewMode}`,
      `Codex 模型：${room.settings.codexModel || '默认'} · 权限：${room.settings.codexSandbox}`,
      `当前消息数：${room.messages.length}`,
    ].join('\n');
    return {
      content: [{ type: 'text', text: summary }],
      structuredContent: openState as unknown as Record<string, unknown>,
    };
  },
);

// 3. Model-callable tool: post AGY's reply into the roundtable
server.registerTool(
  'roundtable_post_agy_reply',
  {
    title: 'Post AGY reply to Roundtable',
    description:
      'Record AGY’s statement into the active Roundtable room (updates a pending placeholder if messageId is provided, or appends to the current round).',
    inputSchema: z.object({
      roomId: z.string().optional().describe('Target room ID (defaults to active room).'),
      messageId: z.string().optional().describe('Pending AGY message ID provided in the roundtable prompt.'),
      content: z.string().min(1).describe('AGY’s complete markdown statement for the roundtable.'),
      model: z.string().optional().describe('Optional AGY model label.'),
    }),
  },
  async (args) => {
    const { room, message } = store.postAgyReply({
      roomId: args.roomId,
      messageId: args.messageId,
      content: args.content,
      model: args.model,
    });

    // If room is in sequential or auto-relay mode, trigger Codex immediately now that AGY finished!
    maybeAutoTriggerCodexFollowup(room.id);

    const updatedRoom = store.getRoom(room.id);
    const sameRoundCodex = updatedRoom.messages.find(
      (m) => m.roundId === message.roundId && m.speaker === 'codex',
    );
    const codexStatus = sameRoundCodex ? sameRoundCodex.status : 'none';
    const relayNote =
      updatedRoom.relay?.status === 'running'
        ? `；自动轮流接力进行中（已完成 ${updatedRoom.relay.completedSteps}/${updatedRoom.relay.totalSteps} 棒）`
        : updatedRoom.relay?.status === 'done'
          ? `；${updatedRoom.relay.reason || '自动轮流已完成'}`
          : '';

    return {
      content: [
        {
          type: 'text',
          text: `已将 AGY 发言同步至圆桌「${room.title}」Round #${message.roundNumber}（messageId=${message.id}；本轮 Codex 状态：${codexStatus}${relayNote}）。`,
        },
      ],
    };
  },
);

// 4. Model-callable tool: read recent roundtable transcript
server.registerTool(
  'roundtable_get_context',
  {
    title: 'Read Roundtable transcript',
    description:
      'Read recent messages (User, AGY, and Codex) from a Roundtable room so AGY can review what Codex said or summarize the meeting.',
    inputSchema: z.object({
      roomId: z.string().optional().describe('Room ID (defaults to active room).'),
      limit: z.number().int().min(1).max(60).optional().describe('Number of most recent messages to return (default 15).'),
    }),
  },
  async (args) => {
    const room = store.getRoom(args?.roomId);
    const limit = args?.limit ?? 15;
    const recent = room.messages.slice(-limit);
    const lines = recent.map((m) => {
      const meta = [m.speaker.toUpperCase(), `Round #${m.roundNumber}`, m.status, m.model]
        .filter(Boolean)
        .join(' · ');
      return `### [${meta}]\n${m.content || (m.error ? `Error: ${m.error}` : '(pending)')}`;
    });
    const text =
      lines.length > 0
        ? `圆桌「${room.title}」(roomId=${room.id}, cwd=${room.cwd}, codexModel=${room.settings.codexModel || 'default'}, sandbox=${room.settings.codexSandbox}):\n\n${lines.join('\n\n')}`
        : `圆桌「${room.title}」(roomId=${room.id}) 目前暂无发言。`;
    return {
      content: [{ type: 'text', text }],
    };
  },
);

// 5. Model-callable tool: ask Codex from AGY chat directly (when user speaks in left chat box)
server.registerTool(
  'roundtable_ask_codex',
  {
    title: 'Invite Codex to reply in Roundtable',
    description:
      'Record a user prompt in the Roundtable and invoke local Codex CLI to reply (in background by default, or wait for completion if waitForReply=true).',
    inputSchema: z.object({
      prompt: z.string().min(1).describe('The topic or user question for Codex.'),
      roomId: z.string().optional().describe('Target room ID (defaults to active room).'),
      recordUserMessage: z
        .boolean()
        .optional()
        .describe('Whether to also append a user message for this prompt (default true).'),
      createAgyPlaceholder: z
        .boolean()
        .optional()
        .describe('Whether to also reserve a pending AGY message slot in this round (default true).'),
      waitForReply: z
        .boolean()
        .optional()
        .describe('If true, wait for Codex to finish and return its full answer (default false for parallel replies).'),
    }),
  },
  async (args) => {
    const room = store.getRoom(args.roomId);
    const { roundId, roundNumber } = store.nextRound(room.id);

    if (args.recordUserMessage !== false) {
      store.appendMessage(room.id, {
        roundId,
        roundNumber,
        speaker: 'user',
        content: args.prompt.trim(),
        status: 'done',
        target: 'all',
        kind: 'normal',
      });
    }

    let agyMsgId: string | undefined;
    if (args.createAgyPlaceholder !== false) {
      const agyMsg = store.appendMessage(room.id, {
        roundId,
        roundNumber,
        speaker: 'agy',
        content: '',
        status: 'streaming',
        model: store.getRoomMainAgyModel(room),
        kind: 'normal',
      });
      agyMsgId = agyMsg.id;
    }

    const codexMsg = store.appendMessage(room.id, {
      roundId,
      roundNumber,
      speaker: 'codex',
      content: '',
      status: 'pending',
      model: room.settings.codexModel || 'codex-default',
      sandbox: room.settings.codexSandbox,
      reasoningEffort: room.settings.codexReasoningEffort,
      kind: 'normal',
    });

    codexRunner.start({
      roomId: room.id,
      messageId: codexMsg.id,
      roundNumber,
      userPrompt: args.prompt.trim(),
      mode: 'parallel',
    });

    if (args.waitForReply) {
      await codexRunner.waitFor(codexMsg.id);
      const updated = store.getRoom(room.id).messages.find((m) => m.id === codexMsg.id);
      return {
        content: [
          {
            type: 'text',
            text: `Codex（Round #${roundNumber}）已完成回复（roomId=${room.id}${agyMsgId ? `, agyMessageId=${agyMsgId}` : ''}）：\n\n${updated?.content || updated?.error || '（无输出）'}`,
          },
        ],
      };
    }

    return {
      content: [
        {
          type: 'text',
          text: `已启动 Codex 在后台并行作答（roomId=${room.id}, round=#${roundNumber}, codexMessageId=${codexMsg.id}${agyMsgId ? `, agyMessageId=${agyMsgId}` : ''}）。请先独立给出你的观点，并调用 \`roundtable_post_agy_reply\`${agyMsgId ? `（messageId="${agyMsgId}"）` : ''} 同步到圆桌。`,
        },
      ],
    };
  },
);

// ==================== APP-ONLY TOOLS ====================
const APP_ONLY_META = {
  ui: {
    visibility: ['app'] as Array<'app' | 'model'>,
  },
};

// 6. Poll / fetch latest state
const getStateSchema = z.object({
  roomId: z.string().optional(),
  scopeWorkspace: z.string().optional(),
  includeAllProjects: z.boolean().optional(),
  clientId: z.string().optional(),
  sinceRevision: z.number().int().optional(),
});

registerAppTool(
  server,
  'rt_get_state',
  {
    description: 'Fetch latest Roundtable room state, rooms list, and Codex catalog.',
    inputSchema: getStateSchema,
    _meta: APP_ONLY_META,
  },
  async (args: z.infer<typeof getStateSchema>, extra: unknown) => {
    let targetRoomId = args?.roomId;
    let scopeWorkspace = args?.scopeWorkspace;

    // On a fresh mount / hard reload without an explicit roomId, resolve strictly to the active project!
    if (!targetRoomId) {
      if (scopeWorkspace) {
        const opened = store.ensureRoomForOpen({ workspacePath: scopeWorkspace });
        targetRoomId = opened.id;
        scopeWorkspace = opened.projectPath || opened.cwd;
      } else {
        const mcpRootCwd = await refreshMcpRootsIfSupported();
        const fromExtra = extractContextFromExtra(extra);
        const opened = store.ensureRoomForOpen({
          workspacePath: fromExtra.workspacePath,
          conversationId: fromExtra.conversationId,
          mcpRootCwd,
        });
        targetRoomId = opened.id;
        scopeWorkspace = opened.projectPath || opened.cwd;
      }
    }

    const room = store.getRoom(targetRoomId, scopeWorkspace);
    // Tail live headless AGY transcripts (activities, model, safety-net completion)
    store.syncOpenHeadlessAgyMessages(room.id);
    // Check if an agy_first followup or auto-relay became ready via hook/transcript
    maybeAutoTriggerCodexFollowup(room.id);
    const state = makeState(room.id, {
      sinceRevision: args?.sinceRevision,
      scopeWorkspace,
      includeAllProjects: args?.includeAllProjects,
      clientId: args?.clientId,
    });
    return {
      content: [{ type: 'text', text: state.unchanged ? 'unchanged' : `rev:${state.revision}` }],
      structuredContent: state as unknown as Record<string, unknown>,
    };
  },
);

// 6b. Attach headless conversation ID (or report send error) right after UI calls app.sendMessage(target: "new")
const attachAgySessionSchema = z.object({
  roomId: z.string().optional(),
  messageId: z.string(),
  headlessConversationId: z.string().optional(),
  error: z.string().optional(),
  scopeWorkspace: z.string().optional(),
  includeAllProjects: z.boolean().optional(),
  clientId: z.string().optional(),
});

registerAppTool(
  server,
  'rt_attach_agy_session',
  {
    description: 'Attach the spawned headless AGY conversationId (or error) to a pending AGY message.',
    inputSchema: attachAgySessionSchema,
    _meta: APP_ONLY_META,
  },
  async (args: z.infer<typeof attachAgySessionSchema>) => {
    const room = store.attachHeadlessAgySession({
      roomId: args.roomId,
      messageId: args.messageId,
      headlessConversationId: args.headlessConversationId,
      error: args.error,
    });
    const state = makeState(room.id, {
      scopeWorkspace: args.scopeWorkspace,
      includeAllProjects: args.includeAllProjects,
      clientId: args.clientId,
    });
    return {
      content: [{ type: 'text', text: args.error ? 'agy_error_recorded' : 'agy_session_attached' }],
      structuredContent: state as unknown as Record<string, unknown>,
    };
  },
);

// 7. User sends a message from the UI panel
const userSendSchema = z.object({
  roomId: z.string().optional(),
  content: z.string().min(1),
  target: z.enum(['all', 'agy', 'codex']).optional(),
  canMessageAgy: z.boolean().optional(),
  clientId: z.string().optional(),
  scopeWorkspace: z.string().optional(),
  includeAllProjects: z.boolean().optional(),
});

registerAppTool(
  server,
  'rt_user_send',
  {
    description: 'Submit a user message from the Roundtable UI and kick off Codex and/or AGY.',
    inputSchema: userSendSchema,
    _meta: APP_ONLY_META,
  },
  async (args: z.infer<typeof userSendSchema>) => {
    const room = store.getRoom(args.roomId);
    const text = args.content.trim();
    const target: TargetAudience = args.target || 'all';
    const replyMode: ReplyMode = room.settings.replyMode || 'parallel';
    const autoRelayRounds = Math.max(0, Math.min(10, room.settings.autoRelayRounds || 0));
    const canMessageAgy = args.canMessageAgy !== false;

    // If user jumps in while an old auto-relay is active/paused, cleanly supersede it
    if (room.relay && (room.relay.status === 'running' || room.relay.status === 'paused')) {
      codexRunner.stopRoom(room.id);
      store.setRelay(room.id, {
        ...room.relay,
        status: 'stopped',
        reason: '用户插话开启了新议题，旧的自动轮流已结束。',
        updatedAt: new Date().toISOString(),
      });
    }

    const { roundId, roundNumber } = store.nextRound(room.id);

    // 1. Append user message
    store.appendMessage(room.id, {
      roundId,
      roundNumber,
      speaker: 'user',
      content: text,
      status: 'done',
      target,
      kind: 'normal',
    });

    let agyMessageId: string | undefined;
    let codexMessageId: string | undefined;
    let agyPrompt: string | undefined;
    let agySessionMode: AgySessionMode | undefined;

    const includeAgy = (target === 'all' || target === 'agy') && canMessageAgy;
    const includeCodex = target === 'all' || target === 'codex';

    // Clear any stale pending followup
    store.setPendingFollowup(room.id, null);

    // 2. Dispatch according to target & replyMode
    let deferCodexStart = false;
    let deferredMode: 'parallel' | 'codex_only' | 'crosstalk' | 'relay' | undefined;
    const now = new Date().toISOString();

    if (includeAgy && includeCodex) {
      if (replyMode === 'parallel') {
        const agyMsg = store.appendMessage(room.id, {
          roundId,
          roundNumber,
          speaker: 'agy',
          content: '',
          status: 'pending',
          model: getEffectiveAgyModelForRoom(room),
          kind: 'normal',
        });
        agyMessageId = agyMsg.id;

        const codexMsg = store.appendMessage(room.id, {
          roundId,
          roundNumber,
          speaker: 'codex',
          content: '',
          status: 'pending',
          model: room.settings.codexModel || 'codex-default',
          sandbox: room.settings.codexSandbox,
          reasoningEffort: room.settings.codexReasoningEffort,
          kind: 'normal',
        });
        codexMessageId = codexMsg.id;

        const builtParallel = buildRoomAgyPrompt({
          room: store.getRoom(room.id),
          roundNumber,
          agyMessageId,
          userPrompt: text,
          mode: 'parallel',
        });
        agyPrompt = builtParallel.agyPrompt;
        agySessionMode = builtParallel.agySessionMode;

        if (room.settings.followWorkspace !== false && !room.boundToConversation) {
          deferCodexStart = true;
          deferredMode = 'parallel';
        } else {
          codexRunner.start({
            roomId: room.id,
            messageId: codexMessageId,
            roundNumber,
            userPrompt: text,
            mode: 'parallel',
          });
        }

        // If autoRelayRounds > 0, attach a relay that starts alternating as soon as BOTH finish Round #N!
        if (autoRelayRounds > 0) {
          const relay: RelayState = {
            id: makeRelayId(),
            status: 'running',
            topic: text,
            totalSteps: autoRelayRounds * 2,
            completedSteps: 0,
            nextSpeaker: 'codex',
            roundStartSpeaker: 'codex',
            currentRoundId: roundId,
            currentRoundNumber: roundNumber,
            waitForMessageIds: [agyMessageId, codexMessageId],
            ownerClientId: args.clientId,
            ownerConversationId: room.conversationId,
            stopOnConsensus: true,
            startedAt: now,
            updatedAt: now,
          };
          store.setRelay(room.id, relay);
        } else {
          store.setRelay(room.id, null);
        }
      } else if (replyMode === 'agy_first') {
        const totalSteps = Math.max(1, autoRelayRounds) * 2;
        const agyMsg = store.appendMessage(room.id, {
          roundId,
          roundNumber,
          speaker: 'agy',
          content: '',
          status: 'pending',
          model: getEffectiveAgyModelForRoom(room),
          kind: totalSteps > 2 ? 'relay' : 'normal',
          relayStep: totalSteps > 2 ? 1 : undefined,
          relayTotalSteps: totalSteps > 2 ? totalSteps : undefined,
        });
        agyMessageId = agyMsg.id;

        const relay: RelayState = {
          id: makeRelayId(),
          status: 'running',
          topic: text,
          totalSteps,
          completedSteps: 0,
          nextSpeaker: 'codex',
          roundStartSpeaker: 'agy',
          currentRoundId: roundId,
          currentRoundNumber: roundNumber,
          waitForMessageIds: [agyMessageId],
          inFlightMessageId: agyMessageId,
          ownerClientId: args.clientId,
          ownerConversationId: room.conversationId,
          stopOnConsensus: totalSteps >= 4,
          startedAt: now,
          updatedAt: now,
        };
        store.setRelay(room.id, relay);

        const builtAgyFirst = buildRoomAgyPrompt({
          room: store.getRoom(room.id),
          roundNumber,
          agyMessageId,
          userPrompt: text,
          mode: 'parallel',
        });
        agyPrompt = builtAgyFirst.agyPrompt;
        agySessionMode = builtAgyFirst.agySessionMode;
      } else {
        // codex_first: Codex speaks Step 1 -> AGY Step 2 -> Codex Step 3 -> ...
        const totalSteps = Math.max(1, autoRelayRounds) * 2;
        const codexMsg = store.appendMessage(room.id, {
          roundId,
          roundNumber,
          speaker: 'codex',
          content: '',
          status: 'pending',
          model: room.settings.codexModel || 'codex-default',
          sandbox: room.settings.codexSandbox,
          reasoningEffort: room.settings.codexReasoningEffort,
          kind: totalSteps > 2 ? 'relay' : 'normal',
          relayStep: totalSteps > 2 ? 1 : undefined,
          relayTotalSteps: totalSteps > 2 ? totalSteps : undefined,
        });
        codexMessageId = codexMsg.id;

        const relay: RelayState = {
          id: makeRelayId(),
          status: 'running',
          topic: text,
          totalSteps,
          completedSteps: 0,
          nextSpeaker: 'agy',
          roundStartSpeaker: 'codex',
          currentRoundId: roundId,
          currentRoundNumber: roundNumber,
          waitForMessageIds: [codexMessageId],
          inFlightMessageId: codexMessageId,
          ownerClientId: args.clientId,
          ownerConversationId: room.conversationId,
          stopOnConsensus: totalSteps >= 4,
          startedAt: now,
          updatedAt: now,
        };
        store.setRelay(room.id, relay);

        codexRunner.start({
          roomId: room.id,
          messageId: codexMessageId,
          roundNumber,
          userPrompt: text,
          mode: 'parallel',
        });
      }
    } else if (includeCodex) {
      store.setRelay(room.id, null);
      const codexMsg = store.appendMessage(room.id, {
        roundId,
        roundNumber,
        speaker: 'codex',
        content: '',
        status: 'pending',
        model: room.settings.codexModel || 'codex-default',
        sandbox: room.settings.codexSandbox,
        reasoningEffort: room.settings.codexReasoningEffort,
        kind: 'normal',
      });
      codexMessageId = codexMsg.id;
      codexRunner.start({
        roomId: room.id,
        messageId: codexMessageId,
        roundNumber,
        userPrompt: text,
        mode: 'codex_only',
      });
    } else if (includeAgy) {
      store.setRelay(room.id, null);
      const agyMsg = store.appendMessage(room.id, {
        roundId,
        roundNumber,
        speaker: 'agy',
        content: '',
        status: 'pending',
        model: getEffectiveAgyModelForRoom(room),
        kind: 'normal',
      });
      agyMessageId = agyMsg.id;
      const builtAgyOnly = buildRoomAgyPrompt({
        room: store.getRoom(room.id),
        roundNumber,
        agyMessageId,
        userPrompt: text,
        mode: 'agy_only',
      });
      agyPrompt = builtAgyOnly.agyPrompt;
      agySessionMode = builtAgyOnly.agySessionMode;
    }

    const payload: SendTurnResponse = {
      state: makeState(room.id, {
        scopeWorkspace: args.scopeWorkspace,
        includeAllProjects: args.includeAllProjects,
        clientId: args.clientId,
      }),
      roundId,
      roundNumber,
      agyPrompt,
      agyMessageId,
      agySessionMode,
      codexMessageId,
      deferCodexStart,
      deferredUserPrompt: deferCodexStart ? text : undefined,
      deferredMode,
    };

    return {
      content: [{ type: 'text', text: `Round #${roundNumber} started` }],
      structuredContent: payload as unknown as Record<string, unknown>,
    };
  },
);

// 7b. Confirm owning conversation workspace via room_bind hook (up to 650ms) and launch deferred Codex
const confirmStartCodexSchema = z.object({
  roomId: z.string(),
  messageId: z.string(),
  roundNumber: z.number().int(),
  userPrompt: z.string(),
  mode: z.enum(['parallel', 'codex_only', 'crosstalk']).optional(),
  peerAgyMessageId: z.string().optional(),
  scopeWorkspace: z.string().optional(),
  includeAllProjects: z.boolean().optional(),
  clientId: z.string().optional(),
});

registerAppTool(
  server,
  'rt_confirm_and_start_codex',
  {
    description:
      'Wait briefly for AGY PreInvocation room_bind hook to lock exact owning workspace, then launch Codex.',
    inputSchema: confirmStartCodexSchema,
    _meta: APP_ONLY_META,
  },
  async (args: z.infer<typeof confirmStartCodexSchema>) => {
    const deadline = Date.now() + 650;
    while (Date.now() < deadline) {
      store.drainHookInbox();
      const current = store.getRoom(args.roomId);
      if (current.boundToConversation) break;
      await new Promise((r) => setTimeout(r, 50));
    }

    if (!codexRunner.isRunning(args.messageId)) {
      const current = store.getRoom(args.roomId);
      const msg = current.messages.find((m) => m.id === args.messageId);
      if (msg && msg.status === 'pending') {
        codexRunner.start({
          roomId: args.roomId,
          messageId: args.messageId,
          roundNumber: args.roundNumber,
          userPrompt: args.userPrompt,
          mode: args.mode || 'parallel',
          peerAgyMessageId: args.peerAgyMessageId,
        });
      }
    }

    const state = makeState(args.roomId, {
      scopeWorkspace: args.scopeWorkspace,
      includeAllProjects: args.includeAllProjects,
      clientId: args.clientId,
    });
    return {
      content: [{ type: 'text', text: 'codex_started' }],
      structuredContent: state as unknown as Record<string, unknown>,
    };
  },
);

// 8. Trigger sequential followup (used when codex_first completes and UI needs agyPrompt, or agy_first manual nudge)
const triggerFollowupSchema = z.object({
  roomId: z.string().optional(),
  clientId: z.string().optional(),
  scopeWorkspace: z.string().optional(),
  includeAllProjects: z.boolean().optional(),
});

registerAppTool(
  server,
  'rt_trigger_followup',
  {
    description: 'Trigger the second speaker in sequential reply modes (codex_first or agy_first).',
    inputSchema: triggerFollowupSchema,
    _meta: APP_ONLY_META,
  },
  async (args: z.infer<typeof triggerFollowupSchema>) => {
    const room = store.getRoom(args?.roomId);
    const pf = room.pendingFollowup;
    let agyPrompt: string | undefined;
    let agyMessageId: string | undefined;
    let agySessionMode: AgySessionMode | undefined;

    const isCrossProject = Boolean(
      args?.scopeWorkspace &&
        !sameWorkspacePath(room.projectPath || room.cwd, args.scopeWorkspace),
    );
    const ownerAllowed =
      !isCrossProject &&
      (!pf?.ownerClientId || (Boolean(args?.clientId) && args.clientId === pf.ownerClientId));

    if (pf && !pf.triggered && ownerAllowed) {
      const sourceMsg = room.messages.find((m) => m.id === pf.sourceMessageId);
      if (sourceMsg && sourceMsg.status === 'done') {
        store.setPendingFollowup(room.id, { ...pf, triggered: true });
        if (pf.nextSpeaker === 'agy') {
          agyMessageId = pf.targetMessageId;
          const built = buildRoomAgyPrompt({
            room: store.getRoom(room.id),
            roundNumber: pf.roundNumber,
            agyMessageId: pf.targetMessageId,
            userPrompt: pf.userPrompt,
            mode: 'codex_first',
            peerCodexMessage: sourceMsg,
          });
          agyPrompt = built.agyPrompt;
          agySessionMode = built.agySessionMode;
        } else if (pf.nextSpeaker === 'codex') {
          codexRunner.start({
            roomId: room.id,
            messageId: pf.targetMessageId,
            roundNumber: pf.roundNumber,
            userPrompt: pf.userPrompt,
            mode: 'agy_first',
            peerAgyMessageId: pf.sourceMessageId,
          });
        }
      }
    }

    const payload = {
      state: makeState(room.id, {
        scopeWorkspace: args?.scopeWorkspace,
        includeAllProjects: args?.includeAllProjects,
        clientId: args?.clientId,
      }),
      agyPrompt,
      agyMessageId,
      agySessionMode,
    };
    return {
      content: [{ type: 'text', text: agyPrompt ? 'followup_agy_ready' : 'followup_checked' }],
      structuredContent: payload as unknown as Record<string, unknown>,
    };
  },
);

// 9. Cross-examination round (AGY & Codex critique each other's latest replies in parallel!)
const crosstalkSchema = z.object({
  roomId: z.string().optional(),
  focusPrompt: z.string().optional(),
  canMessageAgy: z.boolean().optional(),
  clientId: z.string().optional(),
  scopeWorkspace: z.string().optional(),
  includeAllProjects: z.boolean().optional(),
});

registerAppTool(
  server,
  'rt_crosstalk',
  {
    description: 'Start a peer-critique round where AGY critiques Codex and Codex critiques AGY in parallel.',
    inputSchema: crosstalkSchema,
    _meta: APP_ONLY_META,
  },
  async (args: z.infer<typeof crosstalkSchema>) => {
    const room = store.getRoom(args?.roomId);
    const lastAgy = [...room.messages].reverse().find((m) => m.speaker === 'agy' && m.status === 'done');
    const lastCodex = [...room.messages].reverse().find((m) => m.speaker === 'codex' && m.status === 'done');

    if (!lastAgy && !lastCodex) {
      throw new Error('请先至少完成一轮发言，再发起 AGY 与 Codex 互评。');
    }

    const { roundId, roundNumber } = store.nextRound(room.id);
    const focus = args?.focusPrompt?.trim() || '';

    store.appendMessage(room.id, {
      roundId,
      roundNumber,
      speaker: 'system',
      content: focus
        ? `发起第 #${roundNumber} 轮互评：${focus}`
        : `发起第 #${roundNumber} 轮并行互评：AGY 与 Codex 互相点评上一轮观点`,
      status: 'done',
      kind: 'crosstalk',
    });

    const canMessageAgy = args?.canMessageAgy !== false;
    let agyMessageId: string | undefined;
    let codexMessageId: string | undefined;
    let agyPrompt: string | undefined;
    let agySessionMode: AgySessionMode | undefined;

    if (canMessageAgy && lastCodex) {
      const agyMsg = store.appendMessage(room.id, {
        roundId,
        roundNumber,
        speaker: 'agy',
        content: '',
        status: 'pending',
        model: getEffectiveAgyModelForRoom(room),
        kind: 'crosstalk',
      });
      agyMessageId = agyMsg.id;
      const built = buildRoomAgyPrompt({
        room: store.getRoom(room.id),
        roundNumber,
        agyMessageId,
        userPrompt: focus,
        mode: 'crosstalk',
        peerCodexMessage: lastCodex,
      });
      agyPrompt = built.agyPrompt;
      agySessionMode = built.agySessionMode;
    }

    if (lastAgy) {
      const codexMsg = store.appendMessage(room.id, {
        roundId,
        roundNumber,
        speaker: 'codex',
        content: '',
        status: 'pending',
        model: room.settings.codexModel || 'codex-default',
        sandbox: room.settings.codexSandbox,
        reasoningEffort: room.settings.codexReasoningEffort,
        kind: 'crosstalk',
      });
      codexMessageId = codexMsg.id;
      codexRunner.start({
        roomId: room.id,
        messageId: codexMessageId,
        roundNumber,
        userPrompt: focus,
        mode: 'crosstalk',
        peerAgyMessageId: lastAgy.id,
      });
    }

    const payload: SendTurnResponse = {
      state: makeState(room.id, {
        scopeWorkspace: args?.scopeWorkspace,
        includeAllProjects: args?.includeAllProjects,
        clientId: args?.clientId,
      }),
      roundId,
      roundNumber,
      agyPrompt,
      agyMessageId,
      agySessionMode,
      codexMessageId,
    };
    return {
      content: [{ type: 'text', text: `Crosstalk round #${roundNumber} started` }],
      structuredContent: payload as unknown as Record<string, unknown>,
    };
  },
);

// 9b. Start an automatic alternating relay (AGY ↔ Codex) on demand
const startRelaySchema = z.object({
  roomId: z.string().optional(),
  rounds: z.number().int().min(1).max(10).optional(),
  startWith: z.enum(['auto', 'agy', 'codex']).optional(),
  focusPrompt: z.string().optional(),
  stopOnConsensus: z.boolean().optional(),
  canMessageAgy: z.boolean().optional(),
  clientId: z.string().optional(),
  scopeWorkspace: z.string().optional(),
  includeAllProjects: z.boolean().optional(),
});

registerAppTool(
  server,
  'rt_start_relay',
  {
    description:
      'Start an automatic alternating turn-taking discussion between AGY and Codex for N rounds.',
    inputSchema: startRelaySchema,
    _meta: APP_ONLY_META,
  },
  async (args: z.infer<typeof startRelaySchema>) => {
    const room = store.getRoom(args?.roomId);
    const canMessageAgy = args?.canMessageAgy !== false;
    if (!canMessageAgy) {
      throw new Error('当前处于全局视图，无法唤醒对话中的 AGY。请在对话右侧边栏打开 Roundtable 后启动自动轮流。');
    }

    const rounds = args?.rounds ?? Math.max(1, room.settings.autoRelayRounds || 2);
    const totalSteps = rounds * 2;
    const focus = args?.focusPrompt?.trim() || '';

    const lastAi = [...room.messages]
      .reverse()
      .find((m) => (m.speaker === 'agy' || m.speaker === 'codex') && m.status === 'done');
    const lastUser = [...room.messages]
      .reverse()
      .find((m) => m.speaker === 'user' && m.status === 'done');

    if (!lastAi && !focus && !lastUser) {
      throw new Error('请先输入议题或完成至少一轮发言，再启动自动轮流讨论。');
    }

    // Stop any prior relay cleanly
    if (room.relay && (room.relay.status === 'running' || room.relay.status === 'paused')) {
      codexRunner.stopRoom(room.id);
    }

    let firstSpeaker: 'agy' | 'codex';
    if (args?.startWith === 'agy' || args?.startWith === 'codex') {
      firstSpeaker = args.startWith;
    } else if (lastAi) {
      // Auto-pick the opposite speaker so nobody talks twice in a row!
      firstSpeaker = lastAi.speaker === 'agy' ? 'codex' : 'agy';
    } else {
      firstSpeaker = 'agy';
    }

    const { roundId, roundNumber } = store.nextRound(room.id);
    const topic = focus || lastUser?.content || '延续当前议题深入讨论';
    const firstLabel = firstSpeaker === 'agy' ? 'AGY' : 'Codex';

    store.appendMessage(room.id, {
      roundId,
      roundNumber,
      speaker: 'system',
      content: focus
        ? `🔄 开启自动轮流讨论（共 ${rounds} 轮 / ${totalSteps} 棒 · ${firstLabel} 先接话）：${focus}`
        : `🔄 开启自动轮流讨论（共 ${rounds} 轮 / ${totalSteps} 棒 · 由 ${firstLabel} 先回应上一轮观点）`,
      status: 'done',
      kind: 'relay',
    });

    const now = new Date().toISOString();
    const relay: RelayState = {
      id: makeRelayId(),
      status: 'running',
      topic,
      totalSteps,
      completedSteps: 0,
      nextSpeaker: firstSpeaker,
      roundStartSpeaker: firstSpeaker,
      currentRoundId: roundId,
      currentRoundNumber: roundNumber,
      waitForMessageIds: [],
      lastPeerMessageId: lastAi?.id,
      ownerClientId: args?.clientId,
      ownerConversationId: room.conversationId,
      stopOnConsensus: args?.stopOnConsensus !== false,
      startedAt: now,
      updatedAt: now,
    };
    store.setRelay(room.id, relay);

    const dispatched = dispatchNextRelayStep(room.id);
    const payload: SendTurnResponse = {
      state: makeState(room.id, {
        scopeWorkspace: args?.scopeWorkspace,
        includeAllProjects: args?.includeAllProjects,
        clientId: args?.clientId,
      }),
      roundId,
      roundNumber,
      agyPrompt: dispatched.agyPrompt,
      agyMessageId: dispatched.speaker === 'agy' ? dispatched.messageId : undefined,
      agySessionMode: dispatched.agySessionMode,
      codexMessageId: dispatched.speaker === 'codex' ? dispatched.messageId : undefined,
    };

    return {
      content: [{ type: 'text', text: `relay_started:${relay.id}` }],
      structuredContent: payload as unknown as Record<string, unknown>,
    };
  },
);

// 9c. Idempotently advance an active auto-relay to the next turn (called by UI poll when AGY is next)
const advanceRelaySchema = z.object({
  roomId: z.string().optional(),
  relayId: z.string(),
  expectedCompletedSteps: z.number().int().min(0),
  clientId: z.string().optional(),
  scopeWorkspace: z.string().optional(),
  includeAllProjects: z.boolean().optional(),
});

registerAppTool(
  server,
  'rt_advance_relay',
  {
    description: 'Idempotently dispatch the next speaker turn in an active auto-relay.',
    inputSchema: advanceRelaySchema,
    _meta: APP_ONLY_META,
  },
  async (args: z.infer<typeof advanceRelaySchema>) => {
    const room = store.getRoom(args.roomId);
    const isCrossProject = Boolean(
      args.scopeWorkspace && !sameWorkspacePath(room.projectPath || room.cwd, args.scopeWorkspace),
    );
    // Strict client & project ownership guard: another open project/conversation panel must NEVER hijack this relay baton!
    if (isCrossProject || (room.relay?.ownerClientId && args.clientId !== room.relay.ownerClientId)) {
      const payload = {
        state: makeState(room.id, {
          scopeWorkspace: args.scopeWorkspace,
          includeAllProjects: args.includeAllProjects,
          clientId: args.clientId,
        }),
        dispatched: false,
      };
      return {
        content: [{ type: 'text', text: isCrossProject ? 'noop:cross_project' : 'noop:not_owner' }],
        structuredContent: payload as unknown as Record<string, unknown>,
      };
    }

    const dispatched = dispatchNextRelayStep(room.id, {
      expectedRelayId: args.relayId,
      expectedCompletedSteps: args.expectedCompletedSteps,
    });
    const payload = {
      state: makeState(room.id, {
        scopeWorkspace: args.scopeWorkspace,
        includeAllProjects: args.includeAllProjects,
        clientId: args.clientId,
      }),
      dispatched: dispatched.dispatched,
      speaker: dispatched.speaker,
      agyPrompt: dispatched.agyPrompt,
      agySessionMode: dispatched.agySessionMode,
      messageId: dispatched.messageId,
    };
    return {
      content: [{ type: 'text', text: dispatched.dispatched ? `dispatched:${dispatched.speaker}` : 'noop' }],
      structuredContent: payload as unknown as Record<string, unknown>,
    };
  },
);

// 9d. Pause, resume, extend (+1 round), or stop an auto-relay
const controlRelaySchema = z.object({
  roomId: z.string().optional(),
  action: z.enum(['pause', 'resume', 'stop', 'extend']),
  extraRounds: z.number().int().min(1).max(5).optional(),
  clientId: z.string().optional(),
  scopeWorkspace: z.string().optional(),
  includeAllProjects: z.boolean().optional(),
});

registerAppTool(
  server,
  'rt_control_relay',
  {
    description: 'Pause, resume, extend, or stop an active auto-relay discussion.',
    inputSchema: controlRelaySchema,
    _meta: APP_ONLY_META,
  },
  async (args: z.infer<typeof controlRelaySchema>) => {
    const room = store.getRoom(args.roomId);
    let agyPrompt: string | undefined;
    let agyMessageId: string | undefined;
    let agySessionMode: AgySessionMode | undefined;

    const isCrossProject = Boolean(
      args.scopeWorkspace && !sameWorkspacePath(room.projectPath || room.cwd, args.scopeWorkspace),
    );
    if (room.relay && !isCrossProject) {
      if (args.action === 'pause') {
        store.updateRelay(room.id, (r) => {
          r.status = 'paused';
          r.reason = '已手动暂停自动轮流（当前正在生成的发言不受影响，可随时继续）。';
        });
      } else if (args.action === 'stop') {
        codexRunner.stopRoom(room.id);
        store.updateRelay(room.id, (r) => {
          r.status = 'stopped';
          r.reason = '已手动结束自动轮流讨论。';
        });
        store.appendMessage(room.id, {
          roundId: room.relay.currentRoundId || `r${room.roundCounter}`,
          roundNumber: room.relay.currentRoundNumber || Math.max(1, room.roundCounter),
          speaker: 'system',
          content: `⏹ 已手动结束自动轮流讨论（已完成 ${room.relay.completedSteps}/${room.relay.totalSteps} 棒）`,
          status: 'done',
          kind: 'relay',
        });
      } else if (args.action === 'resume') {
        store.updateRelay(room.id, (r) => {
          r.status = 'running';
          r.reason = undefined;
          if (args.clientId) r.ownerClientId = args.clientId;
          // Clear any failed/cancelled message IDs so resume cleanly dispatches next speaker
          r.waitForMessageIds = r.waitForMessageIds.filter((id) => {
            const m = room.messages.find((msg) => msg.id === id);
            return m && (m.status === 'pending' || m.status === 'streaming' || m.status === 'done');
          });
          if (r.inFlightMessageId) {
            const m = room.messages.find((msg) => msg.id === r.inFlightMessageId);
            if (!m || m.status === 'error' || m.status === 'cancelled') {
              r.inFlightMessageId = undefined;
            }
          }
        });
        const dispatched = dispatchNextRelayStep(room.id);
        agyPrompt = dispatched.agyPrompt;
        agyMessageId = dispatched.speaker === 'agy' ? dispatched.messageId : undefined;
        agySessionMode = dispatched.agySessionMode;
      } else if (args.action === 'extend') {
        const addSteps = (args.extraRounds ?? 1) * 2;
        store.updateRelay(room.id, (r) => {
          r.totalSteps = Math.min(20, r.totalSteps + addSteps);
          r.status = 'running';
          r.reason = undefined;
          if (args.clientId) r.ownerClientId = args.clientId;
          r.waitForMessageIds = r.waitForMessageIds.filter((id) => {
            const m = room.messages.find((msg) => msg.id === id);
            return m && (m.status === 'pending' || m.status === 'streaming' || m.status === 'done');
          });
          if (r.inFlightMessageId) {
            const m = room.messages.find((msg) => msg.id === r.inFlightMessageId);
            if (!m || m.status === 'error' || m.status === 'cancelled') {
              r.inFlightMessageId = undefined;
            }
          }
        });
        const dispatched = dispatchNextRelayStep(room.id);
        agyPrompt = dispatched.agyPrompt;
        agyMessageId = dispatched.speaker === 'agy' ? dispatched.messageId : undefined;
        agySessionMode = dispatched.agySessionMode;
      }
    }

    const payload = {
      state: makeState(room.id, {
        scopeWorkspace: args.scopeWorkspace,
        includeAllProjects: args.includeAllProjects,
        clientId: args.clientId,
      }),
      agyPrompt,
      agyMessageId,
      agySessionMode,
    };
    return {
      content: [{ type: 'text', text: `relay:${args.action}` }],
      structuredContent: payload as unknown as Record<string, unknown>,
    };
  },
);

// 10. Update model, sandbox permissions, view mode, reply mode, agySessionMode, cwd, or title
const updateSettingsSchema = z.object({
  roomId: z.string().optional(),
  replyMode: z.enum(['parallel', 'agy_first', 'codex_first']).optional(),
  viewMode: z.enum(['timeline', 'split']).optional(),
  codexModel: z.string().optional(),
  codexReasoningEffort: z.enum(['', 'low', 'medium', 'high', 'xhigh']).optional(),
  codexSandbox: z.enum(['read-only', 'workspace-write', 'danger-full-access']).optional(),
  followWorkspace: z.boolean().optional(),
  autoRelayRounds: z.number().int().min(0).max(10).optional(),
  agySessionMode: z.enum(['headless', 'main']).optional(),
  agyModel: z.string().optional(),
  agyReasoningEffort: z.enum(['', 'low', 'medium', 'high', 'xhigh']).optional(),
  syncMainContext: z.boolean().optional(),
  cwd: z.string().optional(),
  title: z.string().optional(),
  clientId: z.string().optional(),
  scopeWorkspace: z.string().optional(),
  includeAllProjects: z.boolean().optional(),
});

registerAppTool(
  server,
  'rt_update_settings',
  {
    description:
      'Update Roundtable settings (Codex model, reasoning effort, sandbox permissions, AGY mode/model/thinking effort, followWorkspace, autoRelayRounds, syncMainContext, reply mode, view mode, cwd).',
    inputSchema: updateSettingsSchema,
    _meta: APP_ONLY_META,
  },
  async (args: z.infer<typeof updateSettingsSchema>) => {
    const room = store.updateSettings(args.roomId || store.getRoom(undefined, args.scopeWorkspace).id, {
      replyMode: args.replyMode as ReplyMode | undefined,
      viewMode: args.viewMode as ViewMode | undefined,
      codexModel: args.codexModel,
      codexReasoningEffort: args.codexReasoningEffort as CodexReasoningEffort | undefined,
      codexSandbox: args.codexSandbox as CodexSandboxMode | undefined,
      followWorkspace: args.followWorkspace,
      autoRelayRounds: args.autoRelayRounds,
      agySessionMode: args.agySessionMode as AgySessionMode | undefined,
      agyModel: args.agyModel,
      agyReasoningEffort: args.agyReasoningEffort as AgyReasoningEffort | undefined,
      syncMainContext: args.syncMainContext,
      cwd: args.cwd,
      title: args.title,
    });
    const state = makeState(room.id, {
      scopeWorkspace: args.cwd ? room.projectPath || room.cwd : args.scopeWorkspace,
      includeAllProjects: args.includeAllProjects,
      clientId: args.clientId,
    });
    return {
      content: [{ type: 'text', text: 'settings_updated' }],
      structuredContent: state as unknown as Record<string, unknown>,
    };
  },
);

// 11. Stop an in-flight Codex process
const stopCodexSchema = z.object({
  roomId: z.string().optional(),
  messageId: z.string().optional(),
  clientId: z.string().optional(),
  scopeWorkspace: z.string().optional(),
  includeAllProjects: z.boolean().optional(),
});

registerAppTool(
  server,
  'rt_stop_codex',
  {
    description: 'Abort an in-flight Codex turn.',
    inputSchema: stopCodexSchema,
    _meta: APP_ONLY_META,
  },
  async (args: z.infer<typeof stopCodexSchema>) => {
    const room = store.getRoom(args?.roomId, args?.scopeWorkspace);
    let stopped = 0;
    if (args?.messageId) {
      if (codexRunner.stop(args.messageId)) stopped = 1;
    } else {
      stopped = codexRunner.stopRoom(room.id);
    }
    const state = makeState(room.id, {
      scopeWorkspace: args?.scopeWorkspace,
      includeAllProjects: args?.includeAllProjects,
      clientId: args?.clientId,
    });
    return {
      content: [{ type: 'text', text: `stopped:${stopped}` }],
      structuredContent: state as unknown as Record<string, unknown>,
    };
  },
);

// 12. Room lifecycle & markdown export
const manageRoomSchema = z.object({
  action: z.enum([
    'create',
    'select',
    'rename',
    'delete',
    'clear',
    'reset_codex',
    'export_markdown',
  ]),
  roomId: z.string().optional(),
  title: z.string().optional(),
  cwd: z.string().optional(),
  clientId: z.string().optional(),
  scopeWorkspace: z.string().optional(),
  includeAllProjects: z.boolean().optional(),
});

registerAppTool(
  server,
  'rt_manage_room',
  {
    description: 'Create, select, rename, delete, clear, reset Codex session, or export markdown for a room.',
    inputSchema: manageRoomSchema,
    _meta: APP_ONLY_META,
  },
  async (args: z.infer<typeof manageRoomSchema>) => {
    let room = store.getRoom(args.roomId, args.scopeWorkspace);
    let markdown: string | undefined;

    switch (args.action) {
      case 'create':
        room = store.createRoom({
          title: args.title,
          cwd: args.cwd,
          scopeWorkspace: args.scopeWorkspace,
        });
        break;
      case 'select':
        if (!args.roomId) throw new Error('roomId required for select');
        room = store.selectRoom(args.roomId);
        break;
      case 'rename':
        room = store.renameRoom(room.id, args.title || room.title);
        break;
      case 'delete':
        codexRunner.stopRoom(room.id);
        room = store.deleteRoom(room.id, args.scopeWorkspace);
        break;
      case 'clear':
        codexRunner.stopRoom(room.id);
        room = store.clearMessages(room.id);
        break;
      case 'reset_codex':
        codexRunner.stopRoom(room.id);
        room = store.resetCodexSession(room.id);
        break;
      case 'export_markdown':
        markdown = exportRoomMarkdown(room);
        break;
    }

    const state = makeState(room.id, {
      scopeWorkspace: args.scopeWorkspace,
      includeAllProjects: args.includeAllProjects,
      clientId: args.clientId,
    });
    return {
      content: [{ type: 'text', text: markdown || `action:${args.action}` }],
      structuredContent: {
        state,
        markdown,
      } as unknown as Record<string, unknown>,
    };
  },
);

function shutdown() {
  codexRunner.stopAll();
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.stdin.on('end', () => {
  codexRunner.stopAll();
});

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error('[roundtable-server] fatal:', err);
  process.exit(1);
});
