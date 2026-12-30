import React, { useMemo, useState } from 'react';
import type { RoundtableMessage } from '../shared/types';
import {
  CheckIcon,
  CopyIcon,
  HeadlessIcon,
  LockIcon,
  EditPenIcon,
  QuoteIcon,
  RelayIcon,
  ShieldAlertIcon,
  SparkleIcon,
  StopSquareIcon,
  TerminalIcon,
  UserIcon,
} from './icons';
import { renderMarkdown } from './markdown';

export function formatShortModel(raw?: string): string {
  if (!raw) return '';
  if (raw === 'codex-default') return 'Codex 默认';
  return raw
    .replace(/^gemini-4-neon-/i, 'Neon · ')
    .replace(/^gemini-4-carbon-/i, 'Carbon · ')
    .replace(/^gemini-helium-(?:tiered-)?/i, 'Helium · ')
    .replace(/^gemini-4-hydrogen-(?:tiered-)?/i, 'Hydrogen · ')
    .replace(/^gemini-4-neon$/i, 'Gemini Neon')
    .replace(/^gemini-4-carbon$/i, 'Gemini Carbon')
    .replace(/^gemini-helium$/i, 'Gemini Helium')
    .replace(/^gemini-4-hydrogen$/i, 'Gemini Hydrogen')
    .replace(/\b(low|medium|high|xhigh)\b/gi, (m) => {
      const l = m.toLowerCase();
      if (l === 'xhigh') return 'XHigh';
      return l[0].toUpperCase() + l.slice(1);
    });
}

function formatDuration(ms?: number): string {
  if (!ms || ms < 100) return '';
  if (ms < 1000) return `${ms}ms`;
  const sec = ms / 1000;
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const m = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  return `${m}m ${rem}s`;
}

function formatTime(iso?: string): string {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleTimeString('zh-CN', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  } catch {
    return '';
  }
}

function formatTokens(usage?: RoundtableMessage['usage']): string {
  if (!usage) return '';
  const parts: string[] = [];
  if (typeof usage.inputTokens === 'number') {
    parts.push(`${usage.inputTokens >= 1000 ? `${(usage.inputTokens / 1000).toFixed(1)}k` : usage.inputTokens} in`);
  }
  if (typeof usage.outputTokens === 'number') {
    parts.push(`${usage.outputTokens >= 1000 ? `${(usage.outputTokens / 1000).toFixed(1)}k` : usage.outputTokens} out`);
  }
  return parts.join(' · ');
}

export interface MessageCardProps {
  msg: RoundtableMessage;
  onCopy: (text: string) => void;
  onQuote?: (msg: RoundtableMessage) => void;
  onStopCodex: (messageId: string) => void;
  onOpenLink: (url: string) => void;
  compact?: boolean;
}

