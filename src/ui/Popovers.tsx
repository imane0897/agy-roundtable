import React, { useEffect, useRef, useState } from 'react';
import type {
  AgyModelOption,
  AgyReasoningEffort,
  AgySessionMode,
  CodexModelOption,
  CodexReasoningEffort,
  CodexSandboxMode,
  ReplyMode,
  RoomSummary,
  RoundtableRoom,
} from '../shared/types';
import {
  BoltIcon,
  ChatBubbleIcon,
  CheckIcon,
  EditPenIcon,
  HeadlessIcon,
  LockIcon,
  PlusIcon,
  RelayIcon,
  ShieldAlertIcon,
  SparkleIcon,
  TerminalIcon,
} from './icons';
import { formatShortModel } from './MessageCard';

const EFFORT_LEVELS: Array<{ value: AgyReasoningEffort; label: string }> = [
  { value: '', label: '默认' },
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Med' },
  { value: 'high', label: 'High' },
  { value: 'xhigh', label: 'XHigh' },
];

const SANDBOX_CARDS: Array<{
  value: CodexSandboxMode;
  title: string;
  desc: string;
  tone: 'safe' | 'warn' | 'danger';
}> = [
  { value: 'read-only', title: '只读', desc: '仅读代码与命令，防并发冲突', tone: 'safe' },
  { value: 'workspace-write', title: '工作区可写', desc: '允许修改当前项目文件', tone: 'warn' },
  { value: 'danger-full-access', title: '完全权限', desc: '解除沙箱限制，谨慎开启', tone: 'danger' },
];

const REPLY_MODE_CARDS: Array<{ value: ReplyMode; title: string; desc: string }> = [
  { value: 'parallel', title: '并行独立', desc: 'AGY 与 Codex 同时独立作答，避免互相锚定' },
  { value: 'agy_first', title: '轮流 · AGY 先答', desc: 'AGY 先发言，Codex 看完回应并自动交替' },
  { value: 'codex_first', title: '轮流 · Codex 先答', desc: 'Codex 先发言，AGY 看完回应并自动交替' },
];

const AUTO_RELAY_CHIPS: Array<{ value: number; label: string }> = [
  { value: 0, label: '单轮停' },
  { value: 1, label: '1 轮' },
  { value: 2, label: '2 轮' },
  { value: 3, label: '3 轮' },
  { value: 5, label: '5 轮' },
];

function useDismiss(ref: React.RefObject<HTMLElement | null>, onClose: () => void) {
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [ref, onClose]);
}

/* ==================== Room Switcher Popover ==================== */
interface RoomPopoverProps {
  rooms: RoomSummary[];
  activeRoomId: string;
  scopeWorkspace?: string;
  includeAllProjects?: boolean;
  otherProjectsRoomCount?: number;
  onToggleAllProjects?: () => void;
  onSelect: (roomId: string) => void;
  onCreate: () => void;
  onClose: () => void;
}

function normalizeWsSimple(p?: string): string {
  return (p || '').trim().replace(/\/+$/, '');
}

