import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import type { ActivityItem, CodexReasoningEffort, CodexSandboxMode, TokenUsage } from '../shared/types.js';
import { resolveCodexBinary } from './codexModels.js';
import { buildCodexPrompt, type RelayPromptMeta } from './prompts.js';
import type { RoundtableStore } from './store.js';

interface ActiveRun {
  roomId: string;
  messageId: string;
  child: ChildProcess | null;
  cancelled: boolean;
  promise: Promise<void>;
}

export interface StartCodexRunParams {
  roomId: string;
  messageId: string;
  roundNumber: number;
  userPrompt: string;
  mode: 'parallel' | 'agy_first' | 'codex_only' | 'crosstalk' | 'relay';
  peerAgyMessageId?: string;
  relayMeta?: RelayPromptMeta;
}

function truncateLabel(text: string, max = 96): string {
  const single = text.replace(/\s+/g, ' ').trim();
  if (single.length <= max) return single;
  return `${single.slice(0, max - 1)}…`;
}

function isBenignConfigWarning(msg: string): boolean {
  return (
    /Codex is ignoring \d+ unrecognized configuration setting/i.test(msg) ||
    /failed to refresh available models/i.test(msg)
  );
}

function extractTextFromItem(item: Record<string, unknown>): string {
  if (typeof item.text === 'string') return item.text;
  if (typeof item.message === 'string') return item.message;
  if (Array.isArray(item.content)) {
    return item.content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string') {
          return (part as { text: string }).text;
        }
        return '';
      })
      .filter(Boolean)
      .join('\n');
  }
  if (typeof item.content === 'string') return item.content;
  if (Array.isArray(item.summary)) {
    return item.summary
      .map((s) => (typeof s === 'string' ? s : typeof (s as { text?: unknown })?.text === 'string' ? (s as { text: string }).text : ''))
      .filter(Boolean)
      .join('\n');
  }
  return '';
}

function upsertActivity(list: ActivityItem[], next: ActivityItem): ActivityItem[] {
  const idx = list.findIndex((a) => a.id === next.id);
  if (idx >= 0) {
    const copy = [...list];
    copy[idx] = { ...copy[idx], ...next };
    return copy;
  }
  return [...list, next];
}

export class CodexRunner {
  private readonly store: RoundtableStore;
  private readonly activeRuns = new Map<string, ActiveRun>();

  constructor(store: RoundtableStore) {
    this.store = store;
  }

  getRunningMessageIds(): string[] {
    return Array.from(this.activeRuns.keys());
  }

  isRunning(messageId: string): boolean {
    return this.activeRuns.has(messageId);
  }

  stop(messageId: string): boolean {
    const run = this.activeRuns.get(messageId);
    if (!run) return false;
    run.cancelled = true;
    if (run.child) {
      const proc = run.child;
      try {
        proc.kill('SIGTERM');
        setTimeout(() => {
          if (!proc.killed) {
            try {
              proc.kill('SIGKILL');
            } catch {
              // ignore
            }
          }
        }, 2000).unref();
      } catch {
        // ignore
      }
    }
    this.store.updateMessage(run.roomId, messageId, (msg) => {
      msg.status = 'cancelled';
      if (!msg.content.trim()) {
        msg.content = '（已手动中止 Codex 发言）';
      }
    });
    return true;
  }

  stopRoom(roomId: string): number {
    let count = 0;
    for (const [msgId, run] of this.activeRuns.entries()) {
      if (run.roomId === roomId) {
        if (this.stop(msgId)) count += 1;
      }
    }
    return count;
  }

  stopAll(): void {
    for (const msgId of Array.from(this.activeRuns.keys())) {
      this.stop(msgId);
    }
  }

  async waitFor(messageId: string, timeoutMs = 180_000): Promise<void> {
    const run = this.activeRuns.get(messageId);
    if (!run) return;
    await Promise.race([
      run.promise,
      new Promise<void>((resolve) => setTimeout(resolve, timeoutMs).unref()),
    ]);
  }

