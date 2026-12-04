const assert=require('node:assert/strict');
const policy=require('./automation-policy.js');
const { parseLegendaryEntry, findCourseLevel } = require('./legendary-entry.js');
let passed=0;
function test(name,fn){fn();passed++;console.log('  ✓ '+name);}
test('completed legendary skill and story are skipped',()=>{
  for(const type of ['skill','story'])assert.equal(policy.classifyLevel({type,state:'legendary'}),'already-legendary');
});
test('only passed ordinary and story nodes are considered',()=>{
  for(const type of ['skill','story','practice','unit_review'])assert.equal(policy.classifyLevel({type,state:'passed'}),'check-legendary-entry');
  // 电台/AI对话和宝箱不是题目，仍然不刷
  for(const type of ['duo_radio','chest'])assert.equal(policy.classifyLevel({type,state:'passed'}),'derived-or-nontarget');
});
test('locked and unfinished nodes are not opened',()=>{
  for(const state of ['active','locked','unknown'])assert.equal(policy.classifyLevel({type:'skill',state}),'not-ready');
});
test('path ordering and identities survive duplicate display names',()=>{
  const result=policy.planCourse({id:'en',pathSectioned:[{index:0,type:'learning',units:[{unitIndex:2,levels:[{id:'a',type:'skill',state:'passed'},{id:'b',type:'story',state:'passed'},{id:'c',type:'skill',state:'passed'}]}]}]});
  // 候选恢复：链内 passed 的 skill/story 都进，按 levelIndex 排序
  assert.deepEqual(result.candidates.map(l=>l.id),['a','b','c']);assert.equal(result.candidates[0].levelIndex,0);
});
const base={startedAt:0,startXp:100,currentXp:100,now:0,minutes:15,xp:40};
test('cycle completes the previous unit legendary before opening the next ordinary unit',()=>{
  const previous={sectionIndex:3,unitIndex:77};
  const current={sectionIndex:3,unitIndex:78};
  const following={sectionIndex:4,unitIndex:79};
  assert.deepEqual(policy.nextCycleBatch([current],[previous,current,following]),{mode:'legendary',slots:[previous]});
  assert.deepEqual(policy.nextCycleBatch([current],[current,following]),{mode:'normal',slots:[current]});
});
test('time limit blocks a new lesson, but lets the current lesson settle',()=>{
  assert.equal(policy.stopDecision({...base,now:900000,inLesson:true}).action,'finish-and-settle-current');
  assert.equal(policy.stopDecision({...base,now:900000}).action,'stop');
});
test('XP is measured as gained XP, with either limit sufficient to stop',()=>{
  assert.equal(policy.stopDecision({...base,currentXp:140}).action,'stop');
  assert.equal(policy.stopDecision({...base,currentXp:139}).mayStartNext,true);
  assert.equal(policy.stopDecision({...base,currentXp:140,settled:false}).action,'finish-and-settle-current');
});
test('missing limits and inconsistent XP stop instead of running indefinitely',()=>{
  assert.throws(()=>policy.stopDecision({...base,minutes:undefined,xp:undefined}));
  assert.throws(()=>policy.stopDecision({...base,currentXp:99}));
});
test('listening and speaking skip policy does not skip story or translation',()=>{
  for(const type of ['listen','listenTap','listenIsolation','listenComprehension','listenComplete','listenSpeak'])assert.equal(policy.skipKind(type),'listening');
  assert.equal(policy.skipKind('speak'),'speaking');
  for(const type of ['translate','match','story'])assert.equal(policy.skipKind(type),null);
});
test('preserves the menu URL for a skill or story without calculating its level', () => {
  for (const path of ['/lesson/unit/24/legendary/3', '/lesson/unit/25/legendary/4', '/lesson/unit/14/legendary/2']) {
    assert.equal(parseLegendaryEntry(path).pathname, path);
  }
  for (const href of [null, '/lesson/unit/24/legendary/0', '/lesson/unit/24/level/3', 'https://example.com/lesson/unit/24/legendary/3']) {
    assert.throws(() => parseLegendaryEntry(href));
  }
});
test('settlement checks the target node ID even when a neighboring level is already legendary', () => {
  const course = { id: 'en', pathSectioned: [{ index: 1, units: [{ unitIndex: 23, levels: [
    { id: 'neighbor', state: 'legendary' },
    { id: 'target', state: 'passed' },
  ] }] }] };
  const slot = { courseId: 'en', sectionIndex: 1, unitIndex: 23, levelIndex: 0, id: 'target' };
  assert.equal(findCourseLevel(course, slot).state, 'passed');
  assert.equal(findCourseLevel(course, { ...slot, courseId: 'es' }), null);
  assert.equal(findCourseLevel(course, { ...slot, id: 'missing' }), null);
});
test('熔断：同一节点失败 2 次就换节点，不掐死整轮', () => {
  const t = policy.createRetryTracker();
  assert.equal(t.fail('a').action, 'retry');
  const second = t.fail('a');
  assert.equal(second.action, 'skip-node');
  assert.equal(second.stop, null, '同节点第 2 次失败不应停止整轮');
  assert.ok(t.skipped.has('a'));
  // 换下一个节点：连续失败计数按“不同节点”累计
  assert.equal(t.fail('b').streak, 2);
});
test('熔断：同一节点重复失败不增加批次连续失败数', () => {
  const t = policy.createRetryTracker({ perNode: 5 });
  t.fail('a'); t.fail('a'); t.fail('a');
  assert.equal(t.fail('a').streak, 1);
  assert.equal(t.fail('b').streak, 2);
});
test('熔断：不同节点连续失败 5 个才 BLOCKED', () => {
  const t = policy.createRetryTracker();
  const ids = ['a', 'b', 'c', 'd', 'e'];
  let last = null;
  for (const id of ids) last = t.fail(id);
  assert.equal(last.stop, 'node-streak');
  assert.equal(last.streak, 5);
});
test('熔断：成功后重置连续失败，另有总尝试次数兜底', () => {
  const t = policy.createRetryTracker({ perNode: 5, nodeStreak: 99, total: 6 });
  t.fail('a'); t.fail('b');
  t.ok('b');
  assert.equal(t.fail('c').streak, 1, '成功后连续失败重新计数');
  const capped = policy.createRetryTracker({ perNode: 99, nodeStreak: 99, total: 3 });
  capped.fail('a'); capped.fail('b');
  assert.equal(capped.fail('c').stop, 'total-attempts');
});
test('候选恢复：链内 passed 的 skill/story/practice 都进候选（不再只取 l0）', () => {
  const course = { id: 'fr', pathSectioned: [{ index: 3, type: 'learning', units: [{
    unitIndex: 72,
    levels: [
      { id: 's3u72l0', type: 'skill', state: 'legendary', levelIndex: 0 },
      { id: 's3u72l1', type: 'story', state: 'passed', levelIndex: 1 },
      { id: 's3u72l3', type: 'skill', state: 'passed', levelIndex: 3 },
      { id: 's3u72l5', type: 'duo_radio', state: 'passed', levelIndex: 5 },
      { id: 's3u72l6', type: 'practice', state: 'passed', levelIndex: 6 },
    ] }] }] };
  const r = policy.planCourse(course);
  assert.deepEqual(r.candidates.map((c) => c.id), ['s3u72l1', 's3u72l3', 's3u72l6'], 'story/skill/practice 都进，radio 不进');
});
test('链口径：链头已金/整链已金/pending 逐节点如实 state', () => {
  const course = { id: 'fr', pathSectioned: [{ index: 3, type: 'learning', units: [
    { unitIndex: 71, levels: [{ id: 'a', type: 'skill', state: 'legendary' }, { id: 'b', type: 'story', state: 'legendary' }, { id: 'c', type: 'duo_radio', state: 'legendary' }] },
    { unitIndex: 72, levels: [{ id: 'h', type: 'skill', state: 'legendary' }, { id: 'e', type: 'story', state: 'passed' }, { id: 'r', type: 'duo_radio', state: 'passed' }, { id: 'u', type: 'unit_review', state: 'passed' }, { id: 's', type: 'skill', state: 'active' }] },
    { unitIndex: 73, levels: [{ id: 'f', type: 'skill', state: 'passed' }] },
  ] }] };
  const r = policy.chainReport(course);
  assert.equal(r.headsGold, 2, '71 和 72 的链头已金');
  assert.equal(r.chainsGold, 1, '只有 71 整链已金');
  assert.deepEqual(r.pending.map((p) => p.id), ['e', 'r', 'u', 's']);
  assert.equal(r.pending.find((p) => p.id === 'e').state, 'passed');
  assert.equal(r.pending.find((p) => p.id === 's').state, 'active', 'active 如实输出，不写成 passed');
  assert.ok(r.pending.every((p) => p.entryEvidence === 'unknown'), '没有页面证据一律 unknown');
  assert.equal(r.ready.length, 0);
  assert.equal(r.unknown.length, 4);
  assert.match(r.note, /不等于全课程剩余关卡/);
  assert.equal(r.courseNotGold, 5, '全课程非金节点另算（71 全金、72 四个非金、73 一个）');
});