export const RoomPopover: React.FC<RoomPopoverProps> = ({
  rooms,
  activeRoomId,
  scopeWorkspace,
  includeAllProjects,
  otherProjectsRoomCount = 0,
  onToggleAllProjects,
  onSelect,
  onCreate,
  onClose,
}) => {
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(ref, onClose);

  const normScope = normalizeWsSimple(scopeWorkspace);
  const scopeFolder = normScope ? normScope.split('/').filter(Boolean).pop() || normScope : '';
  const showFooterToggle = Boolean(onToggleAllProjects && (otherProjectsRoomCount > 0 || includeAllProjects));

  return (
    <div className="rt-popover rt-popover-rooms" ref={ref}>
      <div className="rt-pop-head">
        <span className="rt-pop-head-title">
          <span>圆桌房间</span>
          {scopeFolder && !includeAllProjects && (
            <span className="rt-pop-scope" title={scopeWorkspace}>
              {scopeFolder}
            </span>
          )}
        </span>
        <button
          type="button"
          className="rt-pop-link"
          onClick={() => {
            onCreate();
            onClose();
          }}
        >
          <PlusIcon size={12} /> 新建房间
        </button>
      </div>
      <div className="rt-pop-list">
        {rooms.map((r) => {
          const isActive = r.id === activeRoomId;
          const roomWs = normalizeWsSimple(r.projectPath || r.cwd);
          const folder = roomWs.split('/').filter(Boolean).pop() || r.cwd;
          const isOtherProject = Boolean(normScope && roomWs && roomWs !== normScope);
          return (
            <button
              key={r.id}
              type="button"
              className={`rt-pop-room ${isActive ? 'is-active' : ''} ${isOtherProject ? 'is-other' : ''}`}
              onClick={() => {
                onSelect(r.id);
                onClose();
              }}
            >
              <div className="rt-pop-room-main">
                <span className="rt-pop-room-title">
                  {r.hasRunning && <span className="rt-live-dot" />}
                  <span className="rt-pop-room-name-text">{r.title}</span>
                  {isOtherProject && <span className="rt-pop-room-badge">其他项目</span>}
                </span>
                <span className="rt-pop-room-sub tnum">
                  {folder} · {r.messageCount} 条发言
                </span>
              </div>
              {isActive && <CheckIcon size={13} className="rt-pop-check" />}
            </button>
          );
        })}
      </div>
      {showFooterToggle && (
        <div className="rt-pop-foot">
          <button
            type="button"
            className="rt-pop-foot-btn"
            onClick={() => onToggleAllProjects?.()}
          >
            {includeAllProjects
              ? '仅显示当前项目房间'
              : `显示其他项目房间 (${otherProjectsRoomCount})`}
          </button>
        </div>
      )}
    </div>
  );
};

/* ==================== AGY Config Popover ==================== */
interface AgyPopoverProps {
  room: RoundtableRoom;
  agyModels: AgyModelOption[];
  onUpdate: (patch: Record<string, unknown>) => void;
  onClose: () => void;
}

