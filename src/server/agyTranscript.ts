import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ActivityItem, TokenUsage } from '../shared/types.js';

interface TranscriptStep {
  step_index?: number;
  source?: string;
  type?: string;
  status?: string;
  model?: string;
  content?: string;
  thinking?: string;
  input_tokens?: number;
  cache_read_tokens?: number;
  output_tokens?: number;
  truncated_fields?: string[];
  tool_calls?: Array<{
    name?: string;
    args?: Record<string, unknown>;
  }>;
}

function getAppDataDir(): string {
  const raw = process.env.ANTIGRAVITY_APP_DATA_DIR || path.join(os.homedir(), '.gemini', 'antigravity');
  return raw.startsWith('~') ? path.join(os.homedir(), raw.slice(1)) : raw;
}

export function resolveTranscriptPath(conversationId: string): string {
  const safe = conversationId.replace(/[^a-zA-Z0-9_.-]/g, '');
  return path.join(getAppDataDir(), 'brain', safe, '.system_generated', 'logs', 'transcript.jsonl');
}

function stripXmlNoise(raw: string): string {
  return raw
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/g, '')
    .replace(/<\/?USER_REQUEST>/g, '')
    .replace(/<SYSTEM_MESSAGE>[\s\S]*?<\/SYSTEM_MESSAGE>/g, '')
    .trim();
}

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars - 1)}…`;
}

function readJsonlTail(filePath: string, maxBytes = 256_000): TranscriptStep[] {
  if (!filePath || !fs.existsSync(filePath)) return [];
  try {
    const stat = fs.statSync(filePath);
    let raw: string;
    if (stat.size <= maxBytes) {
      raw = fs.readFileSync(filePath, 'utf8');
    } else {
      const fd = fs.openSync(filePath, 'r');
      try {
        const buf = Buffer.alloc(maxBytes);
        fs.readSync(fd, buf, 0, maxBytes, stat.size - maxBytes);
        raw = buf.toString('utf8');
        const firstNewline = raw.indexOf('\n');
        if (firstNewline >= 0) raw = raw.slice(firstNewline + 1);
      } finally {
        fs.closeSync(fd);
      }
    }
    const steps: TranscriptStep[] = [];
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('{')) continue;
      try {
        steps.push(JSON.parse(trimmed) as TranscriptStep);
      } catch {
        // ignore partial/malformed line
      }
    }
    return steps;
  } catch {
    return [];
  }
}

function readFullStepContent(transcriptPath: string, stepIndex: number): string | undefined {
  const fullPath = path.join(path.dirname(transcriptPath), 'transcript_full.jsonl');
  if (!fs.existsSync(fullPath)) return undefined;
  try {
    const raw = fs.readFileSync(fullPath, 'utf8');
    const needle1 = `"step_index":${stepIndex}`;
    const needle2 = `"step_index": ${stepIndex}`;
    for (const line of raw.split(/\r?\n/)) {
      if (!line.includes(needle1) && !line.includes(needle2)) continue;
      try {
        const parsed = JSON.parse(line) as TranscriptStep;
        if (parsed.step_index === stepIndex && typeof parsed.content === 'string') {
          return parsed.content;
        }
      } catch {
        // continue
      }
    }
  } catch {
    // ignore
  }
  return undefined;
}

function formatToolActivity(
  stepIdx: number,
  tcIdx: number,
  tc: { name?: string; args?: Record<string, unknown> },
  isRunning: boolean,
): ActivityItem {
  const name = String(tc.name || 'tool');
  const args = tc.args || {};

  const unwrap = (v: unknown): string => {
    if (typeof v !== 'string') return '';
    // Compact transcript often JSON-stringifies arg values inside strings
    const trimmed = v.trim();
    if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (typeof parsed === 'string') return parsed;
      } catch {
        // fall through
      }
    }
    return trimmed;
  };

  let kind: ActivityItem['kind'] = 'mcp_tool';
  let label = `调用 ${name}`;

  if (name === 'run_command') {
    kind = 'command';
    const summary = unwrap(args.toolSummary) || unwrap(args.CommandLine);
    label = summary ? `$ ${truncateText(summary, 84)}` : '$ 执行命令';
  } else if (name === 'read_file' || name === 'view_file') {
    kind = 'status';
    const p = unwrap(args.Path || args.AbsolutePath);
    label = p ? `读取 ${path.basename(p)}` : '读取文件';
  } else if (name === 'edit_file' || name === 'write_file') {
    kind = 'file_change';
    const p = unwrap(args.Path || args.TargetFile);
    label = p ? `编辑 ${path.basename(p)}` : '编辑文件';
  } else if (name === 'search_web') {
    kind = 'web_search';
    const q = unwrap(args.query);
    label = q ? `搜索：${truncateText(q, 80)}` : '联网搜索';
  } else if (name === 'call_mcp_tool') {
    kind = 'mcp_tool';
    const toolName = unwrap(args.ToolName);
    label = toolName ? `MCP：${toolName}` : '调用 MCP 工具';
  } else if (name === 'update_focus') {
    kind = 'status';
    const f = unwrap(args.focus);
    label = f ? truncateText(f, 84) : '更新进度';
  }

  return {
    id: `agy_s${stepIdx}_t${tcIdx}`,
    kind,
    label,
    status: isRunning ? 'running' : 'done',
  };
}

export interface HeadlessAgySnapshot {
  model?: string;
  activities: ActivityItem[];
  finalContent?: string;
  usage?: TokenUsage;
  postedViaTool?: boolean;
}

/**
 * Inspects a headless AGY conversation's transcript.jsonl on disk to extract:
 * - live tool / reasoning activities for real-time progress display inside the Roundtable panel
 * - model name & token usage
 * - final prose reply if AGY finished without calling roundtable_post_agy_reply
 */
export function inspectHeadlessAgyTranscript(
  headlessConversationId: string,
  explicitTranscriptPath?: string,
): HeadlessAgySnapshot | null {
  const transcriptPath =
    explicitTranscriptPath && fs.existsSync(explicitTranscriptPath)
      ? explicitTranscriptPath
      : resolveTranscriptPath(headlessConversationId);

  if (!fs.existsSync(transcriptPath)) return null;

  const steps = readJsonlTail(transcriptPath, 256_000);
  if (steps.length === 0) return null;

  const activities: ActivityItem[] = [];
  let model: string | undefined;
  let finalStep: TranscriptStep | undefined;
  let postedViaTool = false;

  const lastIdx = steps.length - 1;
  const hasRunningGeneric = steps.some((s) => s.type === 'GENERIC' && s.status === 'RUNNING');

  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    if (step.type !== 'PLANNER_RESPONSE') continue;
    if (step.model) model = step.model;

    const stepIdx = typeof step.step_index === 'number' ? step.step_index : i;
    const toolCalls = Array.isArray(step.tool_calls) ? step.tool_calls : [];

    if (toolCalls.length > 0) {
      const isLatestPlanner = i >= lastIdx - toolCalls.length - 1;
      for (let t = 0; t < toolCalls.length; t++) {
        const tc = toolCalls[t];
        const tcName = String(tc?.name || '');
        if (
          tcName === 'roundtable_post_agy_reply' ||
          (tcName === 'call_mcp_tool' &&
            JSON.stringify(tc?.args || {}).includes('roundtable_post_agy_reply'))
        ) {
          postedViaTool = true;
          continue;
        }
        if (tcName === 'update_steps') continue;
        activities.push(formatToolActivity(stepIdx, t, tc, isLatestPlanner && hasRunningGeneric));
      }
    } else if (typeof step.content === 'string' && step.content.trim().length > 0) {
      finalStep = step;
    } else if (step.thinking) {
      activities.push({
        id: `agy_think_${stepIdx}`,
        kind: 'reasoning',
        label: '正在深度思考…',
        status: i === lastIdx ? 'running' : 'done',
      });
    }
  }

  let finalContent: string | undefined;
  let usage: TokenUsage | undefined;
  if (finalStep && finalStep.status === 'DONE') {
    let rawContent = finalStep.content || '';
    const truncated = Array.isArray(finalStep.truncated_fields) ? finalStep.truncated_fields : [];
    if (truncated.includes('content') && typeof finalStep.step_index === 'number') {
      const full = readFullStepContent(transcriptPath, finalStep.step_index);
      if (full) rawContent = full;
    }
    finalContent = rawContent.trim() || undefined;
    const u: TokenUsage = {};
    if (typeof finalStep.input_tokens === 'number') u.inputTokens = finalStep.input_tokens;
    if (typeof finalStep.cache_read_tokens === 'number') u.cachedInputTokens = finalStep.cache_read_tokens;
    if (typeof finalStep.output_tokens === 'number') u.outputTokens = finalStep.output_tokens;
    if (Object.keys(u).length > 0) usage = u;
  }

  return {
    model,
    activities: activities.slice(-12),
    finalContent,
    usage,
    postedViaTool,
  };
}

/**
 * Reads a compact, strictly read-only summary of recent non-Roundtable exchanges from the owning
 * main conversation so a headless AGY session stays aware of what the user is working on in the
 * left main chat without ever injecting anything into the main chat.
 */
export function readMainConversationDigest(
  mainConversationId?: string,
  maxTotalChars = 1600,
): string | undefined {
  if (!mainConversationId) return undefined;
  const transcriptPath = resolveTranscriptPath(mainConversationId);
  if (!fs.existsSync(transcriptPath)) return undefined;

  const steps = readJsonlTail(transcriptPath, 192_000);
  if (steps.length === 0) return undefined;

  const entries: Array<{ role: '用户' | '主会话 AGY'; text: string }> = [];

  for (const step of steps) {
    if (step.type === 'USER_INPUT' && typeof step.content === 'string') {
      const cleaned = stripXmlNoise(step.content);
      if (!cleaned) continue;
      // Ignore legacy in-chat [Roundtable ...] prompts so we don't duplicate Roundtable history
      if (/^\[Roundtable(?:-Headless)?\s*·/.test(cleaned)) continue;
      entries.push({ role: '用户', text: truncateText(cleaned, 450) });
    } else if (
      step.type === 'PLANNER_RESPONSE' &&
      (!step.tool_calls || step.tool_calls.length === 0) &&
      typeof step.content === 'string' &&
      step.content.trim().length > 0
    ) {
      const cleaned = step.content.trim();
      entries.push({ role: '主会话 AGY', text: truncateText(cleaned, 650) });
    }
  }

  if (entries.length === 0) return undefined;

  const recent = entries.slice(-4);
  const formatted = recent.map((e) => `- **${e.role}**：${e.text}`).join('\n');
  return truncateText(formatted, maxTotalChars);
}
