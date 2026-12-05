// 结算超时落盘：只验证取证内容（截图/按钮/URL/最近 60 秒请求/结算提交候选），不改超时逻辑。
// 不联网、不使用 profile/：page 全 mock，诊断写到临时目录。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'duo-diag-'));
process.env.DUO_DIAG_DIR = TMP;

const autoRunner = require('./auto-runner.js');

const page = {
  url: () => 'https://www.duolingo.com/lesson/unit/105/level/6',
  async screenshot({ path: p }) { fs.writeFileSync(p, 'png'); },
  async evaluate(fn) {
    const src = String(fn);
    if (src.includes('querySelectorAll')) {
      return [
        { test: 'player-next', text: '继续' },
        { test: '', text: '结束课程' },
      ];
    }
    return 'Choisissez la bonne réponse.';
  },
};

async function main() {
  let pass = 0, fail = 0;
  const t = async (name, fn) => {
    try { await fn(); pass++; console.log('  ✓ ' + name); }
    catch (e) { fail++; console.log('  ✗ ' + name + ' -> ' + e.message); }
  };

  // 两条 60 秒内的请求（含结算提交）+ 一条 120 秒前的旧请求（应被过滤）
  autoRunner.noteRequest({ method: 'POST', path: '/2023-05-23/sessions/abc/complete', status: 204 });
  autoRunner.noteRequest({ method: 'GET', path: '/2023-05-23/users/769346152', error: 'net::ERR_CONNECTION_RESET' });
  autoRunner.recentRequests.push({ at: Date.now() - 120000, method: 'GET', path: '/old/should-be-filtered', status: 200 });

  await t('超时诊断写出 reason/phase/URL/按钮/data-test', async () => {
    const dir = await autoRunner.dumpSettleTimeoutDiag(page, { phase: 'lesson-feedback-timeout', answered: 3 });
    const info = JSON.parse(fs.readFileSync(path.join(dir, 'info.json'), 'utf8'));
    assert.equal(info.reason, 'settle-timeout');
    assert.equal(info.phase, 'lesson-feedback-timeout');
    assert.equal(info.answered, 3);
    assert.equal(info.url, 'https://www.duolingo.com/lesson/unit/105/level/6');
    assert.ok(info.buttons.some((b) => b.test === 'player-next'), '应记录按钮 data-test');
    assert.equal(info.body, 'Choisissez la bonne réponse.');
    assert.ok(fs.existsSync(path.join(dir, 'screen.png')), '应写出截图');
    assert.equal(fs.existsSync(path.join(TMP, path.basename(dir), 'screen.png')), true, '诊断应写在 DUO_DIAG_DIR 下');
  });

  await t('最近请求：只保留 60 秒内，标注 secAgo/status/error，并单列结算提交候选', async () => {
    const dirs = fs.readdirSync(TMP).sort();
    const dir = path.join(TMP, dirs[dirs.length - 1]);
    const info = JSON.parse(fs.readFileSync(path.join(dir, 'info.json'), 'utf8'));
    assert.equal(info.recentRequests.length, 2, '应过滤掉 120 秒前的旧请求');
    assert.ok(info.recentRequests.every((r) => Number.isInteger(r.secAgo)), '每条都应有 secAgo');
    const submit = info.submitCandidates.map((r) => r.path);
    assert.deepEqual(submit, ['/2023-05-23/sessions/abc/complete'], '应单列出结算提交请求');
    assert.ok(info.recentRequests.some((r) => r.error === 'net::ERR_CONNECTION_RESET'), '失败请求要保留 error');
  });

  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(`结果: ${pass} 通过, ${fail} 失败`);
  process.exit(fail ? 1 : 0);
}

main().catch((error) => {
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) {}
  console.error(error);
  process.exit(1);
});
