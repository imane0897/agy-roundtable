import type { RoundtableMessage, RoundtableRoom } from '../shared/types.js';

function truncate(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n... [truncated ${text.length - maxChars} chars]`;
}

function formatSpeakerName(speaker: RoundtableMessage['speaker']): string {
  switch (speaker) {
    case 'user':
      return '用户 (Host)';
    case 'agy':
      return 'AGY (Antigravity)';
    case 'codex':
      return 'Codex';
    case 'system':
      return '系统';
  }
}

/**
 * Formats completed messages from rounds strictly earlier than `beforeRoundNumber`
 * (or filtered by speaker) as concise context.
 */
function formatHistoryLines(
  messages: RoundtableMessage[],
  opts: {
    beforeRoundNumber: number;
    speakers?: Array<RoundtableMessage['speaker']>;
    afterMessageId?: string;
    excludeMessageIds?: string[];
    maxMessages?: number;
    maxCharsPerMessage?: number;
  },
): string {
  const excluded = new Set(opts.excludeMessageIds || []);
  let slice = messages.filter(
    (m) =>
      m.roundNumber < opts.beforeRoundNumber &&
      m.status === 'done' &&
      m.content.trim().length > 0 &&
      !excluded.has(m.id) &&
      (!opts.speakers || opts.speakers.includes(m.speaker)),
  );

  if (opts.afterMessageId) {
    const idx = messages.findIndex((m) => m.id === opts.afterMessageId);
    if (idx >= 0) {
      const afterIds = new Set(messages.slice(idx + 1).map((m) => m.id));
      slice = slice.filter((m) => afterIds.has(m.id));
    }
  }

  const maxMsgs = opts.maxMessages ?? 12;
  if (slice.length > maxMsgs) {
    slice = slice.slice(-maxMsgs);
  }

  const maxChars = opts.maxCharsPerMessage ?? 2400;
  return slice
    .map((m) => `[Round #${m.roundNumber} · ${formatSpeakerName(m.speaker)}]\n${truncate(m.content.trim(), maxChars)}`)
    .join('\n\n---\n\n');
}

export interface RelayPromptMeta {
  step: number;
  totalSteps: number;
  isFinal: boolean;
  allowConsensus: boolean;
}

export function buildCodexPrompt(params: {
  room: RoundtableRoom;
  roundNumber: number;
  userPrompt: string;
  isResume: boolean;
  mode: 'parallel' | 'agy_first' | 'codex_only' | 'crosstalk' | 'relay';
  peerAgyMessage?: RoundtableMessage | null;
  relayMeta?: RelayPromptMeta;
}): string {
  const { room, roundNumber, userPrompt, isResume, mode, peerAgyMessage, relayMeta } = params;

  // Find the last completed Codex message before this turn (for delta context on resume)
  const priorCodexMessages = room.messages.filter(
    (m) => m.speaker === 'codex' && m.status === 'done' && m.content.trim().length > 0,
  );
  const lastCodexMsg = priorCodexMessages[priorCodexMessages.length - 1];
  const excludeIds = peerAgyMessage?.id ? [peerAgyMessage.id] : [];

  const blocks: string[] = [];

  if (!isResume) {
    blocks.push(
      [
        '你正在参加一场三方技术圆桌会议（Roundtable），参与者包括：',
        '1. **用户 (Host)**：主持并提出议题。',
        '2. **AGY (Antigravity)**：另一位 AI 参会者。',
        '3. **Codex（你）**：你本人。',
        '',
        '发言原则：',
        '- 给出独立、锋利、有理有据的判断；不要套话和寒暄。',
        '- 当议题涉及当前项目代码时，可按当前权限直接查阅工作区文件再下结论。',
        '- 使用与用户相同的语言回复（默认简体中文）。',
      ].join('\n'),
    );

    const priorDigest = formatHistoryLines(room.messages, {
      beforeRoundNumber: roundNumber + 1,
      speakers: ['user', 'agy', 'codex'],
      excludeMessageIds: excludeIds,
      maxMessages: 14,
    });
    if (priorDigest) {
      blocks.push(`以下是此前已完成的圆桌记录：\n\n${priorDigest}`);
    }
  } else {
    // Only inject User/AGY messages that happened after Codex's last completed message
    const deltaDigest = formatHistoryLines(room.messages, {
      beforeRoundNumber: mode === 'relay' || mode === 'agy_first' ? roundNumber + 1 : roundNumber,
      speakers: ['user', 'agy'],
      afterMessageId: lastCodexMsg?.id,
      excludeMessageIds: excludeIds,
      maxMessages: 8,
    });
    if (deltaDigest) {
      blocks.push(`自你上次发言以来，圆桌中用户与 AGY 的新发言如下：\n\n${deltaDigest}`);
    }
  }

  if (mode === 'relay') {
    const agyText = peerAgyMessage?.content?.trim() || '（AGY 上一棒暂无发言）';
    const stepLabel = relayMeta ? `第 ${relayMeta.step}/${relayMeta.totalSteps} 棒` : `Round #${roundNumber}`;
    const closingRules: string[] = [
      '请直接针对 AGY 刚发表的核心观点进行逐点回应：指出已达成一致的部分、仍然存在的核心分歧、遗漏的风险或代码事实，并推动方案向前收敛（不要重复客套）。',
    ];
    if (relayMeta?.isFinal) {
      closingRules.push(
        '这是本次自动轮流讨论的**最后一棒**：回应完后，请在末尾用简洁的 3 条收束给出「① 双方已达成共识 / ② 仍存分歧 / ③ 建议用户拍板的下一步」。',
      );
    } else if (relayMeta?.allowConsensus) {
      closingRules.push(
        '如果你认为双方核心方案已完全收敛、无需再多一轮来回，可在回复最末尾单独加上标记 `[CONSENSUS]` 以提前结束本轮自动接力。',
      );
    }
    blocks.push(
      [
        `【圆桌自动轮流讨论 · ${stepLabel} · 轮到 Codex 回应 AGY】`,
        userPrompt ? `议题焦点：${userPrompt}` : '',
        closingRules.join('\n'),
        '',
        'AGY 刚刚的发言：',
        truncate(agyText, 4500),
      ]
        .filter(Boolean)
        .join('\n'),
    );
  } else if (mode === 'crosstalk') {
    const agyText = peerAgyMessage?.content?.trim() || '（AGY 上一轮暂无发言）';
    blocks.push(
      [
        `【圆桌第 #${roundNumber} 轮 · 互评交锋】`,
        userPrompt ? `用户补充要求：${userPrompt}` : '请直接针对 AGY 上一轮的核心观点展开评议：指出你认同之处、核心分歧、遗漏的风险或盲区，并给出你的修正建议。',
        '',
        'AGY 上一轮发言：',
        truncate(agyText, 4000),
      ].join('\n'),
    );
  } else if (mode === 'agy_first' && peerAgyMessage?.content) {
    blocks.push(
      [
        `【圆桌第 #${roundNumber} 轮 · 用户提问】`,
        userPrompt,
        '',
        '【AGY 本轮已先发言】',
        truncate(peerAgyMessage.content.trim(), 4000),
        '',
        '请结合用户的问题给出你的判断，并明确指出你与 AGY 观点的异同与补充。',
      ].join('\n'),
    );
  } else if (mode === 'parallel') {
    blocks.push(
      [
        `【圆桌第 #${roundNumber} 轮 · 并行独立发言】`,
        '本轮你与 AGY 彼此不可见、独立作答。请直接针对以下用户发言输出你的独立观点：',
        '',
        userPrompt,
      ].join('\n'),
    );
  } else {
    blocks.push(
      [
        `【圆桌第 #${roundNumber} 轮 · 用户点名 @Codex】`,
        userPrompt,
      ].join('\n'),
    );
  }

  return blocks.join('\n\n===\n\n');
}

export function buildAgyPrompt(params: {
  room: RoundtableRoom;
  roundNumber: number;
  agyMessageId: string;
  userPrompt: string;
  mode: 'parallel' | 'codex_first' | 'agy_only' | 'crosstalk' | 'relay';
  peerCodexMessage?: RoundtableMessage | null;
  relayMeta?: RelayPromptMeta;
  headless?: boolean;
  targetModel?: string;
  mainContextDigest?: string;
}): string {
  const {
    room,
    roundNumber,
    agyMessageId,
    userPrompt,
    mode,
    peerCodexMessage,
    relayMeta,
    headless,
    targetModel,
    mainContextDigest,
  } = params;

  const isHeadless = Boolean(headless);
  const excludeIds = peerCodexMessage?.id ? [peerCodexMessage.id] : [];

  // In headless mode, each AGY turn runs in a fresh archived background session, so inject
  // bounded multi-party Roundtable history (just like Codex's fresh-session prompt) plus
  // an optional read-only digest of the owning main conversation.
  let historyBlock = '';
  if (isHeadless) {
    const fullDigest = formatHistoryLines(room.messages, {
      beforeRoundNumber: mode === 'relay' || mode === 'codex_first' ? roundNumber + 1 : roundNumber,
      speakers: ['user', 'agy', 'codex'],
      excludeMessageIds: excludeIds,
      maxMessages: 14,
      maxCharsPerMessage: 2200,
    });
    const parts: string[] = [
      [
        '你正在以 **无头后台会话（Headless）** 身份参加一场三方技术圆桌会议（Roundtable），参与者包括：',
        '1. **用户 (Host)**：主持并提出议题。',
        '2. **AGY（你）**：负责给出独立、锋利、有理有据的技术判断。',
        '3. **Codex**：另一位 AI 参会者。',
        '',
        `当前圆桌工作目录：\`${room.cwd}\`（需要核查代码或数据时可直接查阅工作区文件）。`,
        '发言原则：直击本质、有理有据、避免寒暄和套话；使用与用户相同的语言回复（默认简体中文）。',
      ].join('\n'),
    ];
    if (mainContextDigest) {
      parts.push(`主会话最近背景参考（只读，仅供理解当前项目进展）：\n${mainContextDigest}`);
    }
    if (fullDigest) {
      parts.push(`此前已完成的圆桌记录：\n\n${fullDigest}`);
    }
    historyBlock = parts.join('\n\n===\n\n');
  } else {
    // In legacy main-chat mode, AGY already has its own turns in the conversation; only inject unseen Codex messages
    const priorAgyMsgs = room.messages.filter(
      (m) => m.speaker === 'agy' && m.roundNumber < roundNumber && m.status === 'done',
    );
    const lastAgyMsg = priorAgyMsgs[priorAgyMsgs.length - 1];

    const unseenCodexDigest = formatHistoryLines(room.messages, {
      beforeRoundNumber: roundNumber,
      speakers: ['codex'],
      afterMessageId: lastAgyMsg?.id,
      excludeMessageIds: excludeIds,
      maxMessages: 4,
      maxCharsPerMessage: 2200,
    });
    if (unseenCodexDigest) {
      historyBlock = `参考背景（此前已完成轮次中 Codex 的发言）：\n${unseenCodexDigest}`;
    }
  }

  const tag = isHeadless ? 'Roundtable-Headless' : 'Roundtable';
  const modelPart = isHeadless && targetModel ? ` · targetModel=${targetModel}` : '';
  const header = `[${tag} · 房间「${room.title}」· Round #${roundNumber} · roomId=${room.id} · messageId=${agyMessageId}${modelPart}]`;
  const syncInstruction = isHeadless
    ? `请在形成完整回答后，立即调用 \`roundtable_post_agy_reply\`（roomId="${room.id}", messageId="${agyMessageId}"）将你的完整 Markdown 发言同步回圆桌面板，然后结束本轮即可（无需重复长篇复述，系统会自动归档本后台会话）。`
    : `请在形成回答后，立即调用 \`roundtable_post_agy_reply\`（roomId="${room.id}", messageId="${agyMessageId}"）将你的完整发言同步到右侧圆桌面板，同时在对话中简明呈现你的核心回复。`;

  if (mode === 'relay') {
    const codexText = peerCodexMessage?.content?.trim() || '（Codex 上一棒暂无发言）';
    const stepLabel = relayMeta ? `第 ${relayMeta.step}/${relayMeta.totalSteps} 棒` : `Round #${roundNumber}`;
    const guidance: string[] = [
      `本轮为 **AGY ↔ Codex 自动轮流讨论（${stepLabel}）**：请直接回应 Codex 刚发表的观点，聚焦核心分歧、验证代码/事实依据并推动方案收敛（不要重复客套，无需再调 \`roundtable_ask_codex\`，发言同步后系统会自动推进下一棒）。`,
    ];
    if (relayMeta?.isFinal) {
      guidance.push(
        '这是本次自动轮流讨论的**最后一棒**：回应完后，请在末尾用简洁的 3 条收束给出「① 双方已达成共识 / ② 仍存分歧 / ③ 建议用户拍板的下一步」。',
      );
    } else if (relayMeta?.allowConsensus) {
      guidance.push(
        '如果你认为双方核心方案已完全收敛、无需再继续轮流，可在回复最末尾单独加上 `[CONSENSUS]` 以提前结束本轮自动接力。',
      );
    }
    return [
      header,
      historyBlock,
      guidance.join('\n'),
      userPrompt ? `议题焦点：${userPrompt}` : '',
      '---',
      'Codex 刚刚的发言：',
      truncate(codexText, 4500),
      '---',
      syncInstruction,
    ]
      .filter(Boolean)
      .join('\n\n');
  }

  if (mode === 'crosstalk') {
    const codexText = peerCodexMessage?.content?.trim() || '（Codex 上一轮暂无发言）';
    return [
      header,
      historyBlock,
      '本轮为 **AGY 与 Codex 并行互评**：Codex 正在独立点评你上一轮的发言，请你独立点评 Codex 上一轮的发言（直接指出认同点、分歧点、盲区和改进建议，不要偷看本轮 Codex 新回复）。',
      userPrompt ? `用户聚焦指令：${userPrompt}` : '',
      '---',
      'Codex 上一轮发言：',
      truncate(codexText, 4000),
      '---',
      syncInstruction,
    ]
      .filter(Boolean)
      .join('\n\n');
  }

  if (mode === 'codex_first' && peerCodexMessage?.content) {
    return [
      header,
      historyBlock,
      '本轮为 **Codex 先答 → AGY 再评**。请结合用户问题与 Codex 本轮观点给出你的判断，明确指出异同与补充。',
      `用户发言：\n${userPrompt}`,
      `---\nCodex 本轮发言：\n${truncate(peerCodexMessage.content.trim(), 4000)}\n---`,
      syncInstruction,
    ]
      .filter(Boolean)
      .join('\n\n');
  }

  if (mode === 'agy_only') {
    return [
      header,
      historyBlock,
      '用户在本轮单独点名 `@AGY` 发言（本轮未调用 Codex）。',
      `用户发言：\n${userPrompt}`,
      syncInstruction,
    ]
      .filter(Boolean)
      .join('\n\n');
  }

  // Default: parallel independent
  return [
    header,
    historyBlock,
    '本轮为 **AGY 与 Codex 并行独立作答**：Codex 正在后台并行独立思考，请你**直接独立给出你的完整观点**（不要等待或读取本轮 Codex 回复，避免相互锚定）。',
    `用户发言：\n${userPrompt}`,
    syncInstruction,
  ]
    .filter(Boolean)
    .join('\n\n');
}

export function exportRoomMarkdown(room: RoundtableRoom): string {
  const lines: string[] = [
    `# 圆桌纪要：${room.title}`,
    '',
    `- **工作目录**：\`${room.cwd}\``,
    `- **AGY 模型**：${room.agyModel || '当前对话模型'}`,
    `- **Codex 模型**：${room.settings.codexModel || '默认 (config.toml)'}${room.settings.codexReasoningEffort ? ` (${room.settings.codexReasoningEffort})` : ''}`,
    `- **Codex 权限**：\`${room.settings.codexSandbox}\``,
    `- **导出时间**：${new Date().toLocaleString('zh-CN', { hour12: false })}`,
    '',
    '---',
    '',
  ];

  let lastRound = -1;
  for (const msg of room.messages) {
    if (msg.roundNumber !== lastRound) {
      lastRound = msg.roundNumber;
      lines.push(`## Round #${msg.roundNumber}`, '');
    }

    const who = formatSpeakerName(msg.speaker);
    const metaParts: string[] = [];
    if (msg.model) metaParts.push(msg.model);
    if (msg.sandbox) metaParts.push(msg.sandbox);
    if (msg.status !== 'done') metaParts.push(msg.status);
    const meta = metaParts.length > 0 ? ` _(${metaParts.join(' · ')})_` : '';

    lines.push(`### ${who}${meta}`, '');
    if (msg.content.trim()) {
      lines.push(msg.content.trim(), '');
    } else if (msg.error) {
      lines.push(`> 错误：${msg.error}`, '');
    } else {
      lines.push('_（暂无内容）_', '');
    }
  }

  return lines.join('\n');
}
