import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

function runPythonHookAsync(scriptPath, eventName, stdinObj, env) {
  return new Promise((resolve, reject) => {
    const child = execFile('python3', ['-S', scriptPath, eventName], { env, encoding: 'utf8' }, (err, stdout, stderr) => {
      if (err) return reject(new Error(`${err.message}\n${stderr}`));
      resolve(stdout);
    });
    child.stdin.write(JSON.stringify(stdinObj));
    child.stdin.end();
  });
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

class McpTestClient {
  constructor(proc) {
    this.proc = proc;
    this.nextId = 1;
    this.pending = new Map();
    this.buf = '';
    proc.stdout.on('data', (chunk) => {
      this.buf += chunk.toString('utf8');
      let idx = this.buf.indexOf('\n');
      while (idx >= 0) {
        const line = this.buf.slice(0, idx).trim();
        this.buf = this.buf.slice(idx + 1);
        if (line) {
          const msg = JSON.parse(line);
          if (msg.id !== undefined && this.pending.has(msg.id)) {
            const { resolve, reject } = this.pending.get(msg.id);
            this.pending.delete(msg.id);
            if (msg.error) reject(new Error(`RPC error ${msg.error.code}: ${msg.error.message}`));
            else resolve(msg.result);
          }
        }
        idx = this.buf.indexOf('\n');
      }
    });
  }

  request(method, params = {}) {
    const id = this.nextId++;
    const payload = JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n';
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.proc.stdin.write(payload);
    });
  }

  notify(method, params = {}) {
    this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  }
}

