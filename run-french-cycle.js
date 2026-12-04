const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const minutes = Number(process.argv[2]);
const fromUnit = Number(process.argv[3]);
if (!Number.isInteger(minutes) || minutes < 1 || minutes > 300 ||
    !Number.isSafeInteger(fromUnit) || fromUnit < 0) {
  console.error('用法：node run-french-cycle.js <1–300 分钟> <起始单元>');
  process.exit(2);
}

const startedAt = Date.now();
const deadline = startedAt + minutes * 60_000;
const timestamp = new Date(startedAt).toISOString().replace(/[:.]/g, '-');
const logDir = process.env.FRENCH_CYCLE_LOG_DIR || __dirname;
const log = path.join(logDir, 'auto-cycle-fr-' + minutes + 'min-' + timestamp + '.log');
const fd = fs.openSync(log, 'wx');
const record = message => fs.writeSync(fd, message + '\n');
record('RUN_START start=' + new Date(startedAt).toISOString() +
  ' deadline=' + new Date(deadline).toISOString() + ' fromUnit=' + fromUnit);
console.log('log=' + log);

const runner = spawn(process.execPath, [
  process.env.FRENCH_CYCLE_RUNNER || 'auto-runner.js',
  '--cycle', '--expected-french', '--minutes', String(minutes),
  '--deadline-ms', String(deadline), '--from-section', '3', '--from-unit', String(fromUnit),
], { cwd: __dirname, stdio: ['ignore', fd, fd] });
let stopReason;
let forceStop;
let stalled = false;
function interrupt(reason) {
  if (stopReason) return;
  stopReason = reason;
  record('RUN_INTERRUPT reason=' + reason);
  runner.kill('SIGINT');
  forceStop = setTimeout(() => runner.kill('SIGKILL'), 10_000);
}

// 停滞看门狗：子进程日志连续 N 分钟没有新字节就 RUN_STALL 并杀掉，按 30 退出。
// 默认 10 分钟；测试用 FRENCH_CYCLE_STALL_MS 缩短。
const stallMs = Math.max(1000, Number(process.env.FRENCH_CYCLE_STALL_MS) || 10 * 60_000);
let lastSize = fs.statSync(log).size;
let lastGrowth = Date.now();
const watchdog = setInterval(() => {
  if (stopReason) return;
  let size = lastSize;
  try { size = fs.statSync(log).size; } catch (e) { return; }
  if (size !== lastSize) { lastSize = size; lastGrowth = Date.now(); return; }
  const idleMs = Date.now() - lastGrowth;
  if (idleMs >= stallMs) {
    stalled = true;
    record('RUN_STALL idleMs=' + idleMs + ' stallMs=' + stallMs);
    interrupt('stall-watchdog');
  }
}, Math.min(30_000, Math.max(500, Math.floor(stallMs / 4))));

// Allow a running lesson to settle, but bound the wait even if the browser hangs.
const expiry = setTimeout(() => interrupt('settlement-timeout'), deadline - Date.now() + 180_000);
process.on('SIGINT', () => interrupt('signal-SIGINT'));
process.on('SIGTERM', () => interrupt('signal-SIGTERM'));
runner.on('error', error => {
  record('RUN_SPAWN_ERROR ' + error.message);
});
runner.on('close', (code, signal) => {
  clearTimeout(expiry);
  clearTimeout(forceStop);
  clearInterval(watchdog);
  const lines = fs.readFileSync(log, 'utf8').trimEnd().split('\n');
  const outcome = lines.findLast(line => /^(STOP |BLOCKED |BROWSER_CLOSED |NODE_ENTRY_STOP |RUN_SPAWN_ERROR |RUN_STALL )/.test(line));
  const settled = lines.findLast(line => line.startsWith('SETTLED '));
  record('RUN_END ' + JSON.stringify({
    end: new Date().toISOString(),
    elapsedMs: Date.now() - startedAt,
    code, signal,
    reason: stalled ? 'stall-watchdog' : (stopReason || outcome || 'runner-exited'),
    lastSettlement: settled || null,
  }));
  fs.closeSync(fd);
  process.exitCode = stalled ? 30 : (code ?? 1);
});
