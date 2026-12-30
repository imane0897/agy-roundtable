import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  App,
  applyDocumentTheme,
  applyHostFonts,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import type {
  AgySessionMode,
  RoundtableMessage,
  RoundtableRoom,
  RoundtableStatePayload,
  SendTurnResponse,
  Speaker,
  TargetAudience,
  ViewMode,
} from '../shared/types';
import {
  ArrowDownIcon,
  BoltIcon,
  BrandLogo,
  ChatBubbleIcon,
  CheckIcon,
  ChevronDownIcon,
  CloseIcon,
  CopyIcon,
  CrosstalkIcon,
  EditPenIcon,
  ExportIcon,
  FolderIcon,
  HeadlessIcon,
  LockIcon,
  PauseIcon,
  PlayIcon,
  RelayIcon,
  SearchIcon,
  SendArrowIcon,
  ShieldAlertIcon,
  SlidersIcon,
  SparkleIcon,
  SplitViewIcon,
  StopSquareIcon,
  TerminalIcon,
  TimelineViewIcon,
  TrashIcon,
} from './icons';
import { formatShortModel, MessageCard } from './MessageCard';
import {
  AgyPopover,
  CodexPopover,
  FlowPopover,
  RoomPopover,
  RoundJumperPopover,
} from './Popovers';

const DEFAULT_VISIBLE_ROUNDS = 25;
const LOAD_MORE_STEP = 30;

const STARTER_PROMPTS = [
  {
    tag: '架构审视',
    text: '请各自独立审视当前项目的核心架构，指出最值得优先优化的 2 个点。',
  },
  {
    tag: '方案对比',
    text: '对比简洁单体与模块化分层两种演进路径，给出你们各自推荐的落地策略与风险点。',
  },
  {
    tag: '深度排雷',
    text: '如果从零设计一个高可靠的多 Agent 协作机制，最容易踩的 3 个坑是什么？',
  },
];

type PopoverKind = 'rooms' | 'agy' | 'codex' | 'flow' | 'jumper' | null;
type SpeakerFilter = 'all' | 'user' | 'agy' | 'codex';

interface QuotedSnippet {
  id: string;
  speaker: Speaker;
  roundNumber: number;
  excerpt: string;
}

function shortenPath(p: string): string {
  if (!p) return '';
  const parts = p.split('/').filter(Boolean);
  if (parts.length <= 2) return p;
  return `…/${parts.slice(-2).join('/')}`;
}

function normalizeWsClient(p?: string | null): string {
  return (p || '').trim().replace(/\/+$/, '');
}

function sameWsClient(a?: string | null, b?: string | null): boolean {
  const na = normalizeWsClient(a);
  const nb = normalizeWsClient(b);
  return Boolean(na && nb && na === nb);
}

function folderLabel(p?: string | null): string {
  const norm = normalizeWsClient(p);
  if (!norm) return '';
  return norm.split('/').filter(Boolean).pop() || norm;
}

