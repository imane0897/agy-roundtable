import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire as makeNodeRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

export interface ViewedConversationInfo {
  conversationId: string;
  workspacePath?: string;
  lastUserViewMs: number;
}

const ARCHIVED_RE = /(?:^|\s)archived\s*:\s*true\b/;
const LAST_VIEW_RE = /last_user_view_time\s*:\s*\{\s*seconds\s*:\s*(\d+)(?:\s+nanos\s*:\s*(\d+))?/;
const SAFE_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

type NodeSqliteModule = {
  DatabaseSync: new (
    location: string,
    options?: { readOnly?: boolean; timeout?: number },
  ) => {
    prepare: (sql: string) => {
      all: (...params: unknown[]) => Array<Record<string, unknown>>;
    };
    close: () => void;
  };
};

let cachedSqliteMod: NodeSqliteModule | null | undefined;
const workspaceCache = new Map<string, { workspacePath?: string; cachedAt: number }>();
let recentViewCache: {
  dirPath: string;
  dirMtimeMs: number;
  checkedAt: number;
  candidates: Array<{ conversationId: string; lastUserViewMs: number }>;
} | null = null;

function getAppDataDir(): string {
  const raw =
    process.env.ANTIGRAVITY_APP_DATA_DIR || path.join(os.homedir(), '.gemini', 'antigravity');
  return raw.startsWith('~') ? path.join(os.homedir(), raw.slice(1)) : raw;
}

function getNodeSqlite(): NodeSqliteModule | null {
  if (cachedSqliteMod !== undefined) return cachedSqliteMod;
  try {
    const req = makeNodeRequire(import.meta.url);
    const mod = req('node:sqlite') as NodeSqliteModule;
    cachedSqliteMod = mod && typeof mod.DatabaseSync === 'function' ? mod : null;
  } catch {
    cachedSqliteMod = null;
  }
  return cachedSqliteMod;
}

export function normalizeWorkspacePath(raw?: string | null): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  let cleaned = raw.trim();
  if (!cleaned || cleaned === 'default') return undefined;
  if (cleaned.startsWith('file://')) {
    try {
      cleaned = decodeURIComponent(new URL(cleaned).pathname);
    } catch {
      cleaned = cleaned.replace(/^file:\/\//, '');
    }
  }
  if (cleaned.startsWith('~')) {
    cleaned = path.join(os.homedir(), cleaned.slice(1));
  }
  return path.resolve(cleaned);
}

export function sameWorkspacePath(a?: string | null, b?: string | null): boolean {
  const na = normalizeWorkspacePath(a);
  const nb = normalizeWorkspacePath(b);
  return Boolean(na && nb && na === nb);
}

function parseFirstWorkspaceUri(raw?: unknown): string | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        if (typeof item === 'string') {
          const p = normalizeWorkspacePath(item);
          if (p) return p;
        }
      }
      return undefined;
    }
  } catch {
    // treat as plain URI/path
  }
  return normalizeWorkspacePath(raw);
}