  start(params: StartCodexRunParams): void {
    const { roomId, messageId } = params;
    const codexInfo = resolveCodexBinary();
    if (!codexInfo.bin) {
      this.store.updateMessage(roomId, messageId, (msg) => {
        msg.status = 'error';
        msg.error = '未找到本地 `codex` 可执行文件。请确认已安装 Codex CLI 并在 PATH 中可用，或设置 ROUNDTABLE_CODEX_BIN。';
      });
      return;
    }

    const room = this.store.getRoom(roomId);
    const cwd = fs.existsSync(room.cwd) ? room.cwd : os.homedir();
    const model = room.settings.codexModel?.trim() || '';
    const effort: CodexReasoningEffort = room.settings.codexReasoningEffort || '';
    const sandbox: CodexSandboxMode = room.settings.codexSandbox || 'read-only';

    const peerAgyMessage = params.peerAgyMessageId
      ? room.messages.find((m) => m.id === params.peerAgyMessageId) || null
      : null;

    // Record exact model/sandbox metadata onto the Codex message right away
    this.store.updateMessage(roomId, messageId, (msg) => {
      msg.status = 'streaming';
      msg.model = model || 'codex-default';
      msg.sandbox = sandbox;
      if (effort) msg.reasoningEffort = effort;
      msg.activities = [
        {
          id: 'boot',
          kind: 'status',
          label: room.codexSessionId ? '正在续接 Codex 会话…' : '正在启动 Codex…',
          status: 'running',
        },
      ];
    });

    const codexBin = codexInfo.bin;
    const useResume = Boolean(room.codexSessionId);

    const runEntry: ActiveRun = {
      roomId,
      messageId,
      child: null,
      cancelled: false,
      promise: Promise.resolve(),
    };
    this.activeRuns.set(messageId, runEntry);

    const execPromise = this.runSingleAttempt({
      runEntry,
      codexBin,
      cwd,
      roomId,
      messageId,
      roundNumber: params.roundNumber,
      userPrompt: params.userPrompt,
      mode: params.mode,
      peerAgyMessage,
      relayMeta: params.relayMeta,
      sessionId: useResume ? room.codexSessionId : undefined,
      model,
      effort,
      sandbox,
    })
      .then(async (outcome) => {
        // If resuming an old session failed with zero content and wasn't cancelled, retry once with a fresh session!
        if (outcome.shouldRetryFresh && useResume && !runEntry.cancelled) {
          this.store.resetCodexSession(roomId);
          this.store.updateMessage(roomId, messageId, (msg) => {
            msg.status = 'streaming';
            msg.error = undefined;
            msg.activities = [
              {
                id: 'retry_fresh',
                kind: 'status',
                label: '旧会话不可续接，已自动新建 Codex 会话重试…',
                status: 'running',
              },
            ];
          });
          await this.runSingleAttempt({
            runEntry,
            codexBin,
            cwd,
            roomId,
            messageId,
            roundNumber: params.roundNumber,
            userPrompt: params.userPrompt,
            mode: params.mode,
            peerAgyMessage,
            relayMeta: params.relayMeta,
            sessionId: undefined,
            model,
            effort,
            sandbox,
          });
        }
      })
      .finally(() => {
        if (this.activeRuns.get(messageId) === runEntry) {
          this.activeRuns.delete(messageId);
        }
      });

    runEntry.promise = execPromise;
  }