function makeClientId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `rt_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
    }
  } catch {
    // fallback below
  }
  return `rt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function formatRoundTime(iso?: string): string {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    const now = new Date();
    const sameDay =
      d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate();
    if (sameDay) {
      return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
    }
    return d.toLocaleString('zh-CN', {
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  } catch {
    return '';
  }
}

function extractStructured<T>(result: unknown): T | null {
  if (!result || typeof result !== 'object') return null;
  const r = result as { structuredContent?: unknown };
  if (r.structuredContent && typeof r.structuredContent === 'object') {
    return r.structuredContent as T;
  }
  return null;
}

function makeQuoteExcerpt(raw: string): string {
  const cleaned = raw
    .replace(/\s*\[CONSENSUS\]\s*/gi, ' ')
    .replace(/```[\s\S]*?```/g, '[代码块]')
    .replace(/[#>*_`]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length > 110 ? `${cleaned.slice(0, 110)}…` : cleaned;
}

export const AppView: React.FC = () => {
  const appRef = useRef<App | null>(null);
  const [connected, setConnected] = useState(false);
  const [canMessageAgy, setCanMessageAgy] = useState(true);
  const [state, setState] = useState<RoundtableStatePayload | null>(null);
  const [room, setRoom] = useState<RoundtableRoom | null>(null);

  // Composer & interaction state
  const [input, setInput] = useState('');
  const [target, setTarget] = useState<TargetAudience>('all');
  const [quoted, setQuoted] = useState<QuotedSnippet | null>(null);
  const [sending, setSending] = useState(false);
  const [isComposing, setIsComposing] = useState(false);
  const [bannerError, setBannerError] = useState<string | null>(null);

  // Progressive disclosure UI state
  const [openPopover, setOpenPopover] = useState<PopoverKind>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [speakerFilter, setSpeakerFilter] = useState<SpeakerFilter>('all');

  // History windowing & navigation
  const [visibleRoundCount, setVisibleRoundCount] = useState(DEFAULT_VISIBLE_ROUNDS);
  const [highlightedRoundId, setHighlightedRoundId] = useState<string | null>(null);

  // Drawer drafts & safety confirmations
  const [cwdDraft, setCwdDraft] = useState('');
  const [titleDraft, setTitleDraft] = useState('');
  const [confirmAction, setConfirmAction] = useState<'clear' | 'delete' | null>(null);
  const [exportModalText, setExportModalText] = useState<string | null>(null);
  const [exportCopied, setExportCopied] = useState(false);

  const feedRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const [stickToBottom, setStickToBottom] = useState(true);

  const revisionRef = useRef<number>(0);
  const roomIdRef = useRef<string | undefined>(undefined);
  const clientIdRef = useRef<string>(makeClientId());
  const canMessageAgyRef = useRef<boolean>(true);
  const toolResultReceivedRef = useRef<boolean>(false);
  const panelWorkspaceRef = useRef<string | undefined>(undefined);
  const [panelWorkspace, setPanelWorkspace] = useState<string | undefined>(undefined);
  const includeAllProjectsRef = useRef<boolean>(false);
  const [includeAllProjects, setIncludeAllProjects] = useState<boolean>(false);
  const triggeringFollowupRef = useRef<string | null>(null);
  const advancingRelayRef = useRef<string | null>(null);

  const lockPanelWorkspace = useCallback((ws?: string) => {
    const norm = normalizeWsClient(ws);
    if (!norm) return;
    panelWorkspaceRef.current = norm;
    setPanelWorkspace(norm);
  }, []);

  const scopeArgs = useCallback(
    () => ({
      clientId: clientIdRef.current,
      scopeWorkspace: panelWorkspaceRef.current,
      includeAllProjects: includeAllProjectsRef.current,
    }),
    [],
  );

  const isCrossProject = useMemo(() => {
    if (!canMessageAgy || !panelWorkspace || !room) return false;
    const roomWs = room.projectPath || room.cwd;
    if (!roomWs) return false;
    return !sameWsClient(roomWs, panelWorkspace);
  }, [canMessageAgy, panelWorkspace, room]);

  const isCrossProjectRef = useRef<boolean>(false);
  isCrossProjectRef.current = isCrossProject;

  const applyPayload = useCallback((payload: RoundtableStatePayload | null) => {
    if (!payload || payload.unchanged) return;
    revisionRef.current = payload.revision;
    if (payload.room) {
      const prevRoomId = roomIdRef.current;
      roomIdRef.current = payload.room.id;
      setRoom(payload.room);
      setCwdDraft(payload.room.cwd);
      setTitleDraft(payload.room.title);
      if (prevRoomId && prevRoomId !== payload.room.id) {
        setVisibleRoundCount(DEFAULT_VISIBLE_ROUNDS);
        setSearchQuery('');
        setSpeakerFilter('all');
        setQuoted(null);
        setConfirmAction(null);
        setStickToBottom(true);
      }
    }
    setState(payload);
  }, []);

  const callTool = useCallback(
    async <T,>(name: string, args: Record<string, unknown>): Promise<T | null> => {
      const app = appRef.current;
      if (!app) return null;
      const res = await app.callServerTool({ name, arguments: args });
      if (res?.isError) {
        const msg =
          res.content?.find((c) => c.type === 'text' && 'text' in c)?.text || `工具调用失败：${name}`;
        throw new Error(String(msg));
      }
      return extractStructured<T>(res);
    },
    [],
  );

  const sendToAgy = useCallback(
    async (
      promptText: string,
      opts?: { mode?: AgySessionMode; roomId?: string; messageId?: string },
    ) => {
      const app = appRef.current;
      if (!app) return;
      const useHeadless = (opts?.mode ?? 'headless') !== 'main';
      const params: Record<string, unknown> = {
        role: 'user',
        content: [{ type: 'text', text: promptText }],
      };
      if (useHeadless) {
        params._meta = {
          'com.google.antigravity/message': { target: 'new' },
        };
      }

      try {
        const res = await app.sendMessage(params as Parameters<App['sendMessage']>[0]);
        if (res?.isError) {
          const errMsg = useHeadless
            ? '启动无头后台 AGY 会话失败（宿主拒绝了后台消息请求）。'
            : '发送消息到主会话失败。';
          setBannerError(errMsg);
          if (opts?.messageId) {
            const errState = await callTool<RoundtableStatePayload>('rt_attach_agy_session', {
              ...scopeArgs(),
              roomId: opts.roomId ?? roomIdRef.current,
              messageId: opts.messageId,
              error: errMsg,
            });
            if (errState) applyPayload(errState);
          }
          return;
        }

        if (useHeadless && opts?.messageId) {
          const meta = (res as { _meta?: Record<string, unknown> })?._meta;
          const agyMeta = meta?.['com.google.antigravity/message'] as
            | { conversationId?: string }
            | undefined;
          const headlessConvId =
            typeof agyMeta?.conversationId === 'string' && agyMeta.conversationId.trim()
              ? agyMeta.conversationId.trim()
              : undefined;
          if (headlessConvId) {
            const attached = await callTool<RoundtableStatePayload>('rt_attach_agy_session', {
              ...scopeArgs(),
              roomId: opts.roomId ?? roomIdRef.current,
              messageId: opts.messageId,
              headlessConversationId: headlessConvId,
            });
            if (attached) applyPayload(attached);
          }
        }
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        setBannerError(`唤醒 AGY 失败：${errMsg}`);
        if (opts?.messageId) {
          try {
            const errState = await callTool<RoundtableStatePayload>('rt_attach_agy_session', {
              ...scopeArgs(),
              roomId: opts.roomId ?? roomIdRef.current,
              messageId: opts.messageId,
              error: `唤醒 AGY 失败：${errMsg}`,
            });
            if (errState) applyPayload(errState);
          } catch {
            // ignore secondary error
          }
        }
      }
    },
    [applyPayload, callTool, scopeArgs],
  );

  // Connect MCP App SDK
  useEffect(() => {
    let mounted = true;
    let fallbackTimer: number | undefined;
    const app = new App({ name: 'Roundtable', version: '0.2.0' }, {});
    appRef.current = app;

    app.ontoolresult = (result) => {
      if (!mounted) return;
      const payload = extractStructured<RoundtableStatePayload>(result);
      if (!payload) return;
      toolResultReceivedRef.current = true;
      const ws = payload.scopeWorkspace || payload.room?.projectPath || payload.room?.cwd;
      if (ws && (!panelWorkspaceRef.current || canMessageAgyRef.current)) {
        lockPanelWorkspace(ws);
      }
      applyPayload(payload);

      // Hydrate full history if roundtable_open returned a truncated snapshot (revision === 0)
      if (payload.revision === 0 && payload.room?.id) {
        void callTool<RoundtableStatePayload>('rt_get_state', {
          roomId: payload.room.id,
          scopeWorkspace: ws || panelWorkspaceRef.current,
          includeAllProjects: includeAllProjectsRef.current,
          clientId: clientIdRef.current,
        })
          .then((full) => {
            if (mounted && full) applyPayload(full);
          })
          .catch(() => {});
      }
    };

    app.onhostcontextchanged = (ctx) => {
      if (!mounted) return;
      if (ctx.theme) applyDocumentTheme(ctx.theme);
      if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
      if (ctx.styles?.css?.fonts) applyHostFonts(ctx.styles.css.fonts);
    };

    (async () => {
      try {
        await app.connect();
        if (!mounted) return;
        const ctx = app.getHostContext();
        if (ctx?.theme) applyDocumentTheme(ctx.theme);
        if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
        if (ctx?.styles?.css?.fonts) applyHostFonts(ctx.styles.css.fonts);

        const caps = app.getHostCapabilities();
        const supportsMsg = Boolean(caps?.message);
        canMessageAgyRef.current = supportsMsg;
        setCanMessageAgy(supportsMsg);
        if (!supportsMsg) {
          setTarget('codex');
          includeAllProjectsRef.current = true;
          setIncludeAllProjects(true);
        }

        setConnected(true);

        // Wait briefly for host ontoolresult (from roundtable_open) so we NEVER race with a bare rt_get_state({})
        fallbackTimer = window.setTimeout(async () => {
          if (!mounted || toolResultReceivedRef.current) return;
          try {
            const initial = await callTool<RoundtableStatePayload>('rt_get_state', {
              roomId: roomIdRef.current,
              scopeWorkspace: panelWorkspaceRef.current,
              includeAllProjects: includeAllProjectsRef.current,
              clientId: clientIdRef.current,
            });
            if (!mounted || !initial) return;
            const ws = initial.scopeWorkspace || initial.room?.projectPath || initial.room?.cwd;
            if (supportsMsg && ws && !panelWorkspaceRef.current) {
              lockPanelWorkspace(ws);
            }
            applyPayload(initial);
          } catch (err) {
            if (mounted) {
              setBannerError(err instanceof Error ? err.message : String(err));
            }
          }
        }, 120);
      } catch (err) {
        if (mounted) {
          setBannerError(err instanceof Error ? err.message : String(err));
        }
      }
    })();

    return () => {
      mounted = false;
      if (fallbackTimer !== undefined) window.clearTimeout(fallbackTimer);
    };
  }, [applyPayload, callTool, lockPanelWorkspace]);

  // Global keyboard shortcut: Cmd/Ctrl + K toggles search bar
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen((prev) => {
          const next = !prev;
          if (next) {
            setTimeout(() => searchInputRef.current?.focus(), 20);
          }
          return next;
        });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Auto-resize composer textarea smoothly
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const next = Math.min(Math.max(el.scrollHeight, 38), 144);
    el.style.height = `${next}px`;
  }, [input]);

  // Adaptive polling for live Codex streaming, AGY hook updates, & auto-relay advancement
  const hasActiveRun = useMemo(() => {
    if (!room) return false;
    return (
      room.messages.some((m) => m.status === 'pending' || m.status === 'streaming') ||
      Boolean(room.pendingFollowup && !room.pendingFollowup.triggered) ||
      room.relay?.status === 'running'
    );
  }, [room]);

  useEffect(() => {
    if (!connected) return;
    let cancelled = false;
    const intervalMs = hasActiveRun ? 450 : 2400;

    const timer = window.setInterval(async () => {
      if (cancelled) return;
      try {
        const res = await callTool<RoundtableStatePayload>('rt_get_state', {
          ...scopeArgs(),
          roomId: roomIdRef.current,
          sinceRevision: revisionRef.current,
        });
        if (!cancelled && res) {
          applyPayload(res);

          // Hard client-side guard: never dispatch followups or relay batons for a cross-project room!
          const resRoomWs = res.room?.projectPath || res.room?.cwd;
          const crossProjNow =
            isCrossProjectRef.current ||
            Boolean(
              canMessageAgy &&
                panelWorkspaceRef.current &&
                resRoomWs &&
                !sameWsClient(resRoomWs, panelWorkspaceRef.current),
            );
          if (crossProjNow) return;

          if (
            res.readyFollowup &&
            res.readyFollowup.nextSpeaker === 'agy' &&
            canMessageAgy &&
            triggeringFollowupRef.current !== res.readyFollowup.targetMessageId
          ) {
            triggeringFollowupRef.current = res.readyFollowup.targetMessageId;
            try {
              const follow = await callTool<{
                state: RoundtableStatePayload;
                agyPrompt?: string;
                agyMessageId?: string;
                agySessionMode?: AgySessionMode;
              }>('rt_trigger_followup', {
                ...scopeArgs(),
                roomId: res.readyFollowup.roomId,
              });
              if (follow?.state) applyPayload(follow.state);
              if (follow?.agyPrompt) {
                await sendToAgy(follow.agyPrompt, {
                  mode: follow.agySessionMode,
                  roomId: res.readyFollowup.roomId,
                  messageId: follow.agyMessageId,
                });
              }
            } finally {
              triggeringFollowupRef.current = null;
            }
          }

          if (res.readyRelay) {
            const relayKey = `${res.readyRelay.relayId}:${res.readyRelay.completedSteps}:${res.readyRelay.nextSpeaker}`;
            const needsAgy = res.readyRelay.nextSpeaker === 'agy';
            if ((!needsAgy || canMessageAgy) && advancingRelayRef.current !== relayKey) {
              advancingRelayRef.current = relayKey;
              try {
                const adv = await callTool<{
                  state: RoundtableStatePayload;
                  dispatched: boolean;
                  agyPrompt?: string;
                  agySessionMode?: AgySessionMode;
                  messageId?: string;
                }>('rt_advance_relay', {
                  ...scopeArgs(),
                  roomId: res.readyRelay.roomId,
                  relayId: res.readyRelay.relayId,
                  expectedCompletedSteps: res.readyRelay.completedSteps,
                });
                if (adv?.state) applyPayload(adv.state);
                if (adv?.dispatched && adv?.agyPrompt && canMessageAgy) {
                  await sendToAgy(adv.agyPrompt, {
                    mode: adv.agySessionMode,
                    roomId: res.readyRelay.roomId,
                    messageId: adv.messageId,
                  });
                }
              } finally {
                advancingRelayRef.current = null;
              }
            }
          }
        }
      } catch {
        // transient poll error ignored
      }
    }, intervalMs);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [connected, hasActiveRun, canMessageAgy, callTool, applyPayload, sendToAgy, scopeArgs]);

  // Smart auto-scroll
  const isFiltering = Boolean(searchQuery.trim() || speakerFilter !== 'all');

  const lastMsgSignature = useMemo(() => {
    if (!room || room.messages.length === 0) return '0';
    const last = room.messages[room.messages.length - 1];
    return `${room.messages.length}:${last.id}:${last.content.length}:${last.status}`;
  }, [room]);

  useEffect(() => {
    if (!stickToBottom || isFiltering || !feedRef.current) return;
    feedRef.current.scrollTop = feedRef.current.scrollHeight;
  }, [lastMsgSignature, stickToBottom, isFiltering, room?.settings.viewMode]);

  const handleFeedScroll = () => {
    const el = feedRef.current;
    if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    setStickToBottom(distFromBottom < 56);
  };

  const scrollToBottom = () => {
    if (feedRef.current) {
      feedRef.current.scrollTo({ top: feedRef.current.scrollHeight, behavior: 'smooth' });
      setStickToBottom(true);
    }
  };

  // Actions
  const updateSetting = useCallback(
    async (patch: Record<string, unknown>) => {
      if (!room) return;
      setBannerError(null);
      try {
        const updated = await callTool<RoundtableStatePayload>('rt_update_settings', {
          ...scopeArgs(),
          roomId: room.id,
          ...patch,
        });
        if (updated?.room && typeof patch.cwd === 'string' && patch.cwd.trim()) {
          lockPanelWorkspace(updated.room.projectPath || updated.room.cwd);
        }
        applyPayload(updated);
      } catch (err) {
        setBannerError(err instanceof Error ? err.message : String(err));
      }
    },
    [room, callTool, applyPayload, scopeArgs, lockPanelWorkspace],
  );

  const handleReturnToProject = useCallback(async () => {
    if (!panelWorkspaceRef.current) return;
    setBannerError(null);
    includeAllProjectsRef.current = false;
    setIncludeAllProjects(false);
    roomIdRef.current = undefined;
    revisionRef.current = 0;
    try {
      const res = await callTool<RoundtableStatePayload>('rt_get_state', {
        scopeWorkspace: panelWorkspaceRef.current,
        includeAllProjects: false,
        clientId: clientIdRef.current,
      });
      if (res) applyPayload(res);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : String(err));
    }
  }, [callTool, applyPayload]);

  const handleToggleAllProjects = useCallback(async () => {
    const next = !includeAllProjectsRef.current;
    includeAllProjectsRef.current = next;
    setIncludeAllProjects(next);
    try {
      const res = await callTool<RoundtableStatePayload>('rt_get_state', {
        roomId: roomIdRef.current,
        scopeWorkspace: panelWorkspaceRef.current,
        includeAllProjects: next,
        clientId: clientIdRef.current,
      });
      if (res) applyPayload(res);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : String(err));
    }
  }, [callTool, applyPayload]);

  const handleSend = async (overrideText?: string) => {
    const rawText = (overrideText ?? input).trim();
    if (!rawText || !room || sending || isCrossProject) return;

    let finalContent = rawText;
    if (overrideText === undefined && quoted) {
      const who = quoted.speaker === 'agy' ? 'AGY' : quoted.speaker === 'codex' ? 'Codex' : '用户';
      finalContent = `> 引用 ${who}（Round #${quoted.roundNumber}）：${quoted.excerpt}\n\n${rawText}`;
    }

    setSending(true);
    setBannerError(null);
    setStickToBottom(true);
    if (overrideText === undefined) {
      setInput('');
      setQuoted(null);
    }

    try {
      const res = await callTool<SendTurnResponse>('rt_user_send', {
        ...scopeArgs(),
        roomId: room.id,
        content: finalContent,
        target,
        canMessageAgy,
      });
      if (res?.state) applyPayload(res.state);
      if (res?.agyPrompt && canMessageAgy) {
        await sendToAgy(res.agyPrompt, {
          mode: res.agySessionMode,
          roomId: res.state?.room?.id || room.id,
          messageId: res.agyMessageId,
        });
      }
      if (res?.deferCodexStart && res.codexMessageId) {
        const startedState = await callTool<RoundtableStatePayload>('rt_confirm_and_start_codex', {
          ...scopeArgs(),
          roomId: res.state?.room?.id || room.id,
          messageId: res.codexMessageId,
          roundNumber: res.roundNumber,
          userPrompt: res.deferredUserPrompt || finalContent,
          mode: res.deferredMode || 'parallel',
        });
        if (startedState) applyPayload(startedState);
      }
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
    }
  };

  const handleCrosstalk = async () => {
    if (!room || sending || isCrossProject) return;
    setSending(true);
    setBannerError(null);
    setStickToBottom(true);
    const focus = input.trim();
    if (focus) setInput('');

    try {
      const res = await callTool<SendTurnResponse>('rt_crosstalk', {
        ...scopeArgs(),
        roomId: room.id,
        focusPrompt: focus || undefined,
        canMessageAgy,
      });
      if (res?.state) applyPayload(res.state);
      if (res?.agyPrompt && canMessageAgy) {
        await sendToAgy(res.agyPrompt, {
          mode: res.agySessionMode,
          roomId: res.state?.room?.id || room.id,
          messageId: res.agyMessageId,
        });
      }
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
    }
  };

  const handleStartRelay = async () => {
    if (!room || sending || isCrossProject) return;
    setSending(true);
    setBannerError(null);
    setStickToBottom(true);
    const focus = input.trim();
    if (focus) setInput('');
    const rounds = Math.max(1, room.settings.autoRelayRounds || 2);

    try {
      const res = await callTool<SendTurnResponse>('rt_start_relay', {
        ...scopeArgs(),
        roomId: room.id,
        rounds,
        startWith: 'auto',
        focusPrompt: focus || undefined,
        canMessageAgy,
      });
      if (res?.state) applyPayload(res.state);
      if (res?.agyPrompt && canMessageAgy) {
        await sendToAgy(res.agyPrompt, {
          mode: res.agySessionMode,
          roomId: res.state?.room?.id || room.id,
          messageId: res.agyMessageId,
        });
      }
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
    }
  };

  const handleControlRelay = async (action: 'pause' | 'resume' | 'stop' | 'extend') => {
    if (!room || isCrossProject) return;
    setBannerError(null);
    try {
      const res = await callTool<{
        state: RoundtableStatePayload;
        agyPrompt?: string;
        agyMessageId?: string;
        agySessionMode?: AgySessionMode;
      }>('rt_control_relay', {
        ...scopeArgs(),
        roomId: room.id,
        action,
        extraRounds: action === 'extend' ? 1 : undefined,
      });
      if (res?.state) applyPayload(res.state);
      if (res?.agyPrompt && canMessageAgy) {
        await sendToAgy(res.agyPrompt, {
          mode: res.agySessionMode,
          roomId: res.state?.room?.id || room.id,
          messageId: res.agyMessageId,
        });
      }
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleStopCodex = useCallback(
    async (messageId?: string) => {
      if (!room) return;
      try {
        const res = await callTool<RoundtableStatePayload>('rt_stop_codex', {
          ...scopeArgs(),
          roomId: room.id,
          messageId,
        });
        applyPayload(res);
      } catch (err) {
        setBannerError(err instanceof Error ? err.message : String(err));
      }
    },
    [room, callTool, applyPayload, scopeArgs],
  );

  const handleRoomAction = useCallback(
    async (
      action: 'create' | 'select' | 'rename' | 'delete' | 'clear' | 'reset_codex' | 'export_markdown',
      extra?: { roomId?: string; title?: string; cwd?: string },
    ) => {
      setBannerError(null);
      setConfirmAction(null);
      try {
        const res = await callTool<{ state: RoundtableStatePayload; markdown?: string }>(
          'rt_manage_room',
          {
            ...scopeArgs(),
            action,
            roomId: extra?.roomId ?? room?.id,
            title: extra?.title,
            cwd: extra?.cwd,
          },
        );
        if (res?.state) applyPayload(res.state);
        if (action === 'export_markdown' && res?.markdown) {
          setExportModalText(res.markdown);
          setExportCopied(false);
        }
      } catch (err) {
        setBannerError(err instanceof Error ? err.message : String(err));
      }
    },
    [room?.id, callTool, applyPayload, scopeArgs],
  );

  const handleCopy = useCallback((text: string) => {
    navigator.clipboard?.writeText(text).catch(() => {});
  }, []);

  const handleOpenLink = useCallback((url: string) => {
    appRef.current?.openLink({ url }).catch(() => {});
  }, []);

  const handleQuote = useCallback((msg: RoundtableMessage) => {
    setQuoted({
      id: msg.id,
      speaker: msg.speaker,
      roundNumber: msg.roundNumber,
      excerpt: makeQuoteExcerpt(msg.content),
    });
    setTimeout(() => textareaRef.current?.focus(), 20);
  }, []);

  // Group all messages into rounds (shared by Timeline, Split PK, Windowing, & Round Jumper)
  const allRounds = useMemo(() => {
    if (!room) return [];
    const map = new Map<
      string,
      {
        roundId: string;
        roundNumber: number;
        createdAt: string;
        preview: string;
        messages: RoundtableMessage[];
      }
    >();
    for (const m of room.messages) {
      let bucket = map.get(m.roundId);
      if (!bucket) {
        bucket = {
          roundId: m.roundId,
          roundNumber: m.roundNumber,
          createdAt: m.createdAt,
          preview: '',
          messages: [],
        };
        map.set(m.roundId, bucket);
      }
      bucket.messages.push(m);
      if (!bucket.preview && (m.speaker === 'user' || m.speaker === 'system') && m.content) {
        const clean = m.content
          .replace(/^[🔄✅⏹⚔️⚡]\s*/u, '')
          .replace(/^>\s*[^\n]+\n*/gm, '')
          .replace(/\s+/g, ' ')
          .trim();
        bucket.preview = clean.slice(0, 64);
      }
    }
    return Array.from(map.values());
  }, [room]);

  // Apply search/filter or windowing
  const { displayedRounds, hiddenRoundsCount, matchedMessageCount } = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (q || speakerFilter !== 'all') {
      let msgHits = 0;
      const filtered = allRounds
        .map((r) => {
          const matched = r.messages.filter((m) => {
            if (speakerFilter !== 'all' && m.speaker !== speakerFilter) return false;
            if (!q) return true;
            return (
              m.content.toLowerCase().includes(q) ||
              (m.model && m.model.toLowerCase().includes(q)) ||
              (m.reasoning && m.reasoning.toLowerCase().includes(q))
            );
          });
          msgHits += matched.length;
          return { ...r, messages: matched };
        })
        .filter((r) => r.messages.length > 0);
      return { displayedRounds: filtered, hiddenRoundsCount: 0, matchedMessageCount: msgHits };
    }

    const total = allRounds.length;
    if (total <= visibleRoundCount) {
      return { displayedRounds: allRounds, hiddenRoundsCount: 0, matchedMessageCount: 0 };
    }
    return {
      displayedRounds: allRounds.slice(total - visibleRoundCount),
      hiddenRoundsCount: total - visibleRoundCount,
      matchedMessageCount: 0,
    };
  }, [allRounds, searchQuery, speakerFilter, visibleRoundCount]);

  const handleJumpToRound = useCallback(
    (roundId: string) => {
      const idx = allRounds.findIndex((r) => r.roundId === roundId);
      if (idx === -1) return;
      if (isFiltering) {
        setSearchQuery('');
        setSpeakerFilter('all');
      }
      const neededFromEnd = allRounds.length - idx;
      if (neededFromEnd > visibleRoundCount) {
        setVisibleRoundCount(neededFromEnd + 5);
      }
      setStickToBottom(false);
      setHighlightedRoundId(roundId);
      setTimeout(() => {
        const el = feedRef.current?.querySelector(`[data-round-id="${roundId}"]`);
        el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 45);
      setTimeout(() => {
        setHighlightedRoundId((cur) => (cur === roundId ? null : cur));
      }, 1800);
    },
    [allRounds, isFiltering, visibleRoundCount],
  );

  // Derived labels for the compact participant dock
  const canCrosstalk = useMemo(() => {
    if (!room) return false;
    return room.messages.some(
      (m) => (m.speaker === 'agy' || m.speaker === 'codex') && m.status === 'done',
    );
  }, [room]);

  const codexRunning = useMemo(() => {
    if (!room) return false;
    return room.messages.some(
      (m) => m.speaker === 'codex' && (m.status === 'pending' || m.status === 'streaming'),
    );
  }, [room]);

  const isAgyHeadless = room?.settings.agySessionMode !== 'main';
  const agyModels = state?.agyModels || [];
  const codexModels = state?.codexModels || [];

  const agyDockLabel = useMemo(() => {
    if (!room) return 'AGY';
    if (!isAgyHeadless) {
      return formatShortModel(room.agyModel) || '主会话模型';
    }
    const selId = room.settings.agyModel;
    const eff = room.settings.agyReasoningEffort;
    const meta = agyModels.find((m) => m.id === selId);
    const base = meta
      ? meta.displayName.replace(/^Gemini\s+/i, '')
      : selId
        ? formatShortModel(selId)
        : formatShortModel(room.agyModel) || '跟随主会话';
    if (eff) {
      const effText = eff === 'xhigh' ? 'XHigh' : eff[0].toUpperCase() + eff.slice(1);
      return `${base} · ${effText}`;
    }
    return base;
  }, [room, isAgyHeadless, agyModels]);

  const codexDockLabel = useMemo(() => {
    if (!room) return 'Codex';
    const sel = room.settings.codexModel;
    const meta = codexModels.find((m) => m.slug === sel);
    const base = meta?.displayName || sel || state?.codexConfigDefaultModel || '默认';
    const eff = room.settings.codexReasoningEffort;
    if (eff) {
      const effText = eff === 'xhigh' ? 'XHigh' : eff[0].toUpperCase() + eff.slice(1);
      return `${base} · ${effText}`;
    }
    return base;
  }, [room, codexModels, state?.codexConfigDefaultModel]);

  const flowDockLabel = useMemo(() => {
    if (!room) return '并行';
    const mode = room.settings.replyMode || 'parallel';
    const auto = room.settings.autoRelayRounds || 0;
    const base = mode === 'parallel' ? '并行' : mode === 'agy_first' ? 'AGY先' : 'Codex先';
    return auto > 0 ? `${base} · ${auto}轮` : base;
  }, [room]);

  const sandboxTone =
    room?.settings.codexSandbox === 'danger-full-access'
      ? 'danger'
      : room?.settings.codexSandbox === 'workspace-write'
        ? 'warn'
        : 'safe';

  const roomsList =
    state?.rooms ||
    (room
      ? [
          {
            id: room.id,
            title: room.title,
            updatedAt: room.updatedAt,
            messageCount: room.messages.length,
            cwd: room.cwd,
            hasRunning: hasActiveRun,
          },
        ]
      : []);

  const togglePopover = (kind: Exclude<PopoverKind, null>) => {
    setOpenPopover((cur) => (cur === kind ? null : kind));
  };

  const relayPct =
    room?.relay && room.relay.totalSteps > 0
      ? Math.min(100, Math.round((room.relay.completedSteps / room.relay.totalSteps) * 100))
      : 0;

  return (
    <div className="rt-shell">
      {/* 1. Slim Header Bar */}
      <header className="rt-header">
        <div className="rt-header-left">
          <div className="rt-anchor">
            <button
              type="button"
              className={`rt-room-trigger ${openPopover === 'rooms' ? 'is-open' : ''}`}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={() => togglePopover('rooms')}
              title="切换或新建圆桌房间"
            >
              <BrandLogo size={22} className="rt-brand-svg" />
              <span className="rt-room-name">{room?.title || 'Roundtable'}</span>
              {hasActiveRun && <span className="rt-live-dot" title="进行中" />}
              {allRounds.length > 0 && (
                <span className="rt-room-count tnum">{allRounds.length}轮</span>
              )}
              <ChevronDownIcon size={12} className="rt-caret" />
            </button>

            {openPopover === 'rooms' && room && (
              <RoomPopover
                rooms={roomsList}
                activeRoomId={room.id}
                scopeWorkspace={panelWorkspace}
                includeAllProjects={includeAllProjects}
                otherProjectsRoomCount={state?.otherProjectsRoomCount || 0}
                onToggleAllProjects={canMessageAgy ? handleToggleAllProjects : undefined}
                onSelect={(id) => handleRoomAction('select', { roomId: id })}
                onCreate={() => handleRoomAction('create')}
                onClose={() => setOpenPopover(null)}
              />
            )}
          </div>
        </div>

        <div className="rt-header-right">
          <button
            type="button"
            className={`rt-icon-btn ${searchOpen || isFiltering ? 'is-active' : ''}`}
            onClick={() => {
              setSearchOpen((prev) => {
                const next = !prev;
                if (next) setTimeout(() => searchInputRef.current?.focus(), 20);
                return next;
              });
            }}
            title="搜索发言与按角色筛选 (⌘K)"
          >
            <SearchIcon size={14} />
            {isFiltering && <span className="rt-filter-dot" />}
          </button>

          <div className="rt-view-seg" role="tablist" aria-label="视图模式">
            <button
              type="button"
              role="tab"
              aria-selected={room?.settings.viewMode !== 'split'}
              className={`rt-view-btn ${room?.settings.viewMode !== 'split' ? 'is-active' : ''}`}
              onClick={() => updateSetting({ viewMode: 'timeline' as ViewMode })}
              title="群聊时间线视图"
            >
              <TimelineViewIcon size={13} />
              <span className="rt-view-label">群聊</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={room?.settings.viewMode === 'split'}
              className={`rt-view-btn ${room?.settings.viewMode === 'split' ? 'is-active' : ''}`}
              onClick={() => updateSetting({ viewMode: 'split' as ViewMode })}
              title="AGY 与 Codex 并排对比视图"
            >
              <SplitViewIcon size={13} />
              <span className="rt-view-label">并排</span>
            </button>
          </div>

          <button
            type="button"
            className={`rt-icon-btn ${drawerOpen ? 'is-active' : ''}`}
            onClick={() => {
              setDrawerOpen((v) => !v);
              setConfirmAction(null);
            }}
            title="工作目录、房间管理与导出"
          >
            <SlidersIcon size={14} />
          </button>
        </div>
      </header>

      {/* 2. Single-Row Progressive Disclosure Participant Dock */}
      {room && (
        <div className="rt-dock">
          <button
            type="button"
            className={`rt-dock-pill is-agy ${openPopover === 'agy' ? 'is-open' : ''}`}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={() => togglePopover('agy')}
            title="配置 AGY 会话模式（无头/主会话）、模型与思考强度"
          >
            <span className="rt-pill-ico is-agy">
              <SparkleIcon size={11} />
            </span>
            <span className="rt-pill-role">AGY</span>
            <span className="rt-pill-val">{agyDockLabel}</span>
            <span
              className="rt-pill-tag"
              title={isAgyHeadless ? '无头后台运行' : '左侧主会话运行'}
            >
              {isAgyHeadless ? <HeadlessIcon size={11} /> : <ChatBubbleIcon size={11} />}
            </span>
            <ChevronDownIcon size={11} className="rt-caret" />
          </button>

          <button
            type="button"
            className={`rt-dock-pill is-codex ${openPopover === 'codex' ? 'is-open' : ''}`}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={() => togglePopover('codex')}
            title="配置 Codex CLI 模型、推理强度与读写沙箱权限"
          >
            <span className="rt-pill-ico is-codex">
              <TerminalIcon size={11} />
            </span>
            <span className="rt-pill-role">Codex</span>
            <span className="rt-pill-val">{codexDockLabel}</span>
            <span className={`rt-pill-sandbox tone-${sandboxTone}`}>
              {sandboxTone === 'danger' ? (
                <ShieldAlertIcon size={11} />
              ) : sandboxTone === 'warn' ? (
                <EditPenIcon size={11} />
              ) : (
                <LockIcon size={11} />
              )}
            </span>
            <ChevronDownIcon size={11} className="rt-caret" />
          </button>

          <button
            type="button"
            className={`rt-dock-pill is-host ${
              (room.settings.autoRelayRounds || 0) > 0 ? 'is-armed' : ''
            } ${openPopover === 'flow' ? 'is-open' : ''}`}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={() => togglePopover('flow')}
            title="设置并行独立或自动轮流交锋"
          >
            <span className="rt-pill-ico is-host">
              {(room.settings.autoRelayRounds || 0) > 0 || room.settings.replyMode !== 'parallel' ? (
                <RelayIcon size={11} />
              ) : (
                <BoltIcon size={11} />
              )}
            </span>
            <span className="rt-pill-val">{flowDockLabel}</span>
            <ChevronDownIcon size={11} className="rt-caret" />
          </button>

          {/* Anchored Popovers */}
          {openPopover === 'agy' && (
            <div className="rt-pop-slot align-left">
              <AgyPopover
                room={room}
                agyModels={agyModels}
                onUpdate={updateSetting}
                onClose={() => setOpenPopover(null)}
              />
            </div>
          )}

          {openPopover === 'codex' && (
            <div className="rt-pop-slot align-center">
              <CodexPopover
                room={room}
                codexModels={codexModels}
                codexDefaultModel={state?.codexConfigDefaultModel}
                onUpdate={updateSetting}
                onResetSession={() => handleRoomAction('reset_codex')}
                onClose={() => setOpenPopover(null)}
              />
            </div>
          )}

          {openPopover === 'flow' && (
            <div className="rt-pop-slot align-right">
              <FlowPopover
                room={room}
                onUpdate={updateSetting}
                onClose={() => setOpenPopover(null)}
              />
            </div>
          )}
        </div>
      )}

      {/* 3. Collapsible Search & Speaker Filter Bar */}
      {searchOpen && room && (
        <div className="rt-search-bar">
          <div className="rt-search-input-wrap">
            <SearchIcon size={13} className="rt-search-ico" />
            <input
              ref={searchInputRef}
              className="rt-search-input"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={`搜索当前房间 ${room.messages.length} 条发言…`}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  if (searchQuery) setSearchQuery('');
                  else setSearchOpen(false);
                }
              }}
            />
            {searchQuery && (
              <button
                type="button"
                className="rt-search-clear"
                onClick={() => setSearchQuery('')}
                title="清空搜索词"
              >
                <CloseIcon size={11} />
              </button>
            )}
          </div>

          <div className="rt-filter-chips">
            {(
              [
                { value: 'all', label: '全部' },
                { value: 'user', label: '你' },
                { value: 'agy', label: 'AGY' },
                { value: 'codex', label: 'Codex' },
              ] as Array<{ value: SpeakerFilter; label: string }>
            ).map((f) => (
              <button
                key={f.value}
                type="button"
                className={`rt-filter-chip ${speakerFilter === f.value ? `is-active is-${f.value}` : ''}`}
                onClick={() => setSpeakerFilter(f.value)}
              >
                {f.label}
              </button>
            ))}
          </div>

          {isFiltering && (
            <span className="rt-search-meta tnum">
              {matchedMessageCount} 条 / {displayedRounds.length} 轮
            </span>
          )}
        </div>
      )}

      {/* 4. Compact Settings & Workspace Drawer */}
      {drawerOpen && room && (
        <div className="rt-drawer">
          <div className="rt-drawer-row">
            <span className="rt-drawer-label">工作目录</span>
            <input
              className="rt-input is-mono"
              value={cwdDraft}
              onChange={(e) => setCwdDraft(e.target.value)}
              placeholder="/path/to/workspace"
            />
            <button
              type="button"
              className="rt-btn-soft"
              onClick={() => updateSetting({ cwd: cwdDraft })}
            >
              应用
            </button>
            <button
              type="button"
              className={`rt-btn-soft ${room.settings.followWorkspace !== false ? 'is-on' : ''}`}
              onClick={() =>
                updateSetting({ followWorkspace: room.settings.followWorkspace === false })
              }
              title="开启后将自动跟随当前 AGY 主会话的工作目录"
            >
              {room.settings.followWorkspace !== false ? '跟随主会话' : '手动目录'}
            </button>
          </div>

          {state?.knownWorkspaces && state.knownWorkspaces.length > 1 && (
            <div className="rt-drawer-row">
              <span className="rt-drawer-label">快捷目录</span>
              <div className="rt-ws-pills">
                {state.knownWorkspaces.slice(0, 6).map((ws) => (
                  <button
                    key={ws.cwd}
                    type="button"
                    className={`rt-ws-pill ${ws.cwd === room.cwd ? 'is-active' : ''}`}
                    onClick={() => updateSetting({ cwd: ws.cwd })}
                    title={ws.cwd}
                  >
                    <FolderIcon size={11} />
                    <span>{ws.label}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="rt-drawer-row">
            <span className="rt-drawer-label">房间名称</span>
            <input
              className="rt-input"
              value={titleDraft}
              onChange={(e) => setTitleDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleRoomAction('rename', { title: titleDraft });
              }}
            />
            <button
              type="button"
              className="rt-btn-soft"
              onClick={() => handleRoomAction('rename', { title: titleDraft })}
            >
              重命名
            </button>
          </div>

          <div className="rt-drawer-row">
            <span className="rt-drawer-label">房间操作</span>
            <div className="rt-drawer-actions">
              <button
                type="button"
                className="rt-btn-soft"
                onClick={() => handleRoomAction('export_markdown')}
              >
                <ExportIcon size={12} /> 导出纪要
              </button>
              <button
                type="button"
                className="rt-btn-soft"
                onClick={() => handleRoomAction('reset_codex')}
                title="清除 Codex thread_id，下轮重新建立记忆（保留聊天记录）"
              >
                重置 Codex 记忆
              </button>

              {confirmAction === 'clear' ? (
                <button
                  type="button"
                  className="rt-btn-soft is-danger"
                  onClick={() => handleRoomAction('clear')}
                >
                  确认清空消息？
                </button>
              ) : (
                <button
                  type="button"
                  className="rt-btn-soft"
                  onClick={() => setConfirmAction('clear')}
                >
                  清空消息
                </button>
              )}

              {confirmAction === 'delete' ? (
                <button
                  type="button"
                  className="rt-btn-soft is-danger"
                  onClick={() => handleRoomAction('delete')}
                >
                  确认删除房间？
                </button>
              ) : (
                <button
                  type="button"
                  className="rt-btn-soft is-danger-ghost"
                  onClick={() => setConfirmAction('delete')}
                >
                  <TrashIcon size={12} /> 删除房间
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Status Banners */}
      {isCrossProject && room && (
        <div className="rt-banner is-warn">
          <span>
            当前正在浏览其他项目（<b>{folderLabel(room.projectPath || room.cwd)}</b>
            ）的圆桌，已锁定发送与自动接力以防跨项目串话。
          </span>
          <button type="button" className="rt-banner-btn" onClick={handleReturnToProject}>
            回到 {folderLabel(panelWorkspace) || '本项目'}
          </button>
        </div>
      )}

      {!canMessageAgy && connected && (
        <div className="rt-banner is-info">
          <span>
            当前为全局独立视图，无法直接唤醒主对话中的 AGY。请在任意对话右上角 <b>+</b> 打开侧边栏{' '}
            <b>Roundtable</b> 启用三方联动（此处仍可直接与 Codex 对话或回看纪要）。
          </span>
        </div>
      )}

      {state && !state.codexAvailable && (
        <div className="rt-banner is-warn">
          <span>未检测到本地 `codex` CLI，请安装并登录后重试。</span>
        </div>
      )}

      {bannerError && (
        <div className="rt-banner is-error">
          <span>{bannerError}</span>
          <button
            type="button"
            className="rt-banner-close"
            onClick={() => setBannerError(null)}
            aria-label="关闭提示"
          >
            <CloseIcon size={12} />
          </button>
        </div>
      )}

      {/* 5. Main Message Feed Canvas */}
      <div className="rt-feed-wrap">
        {/* Floating Round Jumper for multi-round rooms */}
        {room && allRounds.length >= 4 && (
          <div className="rt-jumper-wrap">
            <button
              type="button"
              className={`rt-jumper-btn tnum ${openPopover === 'jumper' ? 'is-open' : ''}`}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={() => togglePopover('jumper')}
              title="快速跳转到历史轮次"
            >
              <span>#{allRounds[allRounds.length - 1]?.roundNumber}</span>
              <ChevronDownIcon size={11} />
            </button>
            {openPopover === 'jumper' && (
              <RoundJumperPopover
                rounds={allRounds.map((r) => ({
                  roundId: r.roundId,
                  roundNumber: r.roundNumber,
                  preview: r.preview,
                }))}
                onJump={handleJumpToRound}
                onClose={() => setOpenPopover(null)}
              />
            )}
          </div>
        )}

        <div className="rt-feed" ref={feedRef} onScroll={handleFeedScroll}>
          <div
            className={`rt-feed-inner ${
              room?.settings.viewMode === 'split' ? 'is-split-measure' : ''
            }`}
          >
            {!room ? (
              <div className="rt-empty">
                <span className="rt-spinner is-md" />
                <p>正在连接 Roundtable 服务…</p>
              </div>
            ) : room.messages.length === 0 ? (
              <div className="rt-empty">
                <div className="rt-empty-emblem">
                  <BrandLogo size={52} />
                </div>
                <h2 className="rt-empty-title">三方技术圆桌</h2>
                <div className="rt-empty-seats">
                  <span className="rt-seat-tag is-user">你 · 主持</span>
                  <span className="rt-seat-sep">×</span>
                  <span className="rt-seat-tag is-agy">
                    <SparkleIcon size={11} /> AGY
                  </span>
                  <span className="rt-seat-sep">×</span>
                  <span className="rt-seat-tag is-codex">
                    <TerminalIcon size={11} /> Codex
                  </span>
                </div>
                <p className="rt-empty-desc">
                  默认 <b>并行独立作答</b>（避免观点锚定），上方胶囊可随时切换 AGY 无头模型、Codex 读写权限或开启多轮自动交锋。
                </p>
                <div className="rt-starters">
                  {STARTER_PROMPTS.map((item) => (
                      <button
                        key={item.tag}
                        type="button"
                        className="rt-starter-card"
                        disabled={isCrossProject}
                        onClick={() => handleSend(item.text)}
                      >
                      <span className="rt-starter-tag">{item.tag}</span>
                      <span className="rt-starter-text">{item.text}</span>
                    </button>
                  ))}
                </div>
              </div>
            ) : displayedRounds.length === 0 ? (
              <div className="rt-empty is-compact">
                <p>没有匹配当前搜索条件或角色筛选的发言。</p>
                <button
                  type="button"
                  className="rt-btn-soft"
                  onClick={() => {
                    setSearchQuery('');
                    setSpeakerFilter('all');
                  }}
                >
                  清除筛选
                </button>
              </div>
            ) : (
              <>
                {/* History Windowing Banner for long rooms */}
                {!isFiltering && hiddenRoundsCount > 0 && (
                  <div className="rt-history-banner">
                    <span className="tnum">
                      已折叠更早的 {hiddenRoundsCount} 轮讨论（共 {allRounds.length} 轮）
                    </span>
                    <div className="rt-history-btns">
                      <button
                        type="button"
                        className="rt-btn-soft"
                        onClick={() => setVisibleRoundCount((c) => c + LOAD_MORE_STEP)}
                      >
                        加载前 {Math.min(LOAD_MORE_STEP, hiddenRoundsCount)} 轮
                      </button>
                      <button
                        type="button"
                        className="rt-btn-soft"
                        onClick={() => setVisibleRoundCount(allRounds.length)}
                      >
                        全部展开
                      </button>
                    </div>
                  </div>
                )}

                {/* Split View Sticky Column Headers */}
                {room.settings.viewMode === 'split' && (
                  <div className="rt-split-header">
                    <div className="rt-split-col-head is-agy">
                      <SparkleIcon size={12} />
                      <span>AGY</span>
                      <span className="rt-split-col-sub">{agyDockLabel}</span>
                    </div>
                    <div className="rt-split-col-head is-codex">
                      <TerminalIcon size={12} />
                      <span>Codex</span>
                      <span className="rt-split-col-sub">{codexDockLabel}</span>
                    </div>
                  </div>
                )}

                {displayedRounds.map((r) => {
                  const isHighlighted = highlightedRoundId === r.roundId;
                  if (room.settings.viewMode === 'split') {
                    const headerMsgs = r.messages.filter(
                      (m) => m.speaker === 'user' || m.speaker === 'system',
                    );
                    const agyMsgs = r.messages.filter((m) => m.speaker === 'agy');
                    const codexMsgs = r.messages.filter((m) => m.speaker === 'codex');

                    return (
                      <section
                        className={`rt-round-block ${isHighlighted ? 'is-highlighted' : ''}`}
                        key={r.roundId}
                        data-round-id={r.roundId}
                      >
                        <div className="rt-round-divider">
                          <span className="rt-round-pill tnum">
                            Round #{r.roundNumber}
                            {r.createdAt ? ` · ${formatRoundTime(r.createdAt)}` : ''}
                          </span>
                        </div>
                        {headerMsgs.map((m) => (
                          <MessageCard
                            key={m.id}
                            msg={m}
                            onCopy={handleCopy}
                            onQuote={handleQuote}
                            onStopCodex={handleStopCodex}
                            onOpenLink={handleOpenLink}
                          />
                        ))}
                        {(agyMsgs.length > 0 || codexMsgs.length > 0) && (
                          <div className="rt-split-grid">
                            <div className="rt-split-col">
                              {agyMsgs.length > 0 ? (
                                agyMsgs.map((m) => (
                                  <MessageCard
                                    key={m.id}
                                    msg={m}
                                    onCopy={handleCopy}
                                    onQuote={handleQuote}
                                    onStopCodex={handleStopCodex}
                                    onOpenLink={handleOpenLink}
                                  />
                                ))
                              ) : (
                                <div className="rt-split-empty">本轮未邀请 AGY</div>
                              )}
                            </div>
                            <div className="rt-split-col">
                              {codexMsgs.length > 0 ? (
                                codexMsgs.map((m) => (
                                  <MessageCard
                                    key={m.id}
                                    msg={m}
                                    onCopy={handleCopy}
                                    onQuote={handleQuote}
                                    onStopCodex={handleStopCodex}
                                    onOpenLink={handleOpenLink}
                                  />
                                ))
                              ) : (
                                <div className="rt-split-empty">本轮未邀请 Codex</div>
                              )}
                            </div>
                          </div>
                        )}
                      </section>
                    );
                  }

                  return (
                    <section
                      className={`rt-round-block ${isHighlighted ? 'is-highlighted' : ''}`}
                      key={r.roundId}
                      data-round-id={r.roundId}
                    >
                      <div className="rt-round-divider">
                        <span className="rt-round-pill tnum">
                          Round #{r.roundNumber}
                          {r.createdAt ? ` · ${formatRoundTime(r.createdAt)}` : ''}
                        </span>
                      </div>
                      {r.messages.map((m) => (
                        <MessageCard
                          key={m.id}
                          msg={m}
                          onCopy={handleCopy}
                          onQuote={handleQuote}
                          onStopCodex={handleStopCodex}
                          onOpenLink={handleOpenLink}
                        />
                      ))}
                    </section>
                  );
                })}
              </>
            )}
          </div>
        </div>

        {!stickToBottom && (
          <button type="button" className="rt-scroll-btn" onClick={scrollToBottom}>
            <ArrowDownIcon size={12} />
            <span>回到最新</span>
          </button>
        )}
      </div>

      {/* 6. Live Auto-Relay Progress Bar */}
      {room?.relay &&
        (room.relay.status === 'running' ||
          room.relay.status === 'paused' ||
          room.relay.status === 'done') && (
          <div className={`rt-relay-bar status-${room.relay.status}`}>
            <div className="rt-relay-track">
              <div className="rt-relay-fill" style={{ width: `${relayPct}%` }} />
            </div>
            <div className="rt-relay-body">
              <div className="rt-relay-info">
                {room.relay.status === 'running' ? (
                  <span className="rt-live-dot" />
                ) : (
                  <RelayIcon size={13} />
                )}
                <span className="tnum">
                  {room.relay.status === 'running' ? (
                    <>
                      <b>自动轮流进行中</b> · {room.relay.completedSteps}/{room.relay.totalSteps} 棒 ·{' '}
                      {room.relay.inFlightMessageId
                        ? `${room.relay.nextSpeaker === 'codex' ? 'AGY' : 'Codex'} 发言中`
                        : `下一棒 ${room.relay.nextSpeaker === 'agy' ? 'AGY' : 'Codex'}`}
                      {state?.relayOwnedByOtherClient && !isCrossProject ? ' · 由另一面板驱动' : ''}
                    </>
                  ) : room.relay.status === 'paused' ? (
                    <>
                      <b>自动轮流已暂停</b> · {room.relay.completedSteps}/{room.relay.totalSteps} 棒
                      {room.relay.reason ? ` · ${room.relay.reason}` : ''}
                    </>
                  ) : (
                    <b>{room.relay.reason || `自动轮流已完成（${room.relay.completedSteps} 棒）`}</b>
                  )}
                </span>
              </div>
              <div className="rt-relay-actions">
                {room.relay.status === 'running' &&
                  state?.relayOwnedByOtherClient &&
                  !isCrossProject && (
                    <button
                      type="button"
                      className="rt-btn-soft is-on"
                      onClick={() => handleControlRelay('resume')}
                      title="将自动轮流接力控制权切换到当前面板"
                    >
                      <PlayIcon size={10} /> 在此接管
                    </button>
                  )}
                {room.relay.status === 'running' && !isCrossProject && (
                  <button
                    type="button"
                    className="rt-btn-soft"
                    onClick={() => handleControlRelay('pause')}
                  >
                    <PauseIcon size={10} /> 暂停
                  </button>
                )}
                {room.relay.status === 'paused' && !isCrossProject && (
                  <button
                    type="button"
                    className="rt-btn-soft is-on"
                    onClick={() => handleControlRelay('resume')}
                  >
                    <PlayIcon size={10} /> 继续
                  </button>
                )}
                {!isCrossProject && (
                  <button
                    type="button"
                    className="rt-btn-soft"
                    onClick={() => handleControlRelay('extend')}
                    title="追加 1 轮（+2 棒交替发言）"
                  >
                    +1 轮
                  </button>
                )}
                {(room.relay.status === 'running' || room.relay.status === 'paused') &&
                  !isCrossProject && (
                    <button
                      type="button"
                      className="rt-btn-soft is-danger-ghost"
                      onClick={() => handleControlRelay('stop')}
                    >
                      <StopSquareIcon size={10} /> 结束
                    </button>
                  )}
              </div>
            </div>
          </div>
        )}

      {/* 7. Elevated Floating Composer Dock */}
      <footer className="rt-composer">
        <div className="rt-composer-inner">
          <div className="rt-composer-card">
            {quoted && (
              <div className="rt-quote-bar">
                <span className={`rt-quote-who is-${quoted.speaker}`}>
                  引用 {quoted.speaker === 'agy' ? 'AGY' : quoted.speaker === 'codex' ? 'Codex' : '用户'} · #{quoted.roundNumber}
                </span>
                <span className="rt-quote-text">{quoted.excerpt}</span>
                <button
                  type="button"
                  className="rt-quote-close"
                  onClick={() => setQuoted(null)}
                  title="取消引用"
                >
                  <CloseIcon size={11} />
                </button>
              </div>
            )}

            <textarea
              ref={textareaRef}
              className="rt-textarea"
              rows={1}
              disabled={isCrossProject}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onCompositionStart={() => setIsComposing(true)}
              onCompositionEnd={() => setIsComposing(false)}
              onKeyDown={(e) => {
                if (
                  e.key === 'Enter' &&
                  !e.shiftKey &&
                  !isComposing &&
                  !e.nativeEvent.isComposing
                ) {
                  e.preventDefault();
                  handleSend();
                }
              }}
              placeholder={
                isCrossProject
                  ? '正在只读浏览其他项目的圆桌，请点击上方「回到本项目」后再发言…'
                  : room?.relay?.status === 'running'
                    ? '自动轮流进行中：随时输入并 Enter 插话接管…'
                    : target === 'all'
                      ? (room?.settings.autoRelayRounds || 0) > 0
                        ? `抛出议题，Enter 后自动轮流讨论 ${room?.settings.autoRelayRounds} 轮…`
                        : '抛出议题，Enter 发送给 AGY 与 Codex 并行独立作答…'
                      : target === 'agy'
                        ? '单独追问 AGY…'
                        : '单独追问 Codex…'
              }
            />

            <div className="rt-composer-toolbar">
              <div className="rt-targets" role="radiogroup" aria-label="发言对象">
                <button
                  type="button"
                  disabled={!canMessageAgy}
                  className={`rt-target-btn ${target === 'all' ? 'is-active is-all' : ''}`}
                  onClick={() => setTarget('all')}
                >
                  三方
                </button>
                <button
                  type="button"
                  disabled={!canMessageAgy}
                  className={`rt-target-btn ${target === 'agy' ? 'is-active is-agy' : ''}`}
                  onClick={() => setTarget('agy')}
                >
                  AGY
                </button>
                <button
                  type="button"
                  className={`rt-target-btn ${target === 'codex' ? 'is-active is-codex' : ''}`}
                  onClick={() => setTarget('codex')}
                >
                  Codex
                </button>
              </div>

              <div className="rt-composer-actions">
                {codexRunning && (
                  <button
                    type="button"
                    className="rt-tool-pill is-stop"
                    onClick={() => handleStopCodex()}
                    title="中止正在运行的 Codex"
                  >
                    <StopSquareIcon size={10} />
                    <span>停止</span>
                  </button>
                )}

                <button
                  type="button"
                  className="rt-tool-pill"
                  disabled={
                    isCrossProject || !canCrosstalk || sending || room?.relay?.status === 'running'
                  }
                  onClick={handleCrosstalk}
                  title="让 AGY 与 Codex 并行互相点评彼此上一轮发言"
                >
                  <CrosstalkIcon size={12} />
                  <span>互评</span>
                </button>

                <button
                  type="button"
                  className="rt-tool-pill is-relay"
                  disabled={
                    isCrossProject ||
                    !canMessageAgy ||
                    sending ||
                    room?.relay?.status === 'running' ||
                    (!canCrosstalk && !input.trim())
                  }
                  onClick={handleStartRelay}
                  title="发起多轮自动交替讨论（支持随时暂停、插话或达成共识收尾）"
                >
                  <RelayIcon size={12} />
                  <span className="tnum">轮流·{Math.max(1, room?.settings.autoRelayRounds || 2)}轮</span>
                </button>

                <button
                  type="button"
                  className="rt-send-btn"
                  disabled={isCrossProject || !input.trim() || sending || !room}
                  onClick={() => handleSend()}
                  title="发送 (Enter)"
                >
                  {sending ? <span className="rt-spinner is-light" /> : <SendArrowIcon size={14} />}
                </button>
              </div>
            </div>
          </div>

          {room && (
            <div className="rt-status-foot">
              <button
                type="button"
                className="rt-cwd-btn"
                onClick={() => setDrawerOpen((v) => !v)}
                title={`当前工作目录：${room.cwd}（${room.settings.followWorkspace !== false ? '跟随主会话' : '手动指定'}，点击调整）`}
              >
                <FolderIcon size={11} />
                <span className="rt-cwd-path">{shortenPath(room.cwd)}</span>
                <span className="rt-cwd-mode">
                  {room.settings.followWorkspace !== false ? '跟随主会话' : '手动'}
                </span>
              </button>
              <span className="rt-session-meta tnum">
                {room.codexSessionId
                  ? `Codex 连续 · ${room.codexSessionId.slice(0, 8)}`
                  : 'Codex 新会话'}
                {state?.codexVersion ? ` · ${state.codexVersion}` : ''}
              </span>
            </div>
          )}
        </div>
      </footer>

      {/* Markdown Export Modal */}
      {exportModalText !== null && (
        <div className="rt-modal-backdrop" onClick={() => setExportModalText(null)}>
          <div className="rt-modal" onClick={(e) => e.stopPropagation()}>
            <div className="rt-modal-head">
              <span className="rt-modal-title">圆桌会议 Markdown 纪要</span>
              <div className="rt-modal-actions">
                <button
                  type="button"
                  className={`rt-btn-soft ${exportCopied ? 'is-on' : ''}`}
                  onClick={() => {
                    handleCopy(exportModalText);
                    setExportCopied(true);
                    setTimeout(() => setExportCopied(false), 1600);
                  }}
                >
                  {exportCopied ? <CheckIcon size={12} /> : <CopyIcon size={12} />}
                  <span>{exportCopied ? '已复制' : '复制全文'}</span>
                </button>
                <button
                  type="button"
                  className="rt-icon-btn"
                  onClick={() => setExportModalText(null)}
                  aria-label="关闭"
                >
                  <CloseIcon size={13} />
                </button>
              </div>
            </div>
            <div className="rt-modal-body">
              <pre className="rt-modal-pre">{exportModalText}</pre>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
