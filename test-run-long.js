// 离线验证 run-long.sh 自测覆盖：续段、10/30 重启、同节点二次停止、20 立即停、启动检查失败。
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');

const r = spawnSync('bash', ['run-long.sh', '1', '96', '--self-test'], { cwd: __dirname, encoding: 'utf8' });
assert.equal(r.status, 0, (r.stdout || '') + (r.stderr || ''));
const out = r.stdout || '';
for (const want of ['0 且有时间 → continue', '10 新节点 → restart-same', '30 新节点 → restart-same',
  '10 同一节点两次 → stop', '20 → 立即停', '启动检查：RUN_START+ENTRY 算就绪',
  '启动检查：3 分钟内无 ENTRY 判失败', '首次启动需要复制到 runs/', '副本内 RUN_LONG_COPY=1 不再复制自己', '同一节点但状态推进', '阻塞键取自 BLOCK_KEY', '退出码：跑满 time-up → 0', '退出码：同一阻塞两次 → 10', '退出码：账号安全 → 20', '退出码：段异常退出 → 33', '退出码：连续短段 → 34', '退出码：重启上限 → 35', '重启保护：连续 2 段 < 5 分钟 → 停', '网络退避：第 2 次 300s', '启动失败归类：net::ERR_* → network', '启动失败归类：HTTP 429 → security（不重试）']) {
  assert.ok(out.includes(want), '缺少用例：' + want);
}
// 回归：副本 exec 必须转发第三个参数（曾漏传导致 --notify-test 变成真刷课），且测试分支必须在复制之前。
const src = require('node:fs').readFileSync(require('node:path').join(__dirname, 'run-long.sh'), 'utf8');
assert.ok(/exec bash "\$RUN_COPY" "\$TOTAL_MIN" "\$FROM_UNIT" "\$\{SELF_TEST:-\}"/.test(src), '副本 exec 必须转发 --notify-test');
assert.ok(src.indexOf('--notify-test') < src.indexOf('RUN_LONG_COPY=1 exec bash'), '--notify-test 必须在复制副本之前处理');
const okCount = (out.match(/✓/g) || []).length;
assert.ok(okCount >= 10, '通过项太少：' + okCount);
console.log('  ✓ run-long.sh self-test 覆盖续段/重启/停止/启动检查（' + okCount + ' 项）');
console.log('结果: 1 通过, 0 失败');
