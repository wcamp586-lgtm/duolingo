// 离线验证 run-french-cycle.js 的退出码与停滞看门狗：
// 0 正常；10 节点级阻塞透传；30 日志 10 分钟不增长由看门狗触发。
// 不联网、不用 profile/；日志写临时目录（FRENCH_CYCLE_LOG_DIR）。
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

let pass = 0, fail = 0;
const t = async (name, fn) => {
  try { await fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + ' -> ' + e.message); }
};

function runCycle(stubBody, extraEnv = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-cycle-'));
  const stub = path.join(dir, 'stub-runner.js');
  fs.writeFileSync(stub, stubBody);
  const result = spawnSync(process.execPath, ['run-french-cycle.js', '1', '1'], {
    cwd: __dirname,
    encoding: 'utf8',
    timeout: 30000,
    env: { ...process.env, FRENCH_CYCLE_RUNNER: stub, FRENCH_CYCLE_LOG_DIR: dir, ...extraEnv },
  });
  const logName = fs.readdirSync(dir).find((f) => f.startsWith('auto-cycle-fr-'));
  const text = logName ? fs.readFileSync(path.join(dir, logName), 'utf8') : '';
  return { status: result.status, text, dir };
}

(async () => {
  await t('子进程正常退出 0 → 包装器 0，日志有 RUN_END', async () => {
    const r = runCycle("console.log('STUB_OK');process.exit(0);");
    assert.equal(r.status, 0);
    assert.match(r.text, /RUN_END/);
    assert.match(r.text, /"reason":"runner-exited"/);
  });

  await t('子进程节点级阻塞退出 10 → 包装器透传 10', async () => {
    const r = runCycle("console.log('BLOCKED 节点卡住');process.exit(10);");
    assert.equal(r.status, 10);
    assert.match(r.text, /BLOCKED 节点卡住/);
    assert.match(r.text, /"code":10/);
  });

  await t('日志 10 分钟（测试用 2 秒）不增长 → RUN_STALL 且退出 30', async () => {
    const r = runCycle("console.log('STUB_HANG');setInterval(() => {}, 1000);", { FRENCH_CYCLE_STALL_MS: '2000' });
    assert.equal(r.status, 30);
    assert.match(r.text, /RUN_STALL idleMs=/);
    assert.match(r.text, /"reason":"stall-watchdog"/);
  });

  console.log(`结果: ${pass} 通过, ${fail} 失败`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