export const AgyPopover: React.FC<AgyPopoverProps> = ({ room, agyModels, onUpdate, onClose }) => {
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(ref, onClose);

  const isHeadless = room.settings.agySessionMode !== 'main';
  const currentModel = room.settings.agyModel || '';
  const currentEffort = room.settings.agyReasoningEffort || '';
  const [customSlug, setCustomSlug] = useState(
    currentModel && !agyModels.some((m) => m.id === currentModel) ? currentModel : '',
  );
  const [showCustom, setShowCustom] = useState(
    Boolean(currentModel && !agyModels.some((m) => m.id === currentModel)),
  );

  const selectedMeta = agyModels.find((m) => m.id === currentModel);

  const handleSelectModel = (modelId: string) => {
    setShowCustom(false);
    const meta = agyModels.find((m) => m.id === modelId);
    const patch: Record<string, unknown> = { agyModel: modelId };
    if (meta && currentEffort && !meta.supportedEfforts.includes(currentEffort)) {
      patch.agyReasoningEffort = meta.defaultEffort;
    }
    onUpdate(patch);
  };

  return (
    <div className="rt-popover rt-popover-config" ref={ref}>
      <div className="rt-pop-head">
        <span className="rt-pop-title is-agy">
          <SparkleIcon size={13} /> AGY 配置
        </span>
        <span className="rt-pop-hint">
          {isHeadless ? '后台独立运行 · 自动归档' : '直接插入左侧主对话'}
        </span>
      </div>

      {/* Session Mode */}
      <div className="rt-pop-section">
        <div className="rt-pop-label">会话模式</div>
        <div className="rt-seg-row">
          <button
            type="button"
            className={`rt-seg-choice ${isHeadless ? 'is-active is-agy' : ''}`}
            onClick={() => onUpdate({ agySessionMode: 'headless' as AgySessionMode })}
          >
            <HeadlessIcon size={12} /> 无头后台
          </button>
          <button
            type="button"
            className={`rt-seg-choice ${!isHeadless ? 'is-active is-agy' : ''}`}
            onClick={() => onUpdate({ agySessionMode: 'main' as AgySessionMode })}
          >
            <ChatBubbleIcon size={12} /> 左侧主会话
          </button>
        </div>
      </div>

      {isHeadless ? (
        <>
          {/* Model */}
          <div className="rt-pop-section">
            <div className="rt-pop-label">模型选择</div>
            <div className="rt-model-grid">
              <button
                type="button"
                className={`rt-model-btn ${currentModel === '' ? 'is-active is-agy' : ''}`}
                onClick={() => handleSelectModel('')}
              >
                <span className="rt-model-name">跟随主会话</span>
                <span className="rt-model-sub">{formatShortModel(room.agyModel) || '自动同步'}</span>
              </button>
              {agyModels.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  className={`rt-model-btn ${currentModel === m.id ? 'is-active is-agy' : ''}`}
                  onClick={() => handleSelectModel(m.id)}
                >
                  <span className="rt-model-name">{m.displayName}</span>
                  <span className="rt-model-sub">
                    {m.supportedEfforts.includes('xhigh') ? '含 XHigh' : '至 High'}
                  </span>
                </button>
              ))}
              <button
                type="button"
                className={`rt-model-btn ${showCustom ? 'is-active is-agy' : ''}`}
                onClick={() => setShowCustom((v) => !v)}
              >
                <span className="rt-model-name">自定义模型…</span>
                <span className="rt-model-sub">手动输入 slug</span>
              </button>
            </div>
            {showCustom && (
              <div className="rt-inline-input-row">
                <input
                  className="rt-input"
                  value={customSlug}
                  onChange={(e) => setCustomSlug(e.target.value)}
                  placeholder="如 gemini-4-neon-xhigh / pro / flash"
                />
                <button
                  type="button"
                  className="rt-btn-soft"
                  onClick={() => onUpdate({ agyModel: customSlug.trim() })}
                >
                  应用
                </button>
              </div>
            )}
          </div>

          {/* Thinking Effort */}
          <div className="rt-pop-section">
            <div className="rt-pop-label">思考强度</div>
            <div className="rt-seg-row">
              {EFFORT_LEVELS.map((lvl) => {
                const unsupported =
                  Boolean(lvl.value) &&
                  Boolean(selectedMeta) &&
                  !selectedMeta!.supportedEfforts.includes(lvl.value as Exclude<AgyReasoningEffort, ''>);
                return (
                  <button
                    key={lvl.value || 'default'}
                    type="button"
                    disabled={unsupported}
                    className={`rt-seg-choice ${currentEffort === lvl.value ? 'is-active is-agy' : ''}`}
                    onClick={() => onUpdate({ agyReasoningEffort: lvl.value })}
                    title={unsupported ? `${selectedMeta?.displayName} 不支持 ${lvl.label}` : undefined}
                  >
                    {lvl.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Main context toggle */}
          <div className="rt-pop-section rt-pop-row-between">
            <div>
              <div className="rt-pop-label" style={{ marginBottom: 1 }}>
                参考主会话背景（只读）
              </div>
              <div className="rt-pop-micro">让无头 AGY 了解主对话进展，绝不往主对话写入</div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={room.settings.syncMainContext !== false}
              className={`rt-switch ${room.settings.syncMainContext !== false ? 'is-on' : ''}`}
              onClick={() => onUpdate({ syncMainContext: room.settings.syncMainContext === false })}
            >
              <span className="rt-switch-thumb" />
            </button>
          </div>
        </>
      ) : (
        <div className="rt-pop-note">
          当前使用左侧主会话模型（<b>{formatShortModel(room.agyModel) || '自动'}</b>）。切回「无头后台」即可独立指定模型与思考强度并保持主对话整洁。
        </div>
      )}
    </div>
  );
};

/* ==================== Codex Config Popover ==================== */
interface CodexPopoverProps {
  room: RoundtableRoom;
  codexModels: CodexModelOption[];
  codexDefaultModel?: string;
  onUpdate: (patch: Record<string, unknown>) => void;
  onResetSession: () => void;
  onClose: () => void;
}

export const CodexPopover: React.FC<CodexPopoverProps> = ({
  room,
  codexModels,
  codexDefaultModel,
  onUpdate,
  onResetSession,
  onClose,
}) => {
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(ref, onClose);

  const currentModel = room.settings.codexModel || '';
  const currentEffort = room.settings.codexReasoningEffort || '';
  const currentSandbox = room.settings.codexSandbox || 'read-only';
  const [customSlug, setCustomSlug] = useState(
    currentModel && !codexModels.some((m) => m.slug === currentModel) ? currentModel : '',
  );
  const [showCustom, setShowCustom] = useState(
    Boolean(currentModel && !codexModels.some((m) => m.slug === currentModel)),
  );

  return (
    <div className="rt-popover rt-popover-config" ref={ref}>
      <div className="rt-pop-head">
        <span className="rt-pop-title is-codex">
          <TerminalIcon size={13} /> Codex CLI 配置
        </span>
        {room.codexSessionId && (
          <button
            type="button"
            className="rt-pop-link"
            onClick={() => {
              onResetSession();
              onClose();
            }}
            title="清除当前 Codex 连续会话，下轮重新开始记忆"
          >
            重置记忆
          </button>
        )}
      </div>

      {/* Codex Model */}
      <div className="rt-pop-section">
        <div className="rt-pop-label">模型选择</div>
        <div className="rt-model-list-scroll">
          <button
            type="button"
            className={`rt-model-row ${currentModel === '' ? 'is-active is-codex' : ''}`}
            onClick={() => {
              setShowCustom(false);
              onUpdate({ codexModel: '' });
            }}
          >
            <span>默认 ({codexDefaultModel || 'config.toml'})</span>
            {currentModel === '' && <CheckIcon size={12} />}
          </button>
          {codexModels.map((m) => (
            <button
              key={m.slug}
              type="button"
              className={`rt-model-row ${currentModel === m.slug ? 'is-active is-codex' : ''}`}
              onClick={() => {
                setShowCustom(false);
                onUpdate({ codexModel: m.slug });
              }}
            >
              <span>{m.displayName}</span>
              {currentModel === m.slug && <CheckIcon size={12} />}
            </button>
          ))}
          <button
            type="button"
            className={`rt-model-row ${showCustom ? 'is-active is-codex' : ''}`}
            onClick={() => setShowCustom((v) => !v)}
          >
            <span>自定义模型 slug…</span>
          </button>
        </div>
        {showCustom && (
          <div className="rt-inline-input-row">
            <input
              className="rt-input"
              value={customSlug}
              onChange={(e) => setCustomSlug(e.target.value)}
              placeholder="如 gpt-5.4 / o3"
            />
            <button
              type="button"
              className="rt-btn-soft"
              onClick={() => onUpdate({ codexModel: customSlug.trim() })}
            >
              应用
            </button>
          </div>
        )}
      </div>

      {/* Reasoning Effort */}
      <div className="rt-pop-section">
        <div className="rt-pop-label">推理强度</div>
        <div className="rt-seg-row">
          {EFFORT_LEVELS.map((lvl) => (
            <button
              key={lvl.value || 'default'}
              type="button"
              className={`rt-seg-choice ${currentEffort === lvl.value ? 'is-active is-codex' : ''}`}
              onClick={() => onUpdate({ codexReasoningEffort: lvl.value as CodexReasoningEffort })}
            >
              {lvl.label}
            </button>
          ))}
        </div>
      </div>

      {/* Sandbox Permissions */}
      <div className="rt-pop-section">
        <div className="rt-pop-label">读写权限沙箱</div>
        <div className="rt-sandbox-grid">
          {SANDBOX_CARDS.map((card) => {
            const active = currentSandbox === card.value;
            return (
              <button
                key={card.value}
                type="button"
                className={`rt-sandbox-card tone-${card.tone} ${active ? 'is-active' : ''}`}
                onClick={() => onUpdate({ codexSandbox: card.value })}
              >
                <div className="rt-sandbox-card-top">
                  {card.tone === 'safe' ? (
                    <LockIcon size={12} />
                  ) : card.tone === 'warn' ? (
                    <EditPenIcon size={12} />
                  ) : (
                    <ShieldAlertIcon size={12} />
                  )}
                  <span>{card.title}</span>
                </div>
                <span className="rt-sandbox-desc">{card.desc}</span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
};

/* ==================== Flow / Auto-Relay Config Popover ==================== */
interface FlowPopoverProps {
  room: RoundtableRoom;
  onUpdate: (patch: Record<string, unknown>) => void;
  onClose: () => void;
}

export const FlowPopover: React.FC<FlowPopoverProps> = ({ room, onUpdate, onClose }) => {
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(ref, onClose);

  const replyMode = room.settings.replyMode || 'parallel';
  const autoRelayRounds = room.settings.autoRelayRounds || 0;

  return (
    <div className="rt-popover rt-popover-config" ref={ref}>
      <div className="rt-pop-head">
        <span className="rt-pop-title is-host">
          {replyMode === 'parallel' ? <BoltIcon size={13} /> : <RelayIcon size={13} />} 协作与自动轮流
        </span>
      </div>

      <div className="rt-pop-section">
        <div className="rt-pop-label">首轮发言顺序</div>
        <div className="rt-mode-stack">
          {REPLY_MODE_CARDS.map((card) => {
            const active = replyMode === card.value;
            return (
              <button
                key={card.value}
                type="button"
                className={`rt-mode-card ${active ? 'is-active' : ''}`}
                onClick={() => {
                  if (
                    (card.value === 'agy_first' || card.value === 'codex_first') &&
                    autoRelayRounds === 0
                  ) {
                    onUpdate({ replyMode: card.value, autoRelayRounds: 2 });
                  } else {
                    onUpdate({ replyMode: card.value });
                  }
                }}
              >
                <div className="rt-mode-card-title">
                  <span>{card.title}</span>
                  {active && <CheckIcon size={12} />}
                </div>
                <div className="rt-mode-card-desc">{card.desc}</div>
              </button>
            );
          })}
        </div>
      </div>

      <div className="rt-pop-section">
        <div className="rt-pop-label">自动轮流接力轮数</div>
        <div className="rt-seg-row">
          {AUTO_RELAY_CHIPS.map((c) => (
            <button
              key={c.value}
              type="button"
              className={`rt-seg-choice ${autoRelayRounds === c.value ? 'is-active is-host' : ''}`}
              onClick={() => onUpdate({ autoRelayRounds: c.value })}
            >
              {c.label}
            </button>
          ))}
        </div>
        <div className="rt-pop-micro" style={{ marginTop: 5 }}>
          设为 1~5 轮后，双方会自动交替交锋，支持随时暂停、插话或在达成共识后提前收尾。
        </div>
      </div>
    </div>
  );
};

/* ==================== Round Jump Navigator Popover ==================== */
interface RoundJumpItem {
  roundId: string;
  roundNumber: number;
  preview: string;
}

interface RoundJumperProps {
  rounds: RoundJumpItem[];
  onJump: (roundId: string) => void;
  onClose: () => void;
}

export const RoundJumperPopover: React.FC<RoundJumperProps> = ({ rounds, onJump, onClose }) => {
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(ref, onClose);

  const reversed = [...rounds].reverse().slice(0, 40);

  return (
    <div className="rt-popover rt-popover-jumper" ref={ref}>
      <div className="rt-pop-head">
        <span>快速跳转轮次</span>
        <span className="rt-pop-hint tnum">共 {rounds.length} 轮</span>
      </div>
      <div className="rt-pop-list">
        {reversed.map((item) => (
          <button
            key={item.roundId}
            type="button"
            className="rt-jump-row"
            onClick={() => {
              onJump(item.roundId);
              onClose();
            }}
          >
            <span className="rt-jump-num tnum">#{item.roundNumber}</span>
            <span className="rt-jump-text">{item.preview || '自动轮流 / 互评'}</span>
          </button>
        ))}
      </div>
    </div>
  );
};
