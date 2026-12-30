import type { AgyModelOption, AgyReasoningEffort } from '../shared/types.js';

export const AGY_MODELS_CATALOG: AgyModelOption[] = [
  {
    id: 'gemini-4-neon',
    displayName: 'Gemini Neon',
    defaultEffort: 'high',
    supportedEfforts: ['low', 'medium', 'high', 'xhigh'],
    description: '旗舰深度推理模型，支持 Low / Medium / High / XHigh',
  },
  {
    id: 'gemini-4-carbon',
    displayName: 'Gemini Carbon',
    defaultEffort: 'high',
    supportedEfforts: ['low', 'medium', 'high'],
    description: '均衡主力推理模型，支持 Low / Medium / High',
  },
  {
    id: 'gemini-helium',
    displayName: 'Gemini Helium',
    defaultEffort: 'high',
    supportedEfforts: ['low', 'medium', 'high', 'xhigh'],
    description: '高速编码与并行执行模型，支持 Low / Medium / High / XHigh',
  },
  {
    id: 'gemini-4-hydrogen',
    displayName: 'Gemini Hydrogen',
    defaultEffort: 'high',
    supportedEfforts: ['low', 'medium', 'high', 'xhigh'],
    description: '轻量快速模型，支持 Low / Medium / High / XHigh',
  },
];

const EFFORT_SUFFIX_RE = /-(low|medium|high|xhigh)$/i;
const TIER_ALIASES = new Set(['pro', 'flash', 'flash_lite']);

function clampEffortForFamily(
  familyId: string,
  effort: Exclude<AgyReasoningEffort, ''>,
): Exclude<AgyReasoningEffort, ''> {
  const entry = AGY_MODELS_CATALOG.find((m) => m.id === familyId);
  if (!entry) return effort;
  if (entry.supportedEfforts.includes(effort)) return effort;
  return entry.defaultEffort;
}

export function getAgyModelsCatalog(): AgyModelOption[] {
  return AGY_MODELS_CATALOG;
}

/**
 * Resolves the exact Antigravity ConversationService `model` identifier to run for a headless AGY turn:
 * - Both `selectedModel` and `selectedEffort` empty -> returns `mainConvModel` verbatim (matches main chat!)
 * - `selectedModel` empty + `selectedEffort` set -> adjusts the effort suffix of `mainConvModel`
 * - `selectedModel` is a family prefix (e.g. `gemini-4-neon`) -> combines `${family}-${effort || default}`
 * - `selectedModel` is a full slug or alias (e.g. `gemini-4-neon-xhigh`, `pro`, `flash`) -> respects it directly
 *   (and adjusts suffix if `selectedEffort` is explicitly chosen)
 */
export function resolveTargetAgyModel(params: {
  selectedModel?: string;
  selectedEffort?: AgyReasoningEffort;
  mainConvModel?: string;
}): string | undefined {
  const rawModel = (params.selectedModel || '').trim();
  const effort = (params.selectedEffort || '').trim() as AgyReasoningEffort;
  const mainModel = (params.mainConvModel || '').trim();

  // Case 1: Follow main conversation's model
  if (!rawModel) {
    if (!mainModel) {
      return effort ? `gemini-4-neon-${effort}` : undefined;
    }
    if (!effort) return mainModel;

    // Strip "-tiered" if present when switching effort explicitly on a known family
    const normalizedMain = mainModel.replace('-tiered-', '-');
    if (EFFORT_SUFFIX_RE.test(normalizedMain)) {
      const family = normalizedMain.replace(EFFORT_SUFFIX_RE, '');
      const safeEffort = clampEffortForFamily(family, effort);
      return `${family}-${safeEffort}`;
    }
    if (AGY_MODELS_CATALOG.some((m) => m.id === normalizedMain)) {
      const safeEffort = clampEffortForFamily(normalizedMain, effort);
      return `${normalizedMain}-${safeEffort}`;
    }
    return mainModel;
  }

  // Case 2: Tier alias (pro / flash / flash_lite)
  if (TIER_ALIASES.has(rawModel)) {
    return rawModel;
  }

  // Case 3: Known family prefix (e.g. gemini-4-neon, gemini-4-carbon, gemini-helium, gemini-4-hydrogen)
  const familyEntry = AGY_MODELS_CATALOG.find((m) => m.id === rawModel);
  if (familyEntry) {
    const chosenEffort = effort
      ? clampEffortForFamily(familyEntry.id, effort)
      : familyEntry.defaultEffort;
    return `${familyEntry.id}-${chosenEffort}`;
  }

  // Case 4: Custom full slug (if effort explicitly chosen and slug already ends in an effort suffix, adjust it)
  if (effort && EFFORT_SUFFIX_RE.test(rawModel)) {
    const family = rawModel.replace(EFFORT_SUFFIX_RE, '');
    const safeEffort = clampEffortForFamily(family, effort);
    return `${family}-${safeEffort}`;
  }
  return rawModel;
}