test('链口径：入口证据三态分流，只有 passed+observed-present 算可刷', () => {
  const course = { id: 'fr', pathSectioned: [{ index: 3, type: 'learning', units: [{
    unitIndex: 72,
    levels: [
      { id: 'h', type: 'skill', state: 'legendary' },
      { id: 'a', type: 'skill', state: 'passed' },
      { id: 'b', type: 'story', state: 'passed' },
      { id: 'c', type: 'duo_radio', state: 'passed' },
      { id: 'd', type: 'skill', state: 'active' },
    ] }] }] };
  const evidence = { a: 'observed-present', c: 'observed-absent', d: 'observed-present' };
  const r = policy.chainReport(course, evidence);
  assert.deepEqual(r.ready.map((p) => p.id), ['a'], '只有 passed+observed-present 才算已确认可刷');
  assert.deepEqual(r.absent.map((p) => p.id), ['c'], 'observed-absent 单列');
  assert.deepEqual(r.unknown.map((p) => p.id), ['b', 'd'], 'unknown 不算，active 即使见过也仍是 unknown');
});

test('故事封面：旧 story-start 与新 continue 封面都只点一次，已有数据则不点', () => {
  assert.equal(policy.storyCoverAction({ hasStoryStart: true }), 'start', '旧 UI 点「开始读故事」');
  assert.equal(policy.storyCoverAction({ hasStoryStart: true, hasData: true }), 'start', '旧 UI 数据预加载也要点封面进阅读器');
  assert.equal(policy.storyCoverAction({ hasElements: true, hasContinue: true }), 'continue', '新 UI 封面点「继续」');
  assert.equal(policy.storyCoverAction({ hasElements: true, hasContinue: true, hasData: true }), null, '新 UI 数据已到交给 step，不再点封面');
  assert.equal(policy.storyCoverAction({ hasElements: true, hasContinue: true, alreadyCoverClicked: true }), null, '同一节点只点一次封面');
  assert.equal(policy.storyCoverAction({ hasContinue: true }), null, '没有 stories-element 的裸「继续」不当作封面');
});

