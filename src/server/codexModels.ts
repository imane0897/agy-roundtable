import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { CodexModelOption } from '../shared/types.js';

interface CachedModels {
  fetchedAt: number;
  models: CodexModelOption[];
  defaultModel?: string;
}

let modelsCache: CachedModels | null = null;
let cachedBinaryInfo: { bin: string | null; version?: string; checkedAt: number } | null = null;

const MODELS_CACHE_TTL_MS = 30_000;
const BINARY_CHECK_TTL_MS = 60_000;

function getCodexHome(): string {
  return process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
}

export function resolveCodexBinary(): { bin: string | null; version?: string } {
  const now = Date.now();
  if (cachedBinaryInfo && now - cachedBinaryInfo.checkedAt < BINARY_CHECK_TTL_MS) {
    return { bin: cachedBinaryInfo.bin, version: cachedBinaryInfo.version };
  }

  const candidates: string[] = [];
  if (process.env.ROUNDTABLE_CODEX_BIN) {
    candidates.push(process.env.ROUNDTABLE_CODEX_BIN);
  }

  // Check PATH directories
  const pathEnv = process.env.PATH || '';
  for (const dir of pathEnv.split(path.delimiter)) {
    if (dir) candidates.push(path.join(dir, 'codex'));
  }

  // Common macOS / nvm / homebrew locations (in case GUI launched with minimal PATH)
  const home = os.homedir();
  const nvmVersionsDir = path.join(home, '.nvm', 'versions', 'node');
  if (fs.existsSync(nvmVersionsDir)) {
    try {
      const versions = fs
        .readdirSync(nvmVersionsDir)
        .sort()
        .reverse();
      for (const ver of versions) {
        candidates.push(path.join(nvmVersionsDir, ver, 'bin', 'codex'));
      }
    } catch {
      // ignore
    }
  }

  candidates.push(
    path.join(home, '.bun', 'bin', 'codex'),
    path.join(home, '.local', 'bin', 'codex'),
    '/opt/homebrew/bin/codex',
    '/usr/local/bin/codex',
  );

  const seen = new Set<string>();
  for (const candidate of candidates) {
    if (!candidate || seen.has(candidate)) continue;
    seen.add(candidate);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      let version: string | undefined;
      try {
        version = execFileSync(candidate, ['--version'], {
          encoding: 'utf8',
          timeout: 3000,
          stdio: ['ignore', 'pipe', 'ignore'],
        }).trim();
      } catch {
        // ignore version failure
      }
      cachedBinaryInfo = { bin: candidate, version, checkedAt: now };
      return { bin: candidate, version };
    } catch {
      // try next
    }
  }

  cachedBinaryInfo = { bin: null, checkedAt: now };
  return { bin: null };
}

function readTopLevelConfigModel(configPath: string): string | undefined {
  if (!fs.existsSync(configPath)) return undefined;
  try {
    const raw = fs.readFileSync(configPath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      if (trimmed.startsWith('[')) break; // End of top-level TOML section
      const match = /^model\s*=\s*["']([^"']+)["']/.exec(trimmed);
      if (match) return match[1];
    }
  } catch {
    // ignore
  }
  return undefined;
}

export function getCodexModelsCatalog(forceRefresh = false): {
  models: CodexModelOption[];
  defaultModel?: string;
} {
  const now = Date.now();
  if (!forceRefresh && modelsCache && now - modelsCache.fetchedAt < MODELS_CACHE_TTL_MS) {
    return { models: modelsCache.models, defaultModel: modelsCache.defaultModel };
  }

  const codexHome = getCodexHome();
  const defaultModel = readTopLevelConfigModel(path.join(codexHome, 'config.toml'));
  const cacheFiles = [
    path.join(codexHome, 'models_cache.json'),
    path.join(codexHome, 'models_cache.codex_work_desktop.json'),
  ];

  const models: CodexModelOption[] = [];
  const seenSlugs = new Set<string>();

  for (const filePath of cacheFiles) {
    if (!fs.existsSync(filePath)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as {
        models?: Array<{
          slug?: string;
          display_name?: string;
          description?: string;
          visibility?: string;
          priority?: number;
          default_reasoning_level?: string;
          supported_reasoning_levels?: Array<{ effort?: string } | string>;
        }>;
      };
      if (!Array.isArray(parsed.models)) continue;
      for (const m of parsed.models) {
        if (!m.slug || seenSlugs.has(m.slug)) continue;
        if (m.visibility && m.visibility !== 'list') continue;
        seenSlugs.add(m.slug);
        const supportedEfforts = Array.isArray(m.supported_reasoning_levels)
          ? m.supported_reasoning_levels
              .map((lvl) => (typeof lvl === 'string' ? lvl : lvl?.effort || ''))
              .filter(Boolean)
          : undefined;
        models.push({
          slug: m.slug,
          displayName: m.display_name || m.slug,
          description: m.description,
          defaultReasoningEffort: m.default_reasoning_level,
          supportedReasoningEfforts: supportedEfforts,
          priority: typeof m.priority === 'number' ? m.priority : 999,
        });
      }
      if (models.length > 0) break;
    } catch {
      // try fallback file
    }
  }

  models.sort((a, b) => (a.priority ?? 999) - (b.priority ?? 999));

  // If defaultModel from config.toml isn't in the visible list, add it at the top
  if (defaultModel && !seenSlugs.has(defaultModel)) {
    models.unshift({
      slug: defaultModel,
      displayName: `${defaultModel} (config)`,
      priority: 0,
    });
  }

  modelsCache = { fetchedAt: now, models, defaultModel };
  return { models, defaultModel };
}
