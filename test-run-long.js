// 离线验证 run-long.sh 自测覆盖：续段、10/30 重启、同节点二次停止、20 立即停、启动检查失败。
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');

const r = spawnSync('bash', ['run-long.sh', '1', '96', '--self-test'], { cwd: __dirname, encoding: 'utf8' });
assert.equal(r.status, 0, (r.stdout || '') + (r.stderr || ''));
const out = r.stdout || '';
for (const want of ['0 且有时间 → continue', '10 新节点 → restart-same', '30 新节点 → restart-same',
  '10 同一节点两次 → stop', '20 → 立即停', '启动检查：RUN_START+ENTRY 算就绪',
  '启动检查：3 分钟内无 ENTRY 判失败', '首次启动需要复制到 runs/', '副本内 RUN_LONG_COPY=1 不再复制自己']) {
  assert.ok(out.includes(want), '缺少用例：' + want);
}
const okCount = (out.match(/✓/g) || []).length;
assert.ok(okCount >= 10, '通过项太少：' + okCount);
console.log('  ✓ run-long.sh self-test 覆盖续段/重启/停止/启动检查（' + okCount + ' 项）');
console.log('结果: 1 通过, 0 失败');