test('练习引导屏：只在普通模式、无 session、未点过时点「开始练习」', () => {
  const base = { hasSplashTitle: true, hasPlayerNext: true, type: 'practice' };
  assert.equal(policy.shouldClickSplash({ ...base, mode: 'normal' }), true, '普通练习引导屏要点');
  assert.equal(policy.shouldClickSplash({ ...base, mode: 'normal', hasData: true }), false, 'session 已到不点');
  assert.equal(policy.shouldClickSplash({ ...base, mode: 'normal', alreadyClicked: true }), false, '每个节点只点一次');
  assert.equal(policy.shouldClickSplash({ ...base, mode: 'legendary' }), false, '传说线不套用');
  assert.equal(policy.shouldClickSplash({ ...base, mode: 'normal', type: 'story' }), false, '故事有自己的封面流程');
  assert.equal(policy.shouldClickSplash({ ...base, mode: 'normal', hasPlayerNext: false }), false, '按钮没渲染不点');
});

test('首帧无 session：题目页 30 秒后 reload 一次，reload 后仍无不再重复', () => {
  assert.equal(policy.shouldReloadForSession({ startedAt: 0, now: 29999, isQuestion: true }), false, '不到 30 秒不 reload');
  assert.equal(policy.shouldReloadForSession({ startedAt: 0, now: 31000, isQuestion: true }), true, '题目页 30 秒无 session 触发 reload');
  assert.equal(policy.shouldReloadForSession({ startedAt: 0, now: 31000, isQuestion: true, alreadyReloaded: true }), false, 'reload 过就不再重复');
  assert.equal(policy.shouldReloadForSession({ startedAt: 0, now: 31000, isQuestion: false }), false, '非题目页不 reload');
  assert.equal(policy.shouldReloadForSession({ startedAt: 0, now: 31000, isQuestion: true, hasData: true }), false, 'session 已到不 reload');
});


test('弹层归属：只认点击后新出现、250px 内、位于节点下方的气泡', () => {
  const node = { x: 100, y: 100, width: 80, height: 80 }; // 中心 140,140
  const near = { x: 110, y: 200, w: 40, h: 30 };          // 下方约 80px
  const far = { x: 500, y: 500, w: 40, h: 30 };           // 约 510px
  const above = { x: 110, y: 40, w: 40, h: 30 };          // 在节点上方
  assert.equal(policy.chooseBubble([near], node).index, 0, '下方近气泡被选中');
  assert.equal(policy.chooseBubble([far], node), null, '超过 250px 不选');
  assert.equal(policy.chooseBubble([above], node), null, '上方的气泡不选');
  assert.equal(policy.chooseBubble([near], node, { before: [near] }), null, '点击前已存在的残留气泡不选');
  assert.equal(policy.chooseBubble([], node), null, '没有气泡返回 null');
});