export const MessageCard: React.FC<MessageCardProps> = React.memo(
  ({ msg, onCopy, onQuote, onStopCodex, onOpenLink, compact }) => {
    const [copied, setCopied] = useState(false);

    const cleanContent = useMemo(
      () => (msg.content ? msg.content.replace(/\s*\[CONSENSUS\]\s*/gi, '\n').trim() : ''),
      [msg.content],
    );
    const html = useMemo(() => renderMarkdown(cleanContent), [cleanContent]);

    const handleCopy = () => {
      onCopy(cleanContent || msg.content);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    };

    const handleContentClick = (e: React.MouseEvent<HTMLDivElement>) => {
      const target = e.target as HTMLElement | null;
      const copyBtn = target?.closest('button[data-copy-code]') as HTMLButtonElement | null;
      if (copyBtn) {
        e.preventDefault();
        const encoded = copyBtn.getAttribute('data-copy-code');
        if (encoded) {
          try {
            onCopy(decodeURIComponent(encoded));
            const orig = copyBtn.textContent;
            copyBtn.textContent = '已复制';
            copyBtn.classList.add('is-copied');
            setTimeout(() => {
              copyBtn.textContent = orig || '复制';
              copyBtn.classList.remove('is-copied');
            }, 1400);
          } catch {
            // ignore
          }
        }
        return;
      }

      const anchor = target?.closest('a[data-external-link]') as HTMLAnchorElement | null;
      if (anchor) {
        e.preventDefault();
        const url = anchor.getAttribute('data-external-link');
        if (url) onOpenLink(url);
      }
    };

    if (msg.speaker === 'system') {
      const cleaned = msg.content.replace(/^[🔄✅⏹⚔️⚡]\s*/u, '');
      return (
        <div className={`rt-event-line ${msg.kind === 'relay' ? 'is-relay' : ''}`}>
          <span className="rt-event-dot" />
          <span>{cleaned}</span>
        </div>
      );
    }

    const isLive = msg.status === 'pending' || msg.status === 'streaming';
    const speakerLabel = msg.speaker === 'user' ? '你' : msg.speaker === 'agy' ? 'AGY' : 'Codex';

    const sandboxBadgeClass =
      msg.sandbox === 'danger-full-access'
        ? 'rt-chip is-danger'
        : msg.sandbox === 'workspace-write'
          ? 'rt-chip is-warn'
          : 'rt-chip';

    const sandboxShort =
      msg.sandbox === 'danger-full-access'
        ? '完全权限'
        : msg.sandbox === 'workspace-write'
          ? '可写'
          : '只读';

    return (
      <article className={`rt-card speaker-${msg.speaker} ${isLive ? 'is-live' : ''}`}>
        <header className="rt-card-head">
          <div className="rt-card-identity">
            <span className={`rt-avatar is-${msg.speaker}`}>
              {msg.speaker === 'user' ? (
                <UserIcon size={13} />
              ) : msg.speaker === 'agy' ? (
                <SparkleIcon size={13} />
              ) : (
                <TerminalIcon size={13} />
              )}
            </span>

            <span className="rt-speaker">{speakerLabel}</span>

            {msg.speaker === 'user' && msg.target && (
              <span className="rt-chip is-user">
                {msg.target === 'all' ? '三方' : msg.target === 'agy' ? '@AGY' : '@Codex'}
              </span>
            )}

            {msg.model && (
              <span className="rt-chip" title={msg.model}>
                {formatShortModel(msg.model)}
              </span>
            )}

            {msg.speaker === 'agy' && msg.headlessConversationId && (
              <span
                className="rt-chip is-agy"
                title={`无头后台会话：${msg.headlessConversationId}`}
              >
                <HeadlessIcon size={11} />
                无头
              </span>
            )}

            {msg.reasoningEffort && (
              <span className="rt-chip">{msg.reasoningEffort.toUpperCase()}</span>
            )}

            {msg.sandbox && (
              <span className={sandboxBadgeClass} title={`Codex 沙箱：${msg.sandbox}`}>
                {msg.sandbox === 'danger-full-access' ? (
                  <ShieldAlertIcon size={10} />
                ) : msg.sandbox === 'workspace-write' ? (
                  <EditPenIcon size={10} />
                ) : (
                  <LockIcon size={10} />
                )}
                {sandboxShort}
              </span>
            )}

            {msg.relayStep && msg.relayTotalSteps && (
              <span className="rt-chip is-relay tnum">
                <RelayIcon size={10} />
                {msg.relayStep}/{msg.relayTotalSteps}
              </span>
            )}

            {msg.consensusReached && (
              <span className="rt-chip is-success">
                <CheckIcon size={10} />
                已达共识
              </span>
            )}

            {isLive && (
              <span className={`rt-chip is-live-${msg.speaker}`}>
                <span className="rt-live-dot" />
                {msg.status === 'pending' ? '等待中' : '思考中'}
              </span>
            )}
            {msg.status === 'error' && <span className="rt-chip is-danger">异常</span>}
            {msg.status === 'cancelled' && <span className="rt-chip">已中止</span>}
          </div>

          <div className="rt-card-actions">
            {msg.speaker === 'codex' && isLive && (
              <button
                type="button"
                className="rt-act-btn is-stop"
                onClick={() => onStopCodex(msg.id)}
                title="中止此次 Codex 执行"
              >
                <StopSquareIcon size={11} />
                <span>停止</span>
              </button>
            )}
            {msg.content && onQuote && msg.speaker !== 'user' && (
              <button
                type="button"
                className="rt-act-btn"
                onClick={() => onQuote(msg)}
                title="引用此条发言并追问"
              >
                <QuoteIcon size={12} />
                <span>引用</span>
              </button>
            )}
            {msg.content && (
              <button
                type="button"
                className={`rt-act-btn ${copied ? 'is-copied' : ''}`}
                onClick={handleCopy}
                title="复制 Markdown 原文"
              >
                {copied ? <CheckIcon size={12} /> : <CopyIcon size={12} />}
                <span>{copied ? '已复制' : '复制'}</span>
              </button>
            )}
          </div>
        </header>

        {/* Live / Collapsible Tool & Reasoning Steps */}
        {(msg.speaker === 'codex' || msg.speaker === 'agy') &&
          msg.activities &&
          msg.activities.length > 0 &&
          (isLive ? (
            <div className="rt-steps-box">
              {msg.activities.slice(-5).map((act) => (
                <div className={`rt-step-line is-${act.status}`} key={act.id}>
                  <span className="rt-step-icon">
                    {act.status === 'running' ? (
                      <span className="rt-spinner" />
                    ) : act.status === 'error' ? (
                      '×'
                    ) : (
                      <CheckIcon size={10} />
                    )}
                  </span>
                  <span className="rt-step-text">{act.label}</span>
                </div>
              ))}
            </div>
          ) : (
            <details className="rt-trace-details">
              <summary>
                执行过程 · {msg.activities.length} 步
              </summary>
              <div className="rt-steps-box">
                {msg.activities.map((act) => (
                  <div className={`rt-step-line is-${act.status}`} key={act.id}>
                    <span className="rt-step-icon">
                      {act.status === 'error' ? '×' : <CheckIcon size={10} />}
                    </span>
                    <span className="rt-step-text">{act.label}</span>
                  </div>
                ))}
              </div>
            </details>
          ))}

        {/* Collapsible Reasoning Summary */}
        {msg.reasoning && (
          <details className="rt-trace-details">
            <summary>思考过程</summary>
            <div className="rt-reasoning-box">{msg.reasoning}</div>
          </details>
        )}

        {/* Main Content Body */}
        {cleanContent ? (
          <div
            className="rt-md"
            onClick={handleContentClick}
            dangerouslySetInnerHTML={{ __html: html }}
          />
        ) : isLive ? (
          <div className="rt-thinking-placeholder">
            <span className="rt-spinner is-md" />
            <span>
              {msg.speaker === 'agy'
                ? msg.headlessConversationId
                  ? 'AGY 正在无头后台独立思考（不干扰主会话）…'
                  : 'AGY 正在分析并准备发言…'
                : 'Codex 正在查阅上下文并生成发言…'}
            </span>
          </div>
        ) : null}

        {msg.error && <div className="rt-error-block">{msg.error}</div>}

        {!compact && (msg.completedAt || msg.createdAt || msg.durationMs || msg.usage) && (
          <footer className="rt-card-foot tnum">
            <span>{formatTime(msg.completedAt || msg.createdAt)}</span>
            {formatDuration(msg.durationMs) && <span>· {formatDuration(msg.durationMs)}</span>}
            {formatTokens(msg.usage) && <span>· {formatTokens(msg.usage)}</span>}
          </footer>
        )}
      </article>
    );
  },
);