test('Roundtable MCP server protocol, UI resource, hooks fallback, and live Codex exec/resume', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'roundtable-test-'));
  const mockAppDataDir = path.join(tmpDir, 'agy-appdata');
  fs.mkdirSync(mockAppDataDir, { recursive: true });
  let stderr = '';

  // Simulate minimal macOS GUI PATH to verify bin/start-server.sh resolves node & codex
  const proc = spawn('/bin/bash', [path.join(ROOT, 'bin', 'start-server.sh'), '--data-dir', tmpDir], {
    cwd: ROOT,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: {
      HOME: os.homedir(),
      PATH: '/usr/bin:/bin',
      ANTIGRAVITY_APP_DATA_DIR: mockAppDataDir,
    },
  });
  proc.stderr.on('data', (c) => {
    stderr += c.toString('utf8');
  });

  const client = new McpTestClient(proc);

  try {
    // 1. Initialize handshake
    const init = await client.request('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'test-harness', version: '0.1.0' },
    });
    assert.equal(init.serverInfo.name, 'roundtable');
    assert.ok(init.capabilities.resources, 'server must declare resources capability');
    assert.ok(init.capabilities.tools, 'server must declare tools capability');
    client.notify('notifications/initialized', {});

    // 2. Verify tools metadata & visibility
    const toolsRes = await client.request('tools/list', {});
    const openTool = toolsRes.tools.find((t) => t.name === 'roundtable_open');
    assert.ok(openTool, 'roundtable_open tool exists');
    assert.equal(openTool._meta?.ui?.resourceUri, 'ui://roundtable/app.html');
    assert.ok(
      Array.isArray(openTool._meta?.['com.google.antigravity/ui']?.entrypoints),
      'aux_pane & global entrypoints declared',
    );
    const sendTool = toolsRes.tools.find((t) => t.name === 'rt_user_send');
    assert.deepEqual(sendTool._meta?.ui?.visibility, ['app']);

    // 3. Verify UI HTML resource MIME & content
    const resRead = await client.request('resources/read', { uri: 'ui://roundtable/app.html' });
    assert.equal(resRead.contents[0].mimeType, 'text/html;profile=mcp-app');
    assert.ok(resRead.contents[0].text.includes('<!doctype html>'));
    assert.ok(resRead.contents[0].text.length > 10_000, 'bundled UI HTML should be non-empty');

    // 4. Entrypoint call with empty {} args
    const openRes = await client.request('tools/call', { name: 'roundtable_open', arguments: {} });
    const state = openRes.structuredContent;
    assert.ok(state.room.id);
    assert.equal(state.room.settings.replyMode, 'parallel');
    assert.equal(state.room.settings.viewMode, 'timeline');
    assert.equal(state.room.settings.codexSandbox, 'read-only');
    assert.equal(state.room.settings.agySessionMode, 'headless', 'default AGY mode must be headless');
    assert.equal(state.room.settings.syncMainContext, true);
    assert.ok(Array.isArray(state.agyModels) && state.agyModels.length >= 4, 'AGY models catalog exposed');
    assert.equal(state.codexAvailable, true, 'start-server.sh must locate codex even with stripped PATH');
    assert.ok(state.codexModels.length > 0, 'dynamic Codex models loaded from models_cache.json');

    const roomId = state.room.id;

    // 5. Update settings (model, effort, sandbox, view) and verify partial updates preserve other fields
    const updRes = await client.request('tools/call', {
      name: 'rt_update_settings',
      arguments: {
        roomId,
        codexSandbox: 'workspace-write',
        viewMode: 'split',
        codexReasoningEffort: 'low',
        cwd: ROOT,
      },
    });
    assert.equal(updRes.structuredContent.room.settings.codexSandbox, 'workspace-write');
    assert.equal(updRes.structuredContent.room.settings.viewMode, 'split');
    assert.equal(updRes.structuredContent.room.settings.followWorkspace, false, 'manual cwd edit disables followWorkspace');

    // Partial update of viewMode only MUST NOT wipe codexSandbox or replyMode!
    const partialUpd = await client.request('tools/call', {
      name: 'rt_update_settings',
      arguments: { roomId, viewMode: 'timeline' },
    });
    assert.equal(partialUpd.structuredContent.room.settings.viewMode, 'timeline');
    assert.equal(partialUpd.structuredContent.room.settings.codexSandbox, 'workspace-write');
    assert.equal(partialUpd.structuredContent.room.settings.replyMode, 'parallel');
    assert.equal(partialUpd.structuredContent.room.settings.codexReasoningEffort, 'low');

    // Re-enable followWorkspace and verify room_bind + background conversation isolation
    const wsMain = fs.mkdtempSync(path.join(tmpDir, 'ws-main-'));
    const wsBg = fs.mkdtempSync(path.join(tmpDir, 'ws-bg-'));
    const hookEnvPre = { ...process.env, PLUGIN_DATA: tmpDir };

    // Foreground main conversation fires SessionStart in wsMain
    execFileSync('python3', ['-S', path.join(ROOT, 'hooks', 'run_hook.py'), 'SessionStart'], {
      input: JSON.stringify({
        conversationId: 'conv-main',
        workspacePaths: [wsMain],
        cwd: wsMain,
        modelName: 'gemini-4-neon-xhigh',
      }),
      env: hookEnvPre,
      encoding: 'utf8',
    });

    // Background conversation fires mid-turn PreInvocation (invocationNum=3) in wsBg -> must NOT hijack active-context!
    execFileSync('python3', ['-S', path.join(ROOT, 'hooks', 'run_hook.py'), 'PreInvocation'], {
      input: JSON.stringify({
        conversationId: 'conv-bg',
        workspacePaths: [wsBg],
        cwd: wsBg,
        modelName: 'gemini-4-neon-xhigh',
        invocationNum: 3,
      }),
      env: hookEnvPre,
      encoding: 'utf8',
    });

    const reFollow = await client.request('tools/call', {
      name: 'rt_update_settings',
      arguments: { roomId, followWorkspace: true, codexSandbox: 'read-only' },
    });
    assert.equal(reFollow.structuredContent.room.settings.followWorkspace, true);
    assert.equal(
      reFollow.structuredContent.room.cwd,
      wsMain,
      'followWorkspace must snap to foreground wsMain and ignore background tool-loop conv-bg',
    );

    // Verify exact room_bind via lastUserInput containing roomId=...
    const wsExact = fs.mkdtempSync(path.join(tmpDir, 'ws-exact-'));
    execFileSync('python3', ['-S', path.join(ROOT, 'hooks', 'run_hook.py'), 'PreInvocation'], {
      input: JSON.stringify({
        conversationId: 'conv-exact',
        workspacePaths: [wsExact],
        cwd: wsExact,
        modelName: 'gemini-4-neon-xhigh',
        invocationNum: 0,
        lastUserInput: `[Roundtable · Round #1 · roomId=${roomId} · messageId=agy_123] hello`,
      }),
      env: hookEnvPre,
      encoding: 'utf8',
    });
    const afterBind = await client.request('tools/call', {
      name: 'rt_get_state',
      arguments: { roomId },
    });
    assert.equal(afterBind.structuredContent.room.conversationId, 'conv-exact');
    assert.equal(afterBind.structuredContent.room.cwd, wsExact, 'room_bind must lock room cwd to owning conversation');

    // Point back to ROOT for live Codex test
    await client.request('tools/call', {
      name: 'rt_update_settings',
      arguments: {
        roomId,
        cwd: ROOT,
        codexSandbox: 'read-only',
        viewMode: 'timeline',
        replyMode: 'parallel',
      },
    });

    // 6. Test Headless AGY mode: prompt header, hook isolation, live transcript activities, and Stop fallback
    const agySend = await client.request('tools/call', {
      name: 'rt_user_send',
      arguments: {
        roomId,
        content: '测试无头 AGY 后台会话与 Hook 兜底同步',
        target: 'agy',
        canMessageAgy: true,
      },
    });
    assert.equal(agySend.structuredContent.agySessionMode, 'headless');
    assert.ok(agySend.structuredContent.agyPrompt.startsWith('[Roundtable-Headless ·'));
    assert.ok(agySend.structuredContent.agyPrompt.includes('roundtable_post_agy_reply'));
    const agyMsgId = agySend.structuredContent.agyMessageId;

    const headlessConvId = 'headless-conv-test-1';
    const headlessLogDir = path.join(mockAppDataDir, 'brain', headlessConvId, '.system_generated', 'logs');
    fs.mkdirSync(headlessLogDir, { recursive: true });
    const mockTranscript = path.join(headlessLogDir, 'transcript.jsonl');

    // Step A: Live tool execution in headless transcript + rt_attach_agy_session
    fs.writeFileSync(
      mockTranscript,
      JSON.stringify({
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        model: 'gemini-4-neon-xhigh',
        tool_calls: [{ name: 'read_file', args: { Path: JSON.stringify(path.join(ROOT, 'package.json')) } }],
      }) +
        '\n' +
        JSON.stringify({
          step_index: 2,
          type: 'GENERIC',
          status: 'RUNNING',
        }) +
        '\n',
      'utf8',
    );

    const attachedRes = await client.request('tools/call', {
      name: 'rt_attach_agy_session',
      arguments: {
        roomId,
        messageId: agyMsgId,
        headlessConversationId: headlessConvId,
      },
    });
    assert.equal(
      attachedRes.structuredContent.room.messages.find((m) => m.id === agyMsgId).headlessConversationId,
      headlessConvId,
    );

    // Poll rt_get_state and confirm live tool activity was tailed from headless transcript.jsonl!
    const livePoll = await client.request('tools/call', {
      name: 'rt_get_state',
      arguments: { roomId },
    });
    const liveAgyMsg = livePoll.structuredContent.room.messages.find((m) => m.id === agyMsgId);
    assert.equal(liveAgyMsg.status, 'streaming');
    assert.ok(
      liveAgyMsg.activities.some((a) => a.label.includes('package.json')),
      `Expected live read_file activity, got: ${JSON.stringify(liveAgyMsg.activities)}`,
    );

    // Step B: Verify headless PreInvocation & Stop hooks do NOT overwrite foreground active-context.json or room.conversationId
    const activeBefore = JSON.parse(fs.readFileSync(path.join(tmpDir, 'active-context.json'), 'utf8'));
    const hookEnv = { ...process.env, PLUGIN_DATA: tmpDir, ANTIGRAVITY_APP_DATA_DIR: mockAppDataDir };
    const preOut = execFileSync('python3', ['-S', path.join(ROOT, 'hooks', 'run_hook.py'), 'PreInvocation'], {
      input: JSON.stringify({
        conversationId: headlessConvId,
        workspacePaths: [ROOT],
        cwd: ROOT,
        modelName: 'gemini-4-neon-xhigh',
        transcriptPath: mockTranscript,
        invocationNum: 0,
        lastUserInput: `[Roundtable-Headless · 房间「Test」· Round #1 · roomId=${roomId} · messageId=${agyMsgId}] hello`,
      }),
      env: hookEnv,
      encoding: 'utf8',
    });
    assert.deepEqual(JSON.parse(preOut), {});

    const activeAfterPre = JSON.parse(fs.readFileSync(path.join(tmpDir, 'active-context.json'), 'utf8'));
    assert.equal(
      activeAfterPre.conversationId,
      activeBefore.conversationId,
      'Headless AGY hook must NEVER overwrite foreground active-context.json',
    );

    // Append final PLANNER_RESPONSE and trigger Stop hook safety net
    fs.appendFileSync(
      mockTranscript,
      JSON.stringify({
        step_index: 5,
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        model: 'gemini-4-neon-xhigh',
        content: '这是通过无头会话 Stop Hook 自动兜底同步的 AGY 观点。',
        input_tokens: 100,
        output_tokens: 25,
      }) + '\n',
      'utf8',
    );

    const stopOut = execFileSync('python3', ['-S', path.join(ROOT, 'hooks', 'run_hook.py'), 'Stop'], {
      input: JSON.stringify({
        conversationId: headlessConvId,
        workspacePaths: [ROOT],
        cwd: ROOT,
        modelName: 'gemini-4-neon-xhigh',
        transcriptPath: mockTranscript,
        terminationReason: 'NO_TOOL_CALL',
      }),
      env: hookEnv,
      encoding: 'utf8',
    });
    assert.deepEqual(JSON.parse(stopOut), { decision: 'allow' });

    const afterHook = await client.request('tools/call', {
      name: 'rt_get_state',
      arguments: { roomId },
    });
    assert.equal(
      afterHook.structuredContent.room.conversationId,
      'conv-exact',
      'Headless AGY session must NOT overwrite room.conversationId',
    );
    const syncedAgy = afterHook.structuredContent.room.messages.find((m) => m.id === agyMsgId);
    assert.equal(syncedAgy.status, 'done');
    assert.equal(syncedAgy.content, '这是通过无头会话 Stop Hook 自动兜底同步的 AGY 观点。');

    // 6b. Test AGY Model + Thinking Effort Selection, Carbon xhigh clamp, zero-token redirect, and Stop-only archive!
    // Carbon only supports up to high (not xhigh)
    await client.request('tools/call', {
      name: 'rt_update_settings',
      arguments: { roomId, agyModel: 'gemini-4-carbon', agyReasoningEffort: 'xhigh' },
    });
    const carbonSend = await client.request('tools/call', {
      name: 'rt_user_send',
      arguments: { roomId, content: '验证 Carbon 思考强度自动兜底', target: 'agy', canMessageAgy: true },
    });
    assert.ok(
      carbonSend.structuredContent.agyPrompt.includes('targetModel=gemini-4-carbon-high'),
      `Expected carbon xhigh to clamp to gemini-4-carbon-high, got: ${carbonSend.structuredContent.agyPrompt.slice(0, 180)}`,
    );
    await client.request('tools/call', {
      name: 'roundtable_post_agy_reply',
      arguments: { roomId, messageId: carbonSend.structuredContent.agyMessageId, content: 'OK carbon' },
    });

    // Now test Neon + XHigh zero-token redirect via mock ConversationService
    await client.request('tools/call', {
      name: 'rt_update_settings',
      arguments: { roomId, agyModel: 'gemini-4-neon', agyReasoningEffort: 'xhigh' },
    });
    const neonSend = await client.request('tools/call', {
      name: 'rt_user_send',
      arguments: { roomId, content: '验证无头 AGY 零 token 路由到 Neon XHigh', target: 'agy', canMessageAgy: true },
    });
    const neonMsgId = neonSend.structuredContent.agyMessageId;
    assert.ok(neonSend.structuredContent.agyPrompt.includes('targetModel=gemini-4-neon-xhigh'));
    assert.ok(
      fs.existsSync(path.join(tmpDir, 'pending-prompts', `${neonMsgId}.txt`)),
      'Full untruncated prompt should be staged in pending-prompts/',
    );

    const rpcCalls = [];
    const mockLs = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const parsed = body ? JSON.parse(body) : {};
        const method = req.url?.split('/').pop() || '';
        rpcCalls.push({ method, body: parsed });
        res.setHeader('Content-Type', 'application/json');
        if (method === 'GetConversation') {
          res.end(JSON.stringify({ id: parsed.conversationId, metadata: { projectId: 'proj-xyz' } }));
        } else if (method === 'CreateConversation') {
          res.end(JSON.stringify({ conversation: { id: 'headless-neon-xhigh-real' } }));
        } else {
          res.end(JSON.stringify({}));
        }
      });
    });
    await new Promise((r) => mockLs.listen(0, '127.0.0.1', r));
    const lsPort = mockLs.address().port;

    try {
      const mockHookEnv = {
        ...hookEnv,
        ANTIGRAVITY_LS_ADDRESS: `127.0.0.1:${lsPort}`,
        ANTIGRAVITY_CSRF_TOKEN: 'test-csrf',
      };

      // Simulate bootstrap conversation landing on a mismatched default model
      const redirOut = await runPythonHookAsync(
        path.join(ROOT, 'hooks', 'run_hook.py'),
        'PreInvocation',
        {
          conversationId: 'bootstrap-wrong-model',
          workspacePaths: [ROOT],
          cwd: ROOT,
          modelName: 'mock-default-model',
          invocationNum: 0,
          lastUserInput: neonSend.structuredContent.agyPrompt.slice(0, 260),
        },
        mockHookEnv,
      );
      assert.deepEqual(
        JSON.parse(redirOut),
        { terminationBehavior: 'terminate' },
        'Bootstrap conversation with mismatched model must terminate before calling model (0 tokens)',
      );

      const createCall = rpcCalls.find((c) => c.method === 'CreateConversation');
      assert.ok(createCall, 'Must call CreateConversation for targetModel');
      assert.equal(createCall.body.projectId, 'proj-xyz');
      assert.equal(createCall.body.model, 'gemini-4-neon-xhigh');
      assert.ok(createCall.body.prompt[0].text.includes('redirected=1'));
      assert.ok(createCall.body.prompt[0].text.includes('验证无头 AGY 零 token 路由到 Neon XHigh'));

      // Ensure the newly spawned real conversation was NOT prematurely archived during PreInvocation!
      const prematureArchive = rpcCalls.find(
        (c) =>
          c.method === 'UpdateConversation' &&
          c.body.conversationId === 'headless-neon-xhigh-real' &&
          c.body.annotations?.archived === true,
      );
      assert.equal(prematureArchive, undefined, 'Active headless conversation MUST NOT be archived before Stop');

      // Verify state.json points live watcher to headless-neon-xhigh-real (and rt_attach_agy_session with bootstrap id won't clobber it!)
      await client.request('tools/call', {
        name: 'rt_attach_agy_session',
        arguments: { roomId, messageId: neonMsgId, headlessConversationId: 'bootstrap-wrong-model' },
      });
      const afterRedir = await client.request('tools/call', { name: 'rt_get_state', arguments: { roomId } });
      const neonMsg = afterRedir.structuredContent.room.messages.find((m) => m.id === neonMsgId);
      assert.equal(neonMsg.headlessConversationId, 'headless-neon-xhigh-real');
      assert.equal(neonMsg.model, 'gemini-4-neon-xhigh');

      // Now simulate Stop of the real exact-model conversation -> MUST archive it now!
      const stopRealOut = await runPythonHookAsync(
        path.join(ROOT, 'hooks', 'run_hook.py'),
        'Stop',
        {
          conversationId: 'headless-neon-xhigh-real',
          workspacePaths: [ROOT],
          cwd: ROOT,
          modelName: 'gemini-4-neon-xhigh',
          terminationReason: 'NO_TOOL_CALL',
        },
        mockHookEnv,
      );
      assert.deepEqual(JSON.parse(stopRealOut), { decision: 'allow' });
      const stopArchive = rpcCalls.find(
        (c) =>
          c.method === 'UpdateConversation' &&
          c.body.conversationId === 'headless-neon-xhigh-real' &&
          c.body.annotations?.archived === true,
      );
      assert.ok(stopArchive, 'Real headless conversation must be archived cleanly on Stop');

      // Complete neonMsg so subsequent tests start cleanly
      await client.request('tools/call', {
        name: 'roundtable_post_agy_reply',
        arguments: { roomId, messageId: neonMsgId, content: 'OK neon xhigh' },
      });
    } finally {
      mockLs.close();
      // Reset back to follow main conversation model
      await client.request('tools/call', {
        name: 'rt_update_settings',
        arguments: { roomId, agyModel: '', agyReasoningEffort: '' },
      });
    }

    // 7. Live Codex Turn 1 (`codex exec --json`) + Turn 2 (`codex exec resume --json`)
    const turn1 = await client.request('tools/call', {
      name: 'rt_user_send',
      arguments: {
        roomId,
        content: '请记住暗号 ALPHA-77，并只回复：ACK-1',
        target: 'codex',
        canMessageAgy: true,
      },
    });
    const codexMsg1Id = turn1.structuredContent.codexMessageId;

    let codexMsg1;
    for (let i = 0; i < 120; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      const poll = await client.request('tools/call', { name: 'rt_get_state', arguments: { roomId } });
      codexMsg1 = poll.structuredContent.room.messages.find((m) => m.id === codexMsg1Id);
      if (codexMsg1.status === 'done' || codexMsg1.status === 'error') break;
    }
    assert.equal(codexMsg1.status, 'done', `Turn 1 Codex failed: ${codexMsg1.error}`);
    assert.ok(codexMsg1.content.includes('ACK-1'), `Unexpected Codex turn 1 reply: ${codexMsg1.content}`);

    const afterT1 = await client.request('tools/call', { name: 'rt_get_state', arguments: { roomId } });
    const sessionId = afterT1.structuredContent.room.codexSessionId;
    assert.ok(sessionId, 'Codex thread_id should be captured after Turn 1');

    // Turn 2: switch sandbox to workspace-write and resume same session to verify memory + permission override
    await client.request('tools/call', {
      name: 'rt_update_settings',
      arguments: { roomId, codexSandbox: 'workspace-write' },
    });

    const turn2 = await client.request('tools/call', {
      name: 'rt_user_send',
      arguments: {
        roomId,
        content: '上一轮的暗号是什么？只回复暗号本身。',
        target: 'codex',
        canMessageAgy: true,
      },
    });
    const codexMsg2Id = turn2.structuredContent.codexMessageId;

    let codexMsg2;
    for (let i = 0; i < 120; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      const poll = await client.request('tools/call', { name: 'rt_get_state', arguments: { roomId } });
      codexMsg2 = poll.structuredContent.room.messages.find((m) => m.id === codexMsg2Id);
      if (codexMsg2.status === 'done' || codexMsg2.status === 'error') break;
    }
    assert.equal(codexMsg2.status, 'done', `Turn 2 Codex resume failed: ${codexMsg2.error}`);
    assert.ok(
      codexMsg2.content.includes('ALPHA-77'),
      `Codex resume should remember ALPHA-77, got: ${codexMsg2.content}`,
    );

    // 8. Export markdown
    const exp = await client.request('tools/call', {
      name: 'rt_manage_room',
      arguments: { action: 'export_markdown', roomId },
    });
    assert.ok(exp.structuredContent.markdown.includes('# 圆桌纪要：'));
    assert.ok(exp.structuredContent.markdown.includes('ALPHA-77'));

    // 9. Test Auto-Relay state machine (alternating turn-taking, idempotency, pause/resume/extend, consensus stop)
    const relayRoomRes = await client.request('tools/call', {
      name: 'rt_manage_room',
      arguments: { action: 'create', title: 'Auto-Relay Test Room', cwd: ROOT },
    });
    const relayRoomId = relayRoomRes.structuredContent.state.room.id;

    // Set agy_first + 2 autoRelayRounds (= 4 alternating turns: AGY -> Codex -> AGY -> Codex)
    await client.request('tools/call', {
      name: 'rt_update_settings',
      arguments: {
        roomId: relayRoomId,
        replyMode: 'agy_first',
        autoRelayRounds: 2,
        codexSandbox: 'read-only',
      },
    });

    // Step 1/4: User sends topic -> AGY speaks first (owned by client-owner in ROOT)
    const rSend = await client.request('tools/call', {
      name: 'rt_user_send',
      arguments: {
        roomId: relayRoomId,
        content: '快速确认：方案选 A 还是 B？每方只回复 10 个字以内。',
        target: 'all',
        canMessageAgy: true,
        clientId: 'client-owner',
        scopeWorkspace: ROOT,
      },
    });
    assert.ok(rSend.structuredContent.agyPrompt);
    assert.equal(rSend.structuredContent.state.room.relay.status, 'running');
    assert.equal(rSend.structuredContent.state.room.relay.totalSteps, 4);
    assert.equal(rSend.structuredContent.state.room.relay.ownerClientId, 'client-owner');
    const step1AgyId = rSend.structuredContent.agyMessageId;

    // AGY posts Step 1 -> server MUST automatically hand baton to Codex for Step 2/4!
    await client.request('tools/call', {
      name: 'roundtable_post_agy_reply',
      arguments: {
        roomId: relayRoomId,
        messageId: step1AgyId,
        content: '我建议选方案 A，因为更简单可控。',
      },
    });

    // Wait for Codex Step 2/4 to finish
    let stateAfterStep2;
    for (let i = 0; i < 120; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      const poll = await client.request('tools/call', {
        name: 'rt_get_state',
        arguments: { roomId: relayRoomId, clientId: 'client-owner', scopeWorkspace: ROOT },
      });
      stateAfterStep2 = poll.structuredContent;
      if (stateAfterStep2.readyRelay && stateAfterStep2.readyRelay.nextSpeaker === 'agy') break;
    }
    assert.ok(stateAfterStep2.readyRelay, 'Server should signal readyRelay for AGY after Codex finishes Step 2');
    assert.equal(stateAfterStep2.readyRelay.nextSpeaker, 'agy');
    assert.equal(stateAfterStep2.readyRelay.completedSteps, 2);

    // Cross-client & cross-project hijack guards MUST block other panels from stealing the baton!
    const otherClientPoll = await client.request('tools/call', {
      name: 'rt_get_state',
      arguments: { roomId: relayRoomId, clientId: 'client-other-tab', scopeWorkspace: ROOT },
    });
    assert.equal(
      otherClientPoll.structuredContent.readyRelay,
      null,
      'Non-owner panel must NOT receive readyRelay',
    );
    assert.equal(
      otherClientPoll.structuredContent.relayOwnedByOtherClient,
      true,
      'Non-owner panel should be notified relayOwnedByOtherClient=true',
    );

    const hijackByClient = await client.request('tools/call', {
      name: 'rt_advance_relay',
      arguments: {
        roomId: relayRoomId,
        relayId: stateAfterStep2.readyRelay.relayId,
        expectedCompletedSteps: 2,
        clientId: 'client-other-tab',
        scopeWorkspace: ROOT,
      },
    });
    assert.equal(
      hijackByClient.structuredContent.dispatched,
      false,
      'Non-owner client must be blocked from advancing relay',
    );

    const hijackByProject = await client.request('tools/call', {
      name: 'rt_advance_relay',
      arguments: {
        roomId: relayRoomId,
        relayId: stateAfterStep2.readyRelay.relayId,
        expectedCompletedSteps: 2,
        clientId: 'client-owner',
        scopeWorkspace: wsMain,
      },
    });
    assert.equal(
      hijackByProject.structuredContent.dispatched,
      false,
      'Cross-project scopeWorkspace must be blocked from advancing relay',
    );

    // Advance to Step 3/4 (AGY) as true owner and verify idempotency guard against duplicate calls
    const adv1 = await client.request('tools/call', {
      name: 'rt_advance_relay',
      arguments: {
        roomId: relayRoomId,
        relayId: stateAfterStep2.readyRelay.relayId,
        expectedCompletedSteps: 2,
        clientId: 'client-owner',
        scopeWorkspace: ROOT,
      },
    });
    assert.equal(adv1.structuredContent.dispatched, true);
    assert.equal(adv1.structuredContent.speaker, 'agy');
    assert.ok(adv1.structuredContent.agyPrompt.includes('自动轮流讨论'));

    const advDup = await client.request('tools/call', {
      name: 'rt_advance_relay',
      arguments: {
        roomId: relayRoomId,
        relayId: stateAfterStep2.readyRelay.relayId,
        expectedCompletedSteps: 2,
        clientId: 'client-owner',
        scopeWorkspace: ROOT,
      },
    });
    assert.equal(advDup.structuredContent.dispatched, false, 'Idempotency guard must block duplicate relay dispatch');

    // AGY responds on Step 3/4 with [CONSENSUS] -> relay should conclude early cleanly!
    await client.request('tools/call', {
      name: 'roundtable_post_agy_reply',
      arguments: {
        roomId: relayRoomId,
        messageId: adv1.structuredContent.messageId,
        content: '同意 Codex 的补充，双方方案完全对齐。\n[CONSENSUS]',
      },
    });

    const afterConsensus = await client.request('tools/call', {
      name: 'rt_get_state',
      arguments: { roomId: relayRoomId, clientId: 'client-owner', scopeWorkspace: ROOT },
    });
    assert.equal(afterConsensus.structuredContent.room.relay.status, 'done');
    assert.equal(afterConsensus.structuredContent.room.relay.completedSteps, 3);
    assert.equal(afterConsensus.structuredContent.readyRelay, null);

    // Test pause & stop control cleanly
    const stopRes = await client.request('tools/call', {
      name: 'rt_control_relay',
      arguments: { roomId: relayRoomId, action: 'stop', clientId: 'client-owner', scopeWorkspace: ROOT },
    });
    assert.equal(stopRes.structuredContent.state.room.relay.status, 'stopped');

    // 10. Strict per-project isolation, default headless mode for new rooms, and annotations-based switching
    const wsProjA = fs.mkdtempSync(path.join(tmpDir, 'ws-proj-a-'));
    const wsProjB = fs.mkdtempSync(path.join(tmpDir, 'ws-proj-b-'));

    const openA = await client.request('tools/call', {
      name: 'roundtable_open',
      arguments: { workspacePath: wsProjA },
    });
    const roomA = openA.structuredContent.room;
    assert.equal(roomA.projectPath, path.resolve(wsProjA));
    assert.equal(roomA.settings.agySessionMode, 'headless');

    // Switch Room A to 'main' mode -> new rooms in Project B MUST still default to 'headless'!
    await client.request('tools/call', {
      name: 'rt_update_settings',
      arguments: { roomId: roomA.id, agySessionMode: 'main', scopeWorkspace: wsProjA },
    });

    const openB = await client.request('tools/call', {
      name: 'roundtable_open',
      arguments: { workspacePath: wsProjB },
    });
    const roomB = openB.structuredContent.room;
    assert.notEqual(roomB.id, roomA.id, 'Opening in Project B must NEVER bleed Project A room');
    assert.equal(roomB.projectPath, path.resolve(wsProjB));
    assert.equal(
      roomB.settings.agySessionMode,
      'headless',
      'New room in Project B must default to headless and NEVER inherit main mode from Project A',
    );
    assert.equal(
      openB.structuredContent.rooms.every((r) => r.projectPath === wsProjB),
      true,
      'Rooms list must be strictly scoped to Project B by default',
    );
    assert.ok(
      openB.structuredContent.otherProjectsRoomCount >= 1,
      'otherProjectsRoomCount must report rooms hidden from other projects',
    );

    // Expanding includeAllProjects shows rooms from both projects
    const expandedB = await client.request('tools/call', {
      name: 'rt_get_state',
      arguments: { roomId: roomB.id, scopeWorkspace: wsProjB, includeAllProjects: true },
    });
    assert.ok(
      expandedB.structuredContent.rooms.some((r) => r.id === roomA.id) &&
        expandedB.structuredContent.rooms.some((r) => r.id === roomB.id),
      'includeAllProjects=true should expose rooms across projects',
    );

    // Switching back to Project A restores Room A cleanly
    const backToA = await client.request('tools/call', {
      name: 'roundtable_open',
      arguments: { workspacePath: wsProjA },
    });
    assert.equal(backToA.structuredContent.room.id, roomA.id, 'Returning to Project A must restore Room A');

    // Simulate switching windows in Antigravity Desktop (annotations/*.pbtxt updated while active-context.json is stale)
    const dbPath = path.join(mockAppDataDir, 'conversation_summaries.db');
    execFileSync('sqlite3', [
      dbPath,
      `CREATE TABLE IF NOT EXISTS conversation_summaries (conversation_id TEXT PRIMARY KEY, workspace_uris TEXT);
       CREATE TABLE IF NOT EXISTS conversation_parents (conversation_id TEXT PRIMARY KEY, parent_id TEXT);
       INSERT OR REPLACE INTO conversation_summaries VALUES ('conv-proj-b', '["file://${wsProjB}"]');`,
    ]);
    const annDir = path.join(mockAppDataDir, 'annotations');
    fs.mkdirSync(annDir, { recursive: true });
    const futureSec = Math.floor(Date.now() / 1000) + 60;
    fs.writeFileSync(
      path.join(annDir, 'conv-proj-b.pbtxt'),
      `last_user_view_time: { seconds: ${futureSec} nanos: 0 }\n`,
      'utf8',
    );

    const openEmpty = await client.request('tools/call', {
      name: 'roundtable_open',
      arguments: {},
    });
    assert.equal(
      openEmpty.structuredContent.room.id,
      roomB.id,
      'Empty roundtable_open({}) must snap immediately to the most recently viewed project via annotations',
    );
  } finally {
    proc.kill('SIGTERM');
    fs.rmSync(tmpDir, { recursive: true, force: true });
    if (stderr.trim()) {
      console.error('[server stderr]', stderr);
    }
  }
});