function runReadOnlySql(
  dbPath: string,
  sql: string,
  params: unknown[] = [],
  fallbackLiteralSql?: string,
): Array<Record<string, unknown>> {
  if (!fs.existsSync(dbPath)) return [];

  const mod = getNodeSqlite();
  if (mod) {
    let db: InstanceType<NodeSqliteModule['DatabaseSync']> | undefined;
    try {
      db = new mod.DatabaseSync(dbPath, { readOnly: true, timeout: 250 });
      return db.prepare(sql).all(...params);
    } catch {
      return [];
    } finally {
      try {
        db?.close();
      } catch {
        // ignore
      }
    }
  }

  try {
    const out = execFileSync('sqlite3', ['-readonly', '-json', dbPath, fallbackLiteralSql || sql], {
      encoding: 'utf8',
      timeout: 700,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (!out) return [];
    const parsed = JSON.parse(out) as unknown;
    return Array.isArray(parsed) ? (parsed as Array<Record<string, unknown>>) : [];
  } catch {
    return [];
  }
}

/**
 * Resolves the canonical workspace path of a conversation (including side chats via
 * `conversation_parents`) from Antigravity's local read-only summary DB.
 */
export function resolveWorkspaceForConversationId(conversationId?: string): string | undefined {
  if (!conversationId || !SAFE_ID_RE.test(conversationId)) return undefined;
  const now = Date.now();
  const cached = workspaceCache.get(conversationId);
  if (cached && now - cached.cachedAt < 5_000) {
    return cached.workspacePath;
  }

  const dbPath = path.join(getAppDataDir(), 'conversation_summaries.db');
  const directSql =
    'SELECT workspace_uris FROM conversation_summaries WHERE conversation_id = ? LIMIT 1';
  const rows = runReadOnlySql(
    dbPath,
    directSql,
    [conversationId],
    directSql.replace('?', `'${conversationId}'`),
  );
  let workspacePath = parseFirstWorkspaceUri(rows[0]?.workspace_uris);

  if (!workspacePath) {
    const parentSql = 'SELECT parent_id FROM conversation_parents WHERE conversation_id = ? LIMIT 1';
    const parentRows = runReadOnlySql(
      dbPath,
      parentSql,
      [conversationId],
      parentSql.replace('?', `'${conversationId}'`),
    );
    const parentId =
      typeof parentRows[0]?.parent_id === 'string' ? parentRows[0].parent_id.trim() : '';
    if (parentId && SAFE_ID_RE.test(parentId)) {
      const pRows = runReadOnlySql(
        dbPath,
        directSql,
        [parentId],
        directSql.replace('?', `'${parentId}'`),
      );
      workspacePath = parseFirstWorkspaceUri(pRows[0]?.workspace_uris);
    }
  }

  if (workspaceCache.size > 200) workspaceCache.clear();
  workspaceCache.set(conversationId, { workspacePath, cachedAt: now });
  return workspacePath;
}

/**
 * Finds the most recently viewed non-archived top-level Antigravity conversation from
 * `<appDataDir>/annotations/*.pbtxt` so opening Roundtable right after switching projects
 * snaps immediately to the active window's project even before sending a chat turn.
 */
export function findMostRecentlyViewedConversation(opts?: {
  preferredWorkspacePath?: string;
  workspaceByConvId?: Map<string, string>;
}): ViewedConversationInfo | undefined {
  const annDir = path.join(getAppDataDir(), 'annotations');
  let dirStat: fs.Stats;
  try {
    dirStat = fs.statSync(annDir);
  } catch {
    return undefined;
  }

  const now = Date.now();
  let candidates: Array<{ conversationId: string; lastUserViewMs: number }>;

  if (
    recentViewCache &&
    recentViewCache.dirPath === annDir &&
    recentViewCache.dirMtimeMs === dirStat.mtimeMs &&
    now - recentViewCache.checkedAt < 1_500
  ) {
    candidates = recentViewCache.candidates;
  } else {
    const entries: Array<{ id: string; fullPath: string; mtimeMs: number }> = [];
    try {
      for (const name of fs.readdirSync(annDir)) {
        if (!name.endsWith('.pbtxt')) continue;
        const id = name.slice(0, -'.pbtxt'.length);
        if (!id || !SAFE_ID_RE.test(id)) continue;
        const fullPath = path.join(annDir, name);
        try {
          entries.push({ id, fullPath, mtimeMs: fs.statSync(fullPath).mtimeMs });
        } catch {
          // ignore race
        }
      }
    } catch {
      return undefined;
    }

    entries.sort((a, b) => b.mtimeMs - a.mtimeMs);
    candidates = [];
    for (const e of entries.slice(0, 12)) {
      try {
        const content = fs.readFileSync(e.fullPath, 'utf8');
        if (ARCHIVED_RE.test(content)) continue;
        const m = LAST_VIEW_RE.exec(content);
        if (!m?.[1]) continue;
        const sec = Number(m[1]);
        const nanos = m[2] ? Number(m[2]) : 0;
        if (!Number.isFinite(sec) || sec <= 0) continue;
        candidates.push({
          conversationId: e.id,
          lastUserViewMs: sec * 1000 + Math.floor(nanos / 1_000_000),
        });
      } catch {
        // ignore partial write
      }
    }
    candidates.sort((a, b) => b.lastUserViewMs - a.lastUserViewMs);
    recentViewCache = { dirPath: annDir, dirMtimeMs: dirStat.mtimeMs, checkedAt: now, candidates };
  }

  if (candidates.length === 0) return undefined;

  const lookupWs = (convId: string): string | undefined =>
    opts?.workspaceByConvId?.get(convId) || resolveWorkspaceForConversationId(convId);

  if (opts?.preferredWorkspacePath) {
    const normPref = normalizeWorkspacePath(opts.preferredWorkspacePath);
    if (normPref) {
      const topMs = candidates[0].lastUserViewMs;
      const tied = candidates.filter((c) => topMs - c.lastUserViewMs <= 3_000);
      const match = tied.find((c) => sameWorkspacePath(lookupWs(c.conversationId), normPref));
      if (match) {
        return { ...match, workspacePath: normPref };
      }
    }
  }

  const best = candidates[0];
  return {
    ...best,
    workspacePath: lookupWs(best.conversationId),
  };
}

/**
 * Extracts optional Antigravity conversation/workspace context from MCP tool `extra._meta`.
 */
export function extractContextFromExtra(extra?: unknown): {
  conversationId?: string;
  workspacePath?: string;
} {
  if (!extra || typeof extra !== 'object') return {};
  const meta = (extra as { _meta?: Record<string, unknown> })._meta;
  if (!meta || typeof meta !== 'object') return {};
  const agyCtx = meta['com.google.antigravity/context'] as Record<string, unknown> | undefined;

  const firstStr = (vals: unknown[]): string | undefined => {
    for (const v of vals) {
      if (typeof v === 'string' && v.trim()) return v.trim();
    }
    return undefined;
  };

  const conversationId = firstStr([
    meta.conversationId,
    meta.sessionId,
    agyCtx?.conversationId,
    agyCtx?.sessionId,
  ]);
  const rawWs = firstStr([
    meta.workspacePath,
    meta.workspaceUri,
    meta.cwd,
    Array.isArray(meta.workspacePaths) ? meta.workspacePaths[0] : undefined,
    agyCtx?.workspacePath,
    agyCtx?.workspaceUri,
  ]);
  return {
    conversationId,
    workspacePath: normalizeWorkspacePath(rawWs),
  };
}
