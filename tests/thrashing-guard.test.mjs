import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  handleThrashingPreTool,
  handleThrashingPostTool,
  handleThrashingPreInvocation,
} from '../hooks/thrashing-guard.mjs';

const CFG = { thrashingGuardEnabled: true, lang: 'ru' };

function withTempState(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'burncap-thrashing-'));
  const stateFile = path.join(dir, 'state.json');
  try {
    return fn(stateFile);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('thrashing-guard: 3rd edit warns, 4th denies, 5th force_asks, green test resets', () => {
  withTempState((stateFile) => {
    const convId = 'conv-edits';
    const editInput = {
      conversation_id: convId,
      tool_name: 'edit_file',
      tool_input: { Path: '/repo/src/app.ts' },
    };

    assert.equal(handleThrashingPreTool(editInput, { settings: CFG, stateFile }).decision, 'allow');
    assert.equal(handleThrashingPreTool(editInput, { settings: CFG, stateFile }).decision, 'allow');
    assert.equal(handleThrashingPreTool(editInput, { settings: CFG, stateFile }).decision, 'allow');

    // Stage 1 soft warning delivered on PreInvocation
    const preInv = handleThrashingPreInvocation({ conversation_id: convId }, { settings: CFG, stateFile });
    assert.equal(preInv.injectSteps?.length, 1);
    assert.match(preInv.injectSteps[0].content, /app\.ts/);

    // Stage 2: 4th edit denied
    const fourth = handleThrashingPreTool(editInput, { settings: CFG, stateFile });
    assert.equal(fourth.decision, 'deny');
    assert.match(fourth.reason, /burncap-thrashing/);

    // Stage 3: 5th edit force_ask
    const fifth = handleThrashingPreTool(editInput, { settings: CFG, stateFile });
    assert.equal(fifth.decision, 'force_ask');

    // Green test resets consecutive file edits
    handleThrashingPostTool(
      {
        conversation_id: convId,
        tool_input: { CommandLine: 'npm test' },
        exit_code: 0,
        tool_output: 'ok 10 passed',
      },
      { settings: CFG, stateFile },
    );
    assert.equal(handleThrashingPreTool(editInput, { settings: CFG, stateFile }).decision, 'allow');
  });
});

test('thrashing-guard: consecutive failed tests trigger warn -> deny -> force_ask', () => {
  withTempState((stateFile) => {
    const convId = 'conv-fail-tests';
    const failPost = {
      conversation_id: convId,
      tool_input: { CommandLine: 'npm test' },
      exit_code: 1,
      tool_output: 'Error: expected 1 to equal 2',
    };
    const runPre = {
      conversation_id: convId,
      tool_name: 'run_command',
      tool_input: { CommandLine: 'npm test' },
    };

    for (let i = 0; i < 3; i++) {
      handleThrashingPostTool(failPost, { settings: CFG, stateFile });
    }
    const warn = handleThrashingPreInvocation({ conversation_id: convId }, { settings: CFG, stateFile });
    assert.equal(warn.injectSteps?.length, 1);

    handleThrashingPostTool(failPost, { settings: CFG, stateFile });
    const denied = handleThrashingPreTool(runPre, { settings: CFG, stateFile });
    assert.equal(denied.decision, 'deny');

    const hard = handleThrashingPreTool(runPre, { settings: CFG, stateFile });
    assert.equal(hard.decision, 'force_ask');
  });
});

test('thrashing-guard: TOKEN DIET reminds on > 12 KB stdout and respects disabled setting', () => {
  withTempState((stateFile) => {
    const convId = 'conv-diet';
    handleThrashingPostTool(
      {
        conversation_id: convId,
        tool_input: { CommandLine: 'Get-Content app.log' },
        exit_code: 0,
        tool_output: 'x'.repeat(15_000),
      },
      { settings: CFG, stateFile, now: 1_000_000 },
    );

    const preInv = handleThrashingPreInvocation({ conversation_id: convId }, { settings: CFG, stateFile });
    assert.equal(preInv.injectSteps?.length, 1);
    assert.match(preInv.injectSteps[0].content, /TOKEN DIET/);

    // When disabled, returns allow/{}
    const off = handleThrashingPreTool(
      { conversation_id: convId, tool_name: 'edit_file', tool_input: { Path: '/repo/a.ts' } },
      { settings: { thrashingGuardEnabled: false }, stateFile },
    );
    assert.equal(off.decision, 'allow');
  });
});
