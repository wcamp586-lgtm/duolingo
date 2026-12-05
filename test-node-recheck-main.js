// 走 runner 主循环的集成用例（vm + mock，不联网、不用 profile/）：
// 1) solve() 内抛「无题页面停滞」但节点其实已推进（finished 增加/状态变 legendary）
//    → 必须记 SETTLE_AFTER_READBACK source=node-state，继续跑，不判阻塞；
// 2) 同样失败但节点没推进 → 复判 unconfirmed，计 NODE_FAIL，第二次后 SKIP_NODE，
//    单元仍有未验收节点 → BLOCK_KEY + 退出码 10。
// 复现的是 2026-12-05 的真实缺陷：基线在 solve 之后才采集，导致进课阶段失败时复判拿不到基线。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { URL } = require('node:url');

const COURSE_ID = 'DUOLINGO_FR_ZH-CN';
const NODE_ID = 'n1';

function makeCourse(state, finished) {
  return {
    id: COURSE_ID,
    pathSectioned: [{
      index: 3,
      type: 'learning',
      units: [{
        unitIndex: 104,
        levels: [{
          id: NODE_ID, type: 'skill', state,
          finishedSessions: finished, totalSessions: 1,
          debugName: 'Course Practice 102',
          pathLevelMetadata: { skillId: 's1', crownLevelIndex: 0 },
        }],
      }],
    }],
  };
}

function fakeResponse(url, data) {
  return {
    url: () => url,
    ok: () => true,
    status: () => 200,
    json: async () => data,
    request: () => ({ resourceType: () => 'fetch' }),
  };
}