  private runSingleAttempt(opts: {
    runEntry: ActiveRun;
    codexBin: string;
    cwd: string;
    roomId: string;
    messageId: string;
    roundNumber: number;
    userPrompt: string;
    mode: 'parallel' | 'agy_first' | 'codex_only' | 'crosstalk' | 'relay';
    peerAgyMessage: ReturnType<RoundtableStore['getRoom']>['messages'][number] | null;
    relayMeta?: RelayPromptMeta;
    sessionId?: string;
    model: string;
    effort: CodexReasoningEffort;
    sandbox: CodexSandboxMode;
  }): Promise<{ shouldRetryFresh: boolean }> {
    return new Promise((resolve) => {
      const { runEntry } = opts;
      if (runEntry.cancelled) {
        resolve({ shouldRetryFresh: false });
        return;
      }

      const room = this.store.getRoom(opts.roomId);
      const isResume = Boolean(opts.sessionId);

      const prompt = buildCodexPrompt({
        room,
        roundNumber: opts.roundNumber,
        userPrompt: opts.userPrompt,
        isResume,
        mode: opts.mode,
        peerAgyMessage: opts.peerAgyMessage,
        relayMeta: opts.relayMeta,
      });

      const args: string[] = ['exec'];
      if (isResume && opts.sessionId) {
        args.push('resume', opts.sessionId);
      }
      args.push('--json', '--skip-git-repo-check');
      if (!isResume) {
        args.push('-s', opts.sandbox);
      }
      args.push('-c', `sandbox_mode="${opts.sandbox}"`);
      args.push('-c', 'approval_policy="never"');
      if (opts.model) {
        args.push('-m', opts.model);
      }
      if (opts.effort) {
        args.push('-c', `model_reasoning_effort="${opts.effort}"`);
      }
      args.push('-'); // read prompt via stdin

      const child = spawn(opts.codexBin, args, {
        cwd: opts.cwd,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env },
      });
      runEntry.child = child;

      const messageParts = new Map<string, string>();
      const reasoningParts = new Map<string, string>();
      const fatalErrors: string[] = [];
      let stderrTail = '';
      let usage: TokenUsage | undefined;
      let stdoutBuffer = '';
      let lastDiskFlush = 0;

      const rebuildContent = (): string => {
        return Array.from(messageParts.values())
          .map((s) => s.trim())
          .filter(Boolean)
          .join('\n\n');
      };

      const rebuildReasoning = (): string => {
        return Array.from(reasoningParts.values())
          .map((s) => s.trim())
          .filter(Boolean)
          .join('\n\n');
      };

      const flushUpdate = (
        updater: (msg: ReturnType<RoundtableStore['getRoom']>['messages'][number]) => void,
        forcePersist = false,
      ) => {
        const now = Date.now();
        const shouldPersist = forcePersist || now - lastDiskFlush >= 400;
        if (shouldPersist) lastDiskFlush = now;
        this.store.updateMessage(opts.roomId, opts.messageId, updater, shouldPersist);
      };

      const handleJsonEvent = (ev: Record<string, unknown>) => {
        const type = typeof ev.type === 'string' ? ev.type : '';
        if (!type) return;

        if (type === 'thread.started' && typeof ev.thread_id === 'string') {
          this.store.setCodexSessionId(opts.roomId, ev.thread_id);
          flushUpdate((msg) => {
            msg.activities = upsertActivity(msg.activities || [], {
              id: 'boot',
              kind: 'status',
              label: '会话已连接，Codex 思考中…',
              status: 'done',
            });
          });
          return;
        }

        if (type === 'turn.started') {
          flushUpdate((msg) => {
            msg.status = 'streaming';
          });
          return;
        }

        if (type === 'item.started' || type === 'item.updated' || type === 'item.completed') {
          const item = (ev.item || {}) as Record<string, unknown>;
          const itemType = typeof item.type === 'string' ? item.type : '';
          const itemId = typeof item.id === 'string' ? item.id : `${itemType}_${messageParts.size}`;
          const isCompleted = type === 'item.completed';

          if (itemType === 'agent_message' || itemType === 'assistant_message' || itemType === 'message') {
            const text = extractTextFromItem(item);
            if (text) {
              messageParts.set(itemId, text);
              const joined = rebuildContent();
              flushUpdate((msg) => {
                msg.content = joined;
                msg.status = 'streaming';
              }, isCompleted);
            }
            return;
          }

          if (itemType === 'reasoning') {
            const text = extractTextFromItem(item);
            if (text) reasoningParts.set(itemId, text);
            const joinedReasoning = rebuildReasoning();
            flushUpdate((msg) => {
              if (joinedReasoning) msg.reasoning = joinedReasoning;
              msg.activities = upsertActivity(msg.activities || [], {
                id: itemId,
                kind: 'reasoning',
                label: text ? truncateLabel(`思考：${text}`, 88) : '正在深度推理…',
                status: isCompleted ? 'done' : 'running',
              });
            });
            return;
          }

          if (itemType === 'command_execution' || itemType === 'local_shell_call') {
            const cmdRaw =
              typeof item.command === 'string'
                ? item.command
                : Array.isArray(item.command)
                  ? item.command.join(' ')
                  : typeof item.cmd === 'string'
                    ? item.cmd
                    : 'shell command';
            const exitCode = typeof item.exit_code === 'number' ? item.exit_code : 0;
            flushUpdate((msg) => {
              msg.activities = upsertActivity(msg.activities || [], {
                id: itemId,
                kind: 'command',
                label: truncateLabel(`$ ${cmdRaw}`, 90),
                status: isCompleted ? (exitCode !== 0 ? 'error' : 'done') : 'running',
              });
            });
            return;
          }

          if (itemType === 'file_change' || itemType === 'patch_apply') {
            const changes = Array.isArray(item.changes) ? item.changes : [];
            const firstPath =
              changes[0] && typeof (changes[0] as { path?: unknown }).path === 'string'
                ? (changes[0] as { path: string }).path
                : typeof item.path === 'string'
                  ? item.path
                  : '工作区文件';
            const suffix = changes.length > 1 ? ` 等 ${changes.length} 个文件` : '';
            flushUpdate((msg) => {
              msg.activities = upsertActivity(msg.activities || [], {
                id: itemId,
                kind: 'file_change',
                label: truncateLabel(`修改文件：${firstPath}${suffix}`, 90),
                status: isCompleted ? 'done' : 'running',
              });
            });
            return;
          }

          if (itemType === 'mcp_tool_call') {
            const toolLabel = [item.server, item.tool || item.name].filter(Boolean).join('.') || 'MCP 工具';
            flushUpdate((msg) => {
              msg.activities = upsertActivity(msg.activities || [], {
                id: itemId,
                kind: 'mcp_tool',
                label: truncateLabel(`调用工具：${toolLabel}`, 90),
                status: isCompleted ? 'done' : 'running',
              });
            });
            return;
          }

          if (itemType === 'web_search') {
            const query = typeof item.query === 'string' ? item.query : '网页检索';
            flushUpdate((msg) => {
              msg.activities = upsertActivity(msg.activities || [], {
                id: itemId,
                kind: 'web_search',
                label: truncateLabel(`搜索：${query}`, 90),
                status: isCompleted ? 'done' : 'running',
              });
            });
            return;
          }

          if (itemType === 'error') {
            const errMsg = extractTextFromItem(item);
            if (errMsg && !isBenignConfigWarning(errMsg)) {
              fatalErrors.push(errMsg);
            }
          }
          return;
        }

        // Delta fallback for streaming builds
        if (
          (type === 'response.output_text.delta' || type === 'agent_message.delta') &&
          typeof ev.delta === 'string'
        ) {
          const prev = messageParts.get('stream') || '';
          messageParts.set('stream', prev + ev.delta);
          const joined = rebuildContent();
          flushUpdate((msg) => {
            msg.content = joined;
            msg.status = 'streaming';
          });
          return;
        }

        if (type === 'turn.completed') {
          const rawUsage = ev.usage as Record<string, unknown> | undefined;
          if (rawUsage && typeof rawUsage === 'object') {
            usage = {
              inputTokens: typeof rawUsage.input_tokens === 'number' ? rawUsage.input_tokens : undefined,
              cachedInputTokens:
                typeof rawUsage.cached_input_tokens === 'number' ? rawUsage.cached_input_tokens : undefined,
              outputTokens: typeof rawUsage.output_tokens === 'number' ? rawUsage.output_tokens : undefined,
              reasoningTokens:
                typeof rawUsage.reasoning_output_tokens === 'number'
                  ? rawUsage.reasoning_output_tokens
                  : undefined,
            };
          }
          return;
        }

        if (type === 'turn.failed' || type === 'error') {
          const errObj = ev.error as Record<string, unknown> | undefined;
          const errMsg =
            (typeof errObj?.message === 'string' ? errObj.message : '') ||
            (typeof ev.message === 'string' ? ev.message : '') ||
            'Codex 执行失败';
          if (!isBenignConfigWarning(errMsg)) {
            fatalErrors.push(errMsg);
          }
        }
      };

      child.stdout?.on('data', (chunk: Buffer) => {
        stdoutBuffer += chunk.toString('utf8');
        let idx = stdoutBuffer.indexOf('\n');
        while (idx >= 0) {
          const line = stdoutBuffer.slice(0, idx).trim();
          stdoutBuffer = stdoutBuffer.slice(idx + 1);
          if (line.startsWith('{') && line.endsWith('}')) {
            try {
              const parsed = JSON.parse(line) as Record<string, unknown>;
              handleJsonEvent(parsed);
            } catch {
              // ignore non-JSON log lines
            }
          }
          idx = stdoutBuffer.indexOf('\n');
        }
      });

      child.stderr?.on('data', (chunk: Buffer) => {
        const text = chunk.toString('utf8');
        stderrTail = (stderrTail + text).slice(-2000);
      });

      child.on('error', (err) => {
        if (runEntry.cancelled) {
          resolve({ shouldRetryFresh: false });
          return;
        }
        this.store.updateMessage(opts.roomId, opts.messageId, (msg) => {
          msg.status = 'error';
          msg.error = `启动 Codex 进程失败：${err.message}`;
        });
        resolve({ shouldRetryFresh: false });
      });

      child.on('close', (code, signal) => {
        // Flush any remaining line in buffer
        const rem = stdoutBuffer.trim();
        if (rem.startsWith('{') && rem.endsWith('}')) {
          try {
            handleJsonEvent(JSON.parse(rem) as Record<string, unknown>);
          } catch {
            // ignore
          }
        }

        if (runEntry.cancelled) {
          resolve({ shouldRetryFresh: false });
          return;
        }

        const finalText = rebuildContent();
        const finalReasoning = rebuildReasoning();

        if (code === 0 && (finalText.length > 0 || fatalErrors.length === 0)) {
          this.store.updateMessage(opts.roomId, opts.messageId, (msg) => {
            msg.content = finalText || '（Codex 本轮未输出正文）';
            if (finalReasoning) msg.reasoning = finalReasoning;
            if (usage) msg.usage = usage;
            msg.status = 'done';
            msg.activities = (msg.activities || []).map((a) =>
              a.status === 'running' ? { ...a, status: 'done' as const } : a,
            );
          });
          resolve({ shouldRetryFresh: false });
          return;
        }

        // If resume failed with no text produced, signal caller to retry once with a fresh session
        if (isResume && finalText.length === 0) {
          resolve({ shouldRetryFresh: true });
          return;
        }

        const cleanedStderr = stderrTail
          .split(/\r?\n/)
          .filter((l) => l.trim() && !isBenignConfigWarning(l))
          .slice(-6)
          .join('\n')
          .trim();

        const errorSummary =
          fatalErrors.join('\n').trim() ||
          cleanedStderr ||
          `Codex 进程异常退出（code=${String(code)}, signal=${String(signal)}）`;

        this.store.updateMessage(opts.roomId, opts.messageId, (msg) => {
          if (finalText) msg.content = finalText;
          if (finalReasoning) msg.reasoning = finalReasoning;
          if (usage) msg.usage = usage;
          msg.status = 'error';
          msg.error = errorSummary;
          msg.activities = (msg.activities || []).map((a) =>
            a.status === 'running' ? { ...a, status: 'error' as const } : a,
          );
        });
        resolve({ shouldRetryFresh: false });
      });

      // Deliver prompt via stdin
      try {
        child.stdin?.write(prompt, 'utf8');
        child.stdin?.end();
      } catch {
        // child may have closed early
      }
    });
  }
}