test('结算判定：XP 未到账但节点推进算成功，只有都没变才算未确认', () => {
  const base = { mode: 'normal', wantState: 'passed', xpBefore: 100, stateBefore: 'active', sessionsBefore: { finishedSessions: 5, totalSessions: 6 } };
  assert.equal(policy.settleOutcome({ ...base, xpAfter: 115, stateAfter: 'active', sessionsAfter: { finishedSessions: 6, totalSessions: 6 } }), 'settled', 'XP 到账即成功');
  assert.equal(policy.settleOutcome({ ...base, xpAfter: 100, stateAfter: 'passed', sessionsAfter: { finishedSessions: 6, totalSessions: 6 } }), 'node-advanced', '状态推进且 XP 未到账也算成功');
  assert.equal(policy.settleOutcome({ ...base, xpAfter: 100, stateAfter: 'active', sessionsAfter: { finishedSessions: 5, totalSessions: 6 } }), 'unconfirmed', '状态和会话数都没变才算未确认');
  assert.equal(policy.settleOutcome({ mode: 'legendary', wantState: 'legendary', xpBefore: 100, xpAfter: 140, stateBefore: 'passed', stateAfter: 'passed', sessionsBefore: { finishedSessions: 1 }, sessionsAfter: { finishedSessions: 1 } }), 'unconfirmed', '传说线 XP 涨但状态没到 legendary 不算成功');
  assert.equal(policy.settleOutcome({ mode: 'legendary', wantState: 'legendary', xpBefore: 100, xpAfter: 100, stateBefore: 'passed', stateAfter: 'legendary', sessionsBefore: { finishedSessions: 1 }, sessionsAfter: { finishedSessions: 2 } }), 'node-advanced', '传说状态已到、XP 延迟也认');
});

test('统一节点复判：只看节点自身推进（复用 settleOutcome），不看全局 XP', () => {
  const base = { mode: 'normal', stateBefore: 'active', sessionsBefore: { finishedSessions: 5, totalSessions: 6 } };
  assert.equal(policy.recheckOutcome({ ...base, stateAfter: 'active', sessionsAfter: { finishedSessions: 6, totalSessions: 6 } }), 'node-advanced', '已完成会话数增加算推进');
  assert.equal(policy.recheckOutcome({ ...base, stateAfter: 'passed', sessionsAfter: { finishedSessions: 6, totalSessions: 6 } }), 'node-advanced', '节点变 passed 算推进');
  assert.equal(policy.recheckOutcome({ ...base, stateAfter: 'active', sessionsAfter: { finishedSessions: 5, totalSessions: 6 } }), 'unconfirmed', '节点没变就是未确认');
  assert.equal(policy.recheckOutcome({ mode: 'legendary', wantState: 'legendary', stateBefore: 'passed', stateAfter: 'passed', sessionsBefore: { finishedSessions: 1 }, sessionsAfter: { finishedSessions: 1 } }), 'unconfirmed', '传说线状态没到 legendary 不算推进');
  assert.equal(policy.recheckOutcome({ mode: 'legendary', wantState: 'legendary', stateBefore: 'passed', stateAfter: 'legendary', sessionsBefore: { finishedSessions: 1 }, sessionsAfter: { finishedSessions: 1 } }), 'node-advanced', '传说状态已到算推进');
  assert.equal(policy.recheckOutcome({ mode: 'normal', stateBefore: null, stateAfter: null, sessionsBefore: null, sessionsAfter: null }), 'unconfirmed', '没有基线也不靠猜');
  // 故事收尾 no-change 但节点已推进 → 判结算（item 1 的用例）
  assert.equal(policy.recheckOutcome({ mode: 'normal', stateBefore: 'active', sessionsBefore: { finishedSessions: 0, totalSessions: 1 }, stateAfter: 'passed', sessionsAfter: { finishedSessions: 1, totalSessions: 1 } }), 'node-advanced', '结束按钮 no-change 但节点已 passed → 判结算');
  assert.equal(policy.recheckOutcome({ mode: 'normal', stateBefore: 'passed', sessionsBefore: { finishedSessions: 1, totalSessions: 1 }, stateAfter: 'passed', sessionsAfter: { finishedSessions: 1, totalSessions: 1 } }), 'unconfirmed', '节点没推进 → 阻塞');
});

test('unit_review 无传奇入口：只有刷新后真的 legendary 才算验收通过', () => {
  assert.equal(policy.acceptUnitReviewGold({ type: 'unit_review', stateAfter: 'legendary' }), true, '已金 → 通过');
  assert.equal(policy.acceptUnitReviewGold({ type: 'unit_review', stateAfter: 'passed' }), false, '仍 passed → 不算通过');
  assert.equal(policy.acceptUnitReviewGold({ type: 'unit_review', stateAfter: null }), false, '读不到状态 → 不算通过');
  assert.equal(policy.acceptUnitReviewGold({ type: 'skill', stateAfter: 'legendary' }), false, '只对 unit_review 生效');
});

console.log(`结果: ${passed} 通过, 0 失败`);