async function run({ advances }) {
  const logs = [];
  const errors = [];
  let currentUrl = 'https://www.duolingo.com/learn';
  const handlers = [];
  let emitted = false;
  // 节点状态：初始 passed（传奇候选）；advances=true 时在 lesson 之后变 legendary
  let nodeState = 'passed';
  let finished = 0;
  let xp = 1000;

  const course = () => makeCourse(nodeState, finished);
  const userResp = fakeResponse('https://www.duolingo.com/2023-05-23/users/769346152', {
    currentCourse: makeCourse('passed', 0),
    totalXp: xp,
  });
  const sessionResp = fakeResponse('https://www.duolingo.com/2023-05-23/sessions/s1', {
    id: 's1', type: 'LEGENDARY_LEVEL', challenges: [], skillId: 's1', levelIndex: 0,
  });

  const locator = () => ({
    first() { return this; },
    count: async () => 0,
    isVisible: async () => false,
    isEnabled: async () => false,
    boundingBox: async () => null,
    click: async () => {},
    filter() { return this; },
    waitFor: async () => {},
    nth() { return this; },
    innerText: async () => '',
    evaluateAll: async () => [],
  });

  const page = {
    on(event, handler) { if (event === 'response') handlers.push(handler); },
    async goto(url) {
      currentUrl = url;
      if (!emitted && /\/learn/.test(url)) {
        emitted = true;
        for (const handler of handlers) await handler(userResp);
        for (const handler of handlers) await handler(sessionResp);
      }
    },
    url: () => currentUrl,
    async evaluate(fn) {
      const src = String(fn);
      if (src.includes('fields=currentCourse')) return { course: course(), xp };
      return '';
    },
    async waitForTimeout() {},
    async waitForURL() {},
    async reload() {},
    async screenshot() {},
    isClosed: () => false,
    async close() {},
    locator,
    mouse: { click: async () => {} },
  };
  const ctx = { pages: () => [page], async close() {} };

  const modules = {
    playwright: { chromium: { launchPersistentContext: async () => ctx } },
    'node:path': path,
    'node:fs': { existsSync: () => false, readFileSync: () => '' },
    './automation-policy.js': require('./automation-policy.js'),
    './core.js': require('./core.js'),
    './story-runner.js': { step: async () => ({ status: 'waiting' }) },
    './radio-tap.js': { run: async () => ({ status: 'not-match' }), readButtons: async () => null, waitPairing: async () => false },
    './radio-quiz.js': { run: async () => ({ status: 'done', answered: 0 }) },
    './lesson-runner.js': {
      step: async () => ({ status: 'waiting' }),
      readDom: async () => {
        // 节点在 lesson 里失败：advances=true 时服务端其实已经结算（finished+1、变 legendary）
        if (advances) { nodeState = 'legendary'; finished = 1; xp += 40; }
        throw new Error('无题页面停滞 60 秒：未知页面 url=/lesson');
      },
    },
    './lesson-guard.js': require('./lesson-guard.js'),
    './legendary-entry.js': {
      prepareByUrl: async () => ({ url: new URL('https://www.duolingo.com/lesson/unit/105/legendary/1') }),
      prepareByNode: async (p) => {
        // 真机会导航到传奇课 URL；mock 也要切 URL，否则 solve 看到 /learn 会直接返回
        await p.goto('https://www.duolingo.com/lesson/unit/105/legendary/1');
        return { url: new URL('https://www.duolingo.com/lesson/unit/105/legendary/1') };
      },
      findCourseLevel: (c, slot) => {
        for (const s of c.pathSectioned || []) {
          if (s.index !== slot.sectionIndex) continue;
          for (const u of s.units || []) {
            if (u.unitIndex !== slot.unitIndex) continue;
            return (u.levels || []).find((l) => l.id === slot.id) || null;
          }
        }
        return null;
      },
      LEARN: /^https:\/\/www\.duolingo\.com\/learn(?:[/?#]|$)/,
      ORIGIN: 'https://www.duolingo.com',
    },
  };
  const mockRequire = (name) => {
    if (!(name in modules)) throw new Error('unexpected require: ' + name);
    return modules[name];
  };
  const module = { exports: {} };
  mockRequire.main = module;
  const sandboxProcess = {
    argv: ['node', 'auto-runner.js', '--cycle', '--expected-french', '--minutes', '1', '--from-section', '3', '--from-unit', '104'],
    exitCode: 0,
    env: {},
  };

  const sandbox = {
    require: mockRequire,
    module,
    exports: module.exports,
    process: sandboxProcess,
    console: {
      log: (...args) => logs.push(args.join(' ')),
      error: (...args) => errors.push(args.join(' ')),
    },
    __dirname,
    __filename: path.join(__dirname, 'auto-runner.js'),
    URL, setTimeout, clearTimeout, Buffer, AbortSignal,
  };
  sandbox.global = sandbox;

  const source = fs.readFileSync(path.join(__dirname, 'auto-runner.js'), 'utf8');
  vm.runInNewContext(source, sandbox, { filename: 'auto-runner.js' });
  await new Promise((resolve) => setTimeout(resolve, 500));
  return { logs, errors, exitCode: sandboxProcess.exitCode };
}

async function main() {
  let pass = 0, fail = 0;
  const t = async (name, fn) => {
    try { await fn(); pass++; console.log('  ✓ ' + name); }
    catch (e) { fail++; console.log('  ✗ ' + name + ' -> ' + e.message); }
  };

  await t('solve 抛无题页停滞但节点已推进 → SETTLE_AFTER_READBACK source=node-state，不判阻塞', async () => {
    const r = await run({ advances: true });
    assert.ok(r.logs.some((l) => l.includes('NODE_RECHECK id=' + NODE_ID + ' verdict=node-advanced')),
      '应有 node-advanced 复判: ' + r.logs.filter((l) => l.includes('NODE_RECHECK')).join(' | '));
    assert.ok(r.logs.some((l) => l.startsWith('SETTLE_AFTER_READBACK source=node-state id=' + NODE_ID)),
      '应记 source=node-state 结算: ' + r.logs.filter((l) => l.includes('SETTLE_AFTER_READBACK')).join(' | '));
    assert.equal(r.errors.filter((e) => /BLOCKED/.test(e)).length, 0, '不应判阻塞: ' + r.errors.join(' | '));
    assert.equal(r.exitCode, 0, '应正常退出，实际 ' + r.exitCode);
    assert.ok(r.logs.some((l) => /^STOP 没有待做节点/.test(l)), '节点变金后应自然收尾');
  });

  await t('solve 抛无题页停滞且节点没推进 → 复判 unconfirmed，最终 BLOCK_KEY + 退出码 10', async () => {
    const r = await run({ advances: false });
    assert.ok(r.logs.some((l) => l.includes('NODE_RECHECK id=' + NODE_ID + ' verdict=unconfirmed')), '应复判为 unconfirmed');
    assert.equal(r.logs.filter((l) => l.includes('SETTLE_AFTER_READBACK')).length, 0, '不推进不能记结算');
    assert.ok(r.logs.some((l) => l.startsWith('BLOCK_KEY ')), '阻塞前应打 BLOCK_KEY: ' + r.logs.join(' | ').slice(0, 400));
    assert.ok(r.logs.some((l) => l.includes('SKIP_NODE id=' + NODE_ID)), '同节点两次失败后应跳过');
    assert.equal(r.exitCode, 10, '应按节点级阻塞退出，实际 ' + r.exitCode);
    assert.ok(r.errors.some((e) => /BLOCKED 当前单元仍有未验收节点/.test(e)), '应有 BLOCKED 输出');
  });

  console.log(`结果: ${pass} 通过, ${fail} 失败`);
  process.exit(fail ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
