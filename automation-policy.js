// Pure planning and budget policy. It never opens or starts a lesson.
// 电台/AI对话和宝箱不是题目，不刷；复习和单元复习也要刷传奇
const TARGET_TYPES = new Set(['skill', 'story', 'practice', 'unit_review']);

function classifyLevel(level) {
  if(level.state==='legendary'||level.pathLevelMetadata?.nodeState==='legendary')return 'already-legendary';
  if(!TARGET_TYPES.has(level.type))return 'derived-or-nontarget';
  if(level.state!=='passed')return 'not-ready';
  return 'check-legendary-entry';
}

// 选关（2026-11-19 修正）：链内 passed 的 skill/story/practice/unit_review 都进候选，
// 运行时要看到 /learn 节点气泡里真实出现的 legendary-node-button 才算有入口，不构造 URL 当证据。
// 实测（s3u72）：l0 传奇后 l1 story 仍 passed，但 story 气泡有「晋升传奇 +40 经验」入口，
// 说明 story 要单独打，不靠链头立即继承；继承机制标「待验证」。
// 已知无独立入口：duo_radio / chest（s3u71 整链金后连带）；unit_review 按实见入口决定（s3u71 实测无入口）。
function planCourse(course) {
  const candidates=[];
  const counts={};
  for(const section of course.pathSectioned||[]) {
    if(section.type!=='learning')continue;
    for(const unit of section.units||[])for(const [levelIndex,level] of (unit.levels||[]).entries()) {
      const reason=classifyLevel(level);
      counts[reason]=(counts[reason]||0)+1;
      if(reason==='check-legendary-entry')candidates.push({
        courseId:course.id,sectionIndex:section.index,unitIndex:unit.unitIndex,
        levelIndex,id:level.id,type:level.type,name:level.debugName,state:level.state,
      });
    }
  }
  return {courseId:course.id,candidates,counts};
}

// 链口径（2026-11-19 口径修正）：
// - headsGold / chainsGold：链头已金 / 整链已金
// - pending：链头已金单元内的非金节点（逐节点，state 如实），不等同「全课程剩余关卡」
// - entryEvidence 三态：observed-present / observed-absent / unknown（默认 unknown，不靠类型猜）
// - 只有 state=passed 且 entryEvidence=observed-present 才算「已确认可刷」
// - unit_review 没有逐关页面证据时保留 unknown
function chainReport(course, entryEvidence) {
  const isGold=(level)=>level&&(level.state==='legendary'||level.pathLevelMetadata?.nodeState==='legendary');
  const rawEvidence=(id)=>{
    if(!entryEvidence)return 'unknown';
    const v=entryEvidence instanceof Map?entryEvidence.get(id):entryEvidence[id];
    return v==='observed-present'||v==='observed-absent'?v:'unknown';
  };
  const pending=[];
  let headsGold=0,chainsGold=0,courseNotGold=0,chainsHeadNotGold=0;
  for(const section of course.pathSectioned||[]) {
    if(section.type!=='learning')continue;
    for(const unit of section.units||[]) {
      const levels=unit.levels||[];
      if(!levels.length)continue;
      const head=levels[0];
      courseNotGold+=levels.filter((l)=>!isGold(l)).length;
      if(!isGold(head)){chainsHeadNotGold++;continue;}
      headsGold++;
      const rest=levels.slice(1);
      if(!rest.some((l)=>!isGold(l))){chainsGold++;continue;}
      for(const [levelIndex,level] of rest.entries()) {
        if(isGold(level))continue;
        pending.push({
          unitIndex:unit.unitIndex,levelIndex:levelIndex+1,id:level.id,type:level.type,state:level.state,
          entryEvidence:level.state==='passed'?rawEvidence(level.id):'unknown',
        });
      }
    }
  }
  const ready=pending.filter((p)=>p.state==='passed'&&p.entryEvidence==='observed-present');
  const absent=pending.filter((p)=>p.entryEvidence==='observed-absent');
  const unknown=pending.filter((p)=>p.entryEvidence==='unknown');
  return {
    headsGold,chainsGold,pending,ready,absent,unknown,
    courseNotGold,chainsHeadNotGold,
    note:'pending 是链头已金单元内的非金节点列表，不等于全课程剩余关卡；全课程剩余用 courseNotGold/headsNotGold',
  };
}

function planNormal(course) {
  const out=[];
  for(const section of course.pathSectioned||[]) {
    if(section.type!=='learning')continue;
    for(const unit of section.units||[])for(const [levelIndex,level] of (unit.levels||[]).entries()) {
      if(level.state!=='active')continue;
      out.push({
        courseId:course.id,sectionIndex:section.index,unitIndex:unit.unitIndex,
        levelIndex,id:level.id,type:level.type,name:level.debugName,state:level.state,
      });
    }
  }
  return out;
}

function nextCycleBatch(normal, legendary) {
  const active = normal[0];
  const first = legendary.find(slot => !active || slot.sectionIndex < active.sectionIndex ||
    (slot.sectionIndex === active.sectionIndex && slot.unitIndex < active.unitIndex));
  if (!first) return { mode: 'normal', slots: active ? [active] : [] };
  return {
    mode: 'legendary',
    slots: legendary.filter(slot => slot.sectionIndex === first.sectionIndex && slot.unitIndex === first.unitIndex),
  };
}

function stopDecision({startedAt,startXp,currentXp,now=Date.now(),minutes,xp,inLesson=false,settled=true}) {
  if(!Number.isFinite(startedAt)||!Number.isFinite(startXp)||!Number.isFinite(currentXp))throw new Error('Missing measured time/XP');
  if(!(minutes>0||xp>0))throw new Error('Set a positive time or XP limit');
  if((minutes!=null&&(!Number.isFinite(minutes)||minutes<=0))||(xp!=null&&(!Number.isFinite(xp)||xp<=0)))throw new Error('Invalid limit');
  if(currentXp<startXp)throw new Error('XP decreased; check account/course');
  const xpGain=currentXp-startXp;
  const elapsedMs=Math.max(0,now-startedAt);
  const reasons=[];
  if(minutes>0&&elapsedMs>=minutes*60000)reasons.push('time');
  if(xp>0&&xpGain>=xp)reasons.push('xp');
  const reached=reasons.length>0;
  const action=reached?(inLesson||!settled?'finish-and-settle-current':'stop'):'continue';
  return {action,reasons,xpGain,elapsedMs,mayStartNext:!reached&&!inLesson&&settled};
}

function skipKind(type) {
  if(type==='speak'||type==='listenSpeak')return type==='speak'?'speaking':'listening';
  return /^listen/.test(type||'')?'listening':null;
}

// 失败熔断：节点维度（同一节点 2 次失败就换下一个可达节点）与批次维度
// （不同节点连续 5 个失败才 BLOCKED）分开计数，另用总尝试次数兜底。
// 纯函数，便于离线测试；auto-runner 只负责把结果写进日志。
function createRetryTracker({ perNode = 2, nodeStreak = 5, total = 40 } = {}) {
  const attempts = new Map();
  const skipped = new Set();
  let lastFailed = null;
  let streak = 0;
  let totalAttempts = 0;
  return {
    fail(id) {
      totalAttempts++;
      const n = (attempts.get(id) || 0) + 1;
      attempts.set(id, n);
      // 只有换了节点才加批次维度计数：同一节点重复失败不能掐死整轮
      if (id !== lastFailed) { streak++; lastFailed = id; }
      let action = 'retry';
      if (n >= perNode) { skipped.add(id); action = 'skip-node'; }
      let stop = null;
      if (streak >= nodeStreak) stop = 'node-streak';
      else if (totalAttempts >= total) stop = 'total-attempts';
      return { attempts: n, action, stop, streak, totalAttempts };
    },
    ok(id) { attempts.delete(id); lastFailed = null; streak = 0; },
    attempts,
    skipped,
  };
}

// 故事封面动作（2026-11-20 普通故事课取证）：
// 旧 UI 封面按钮是 [data-test="story-start"]「开始读故事」；
// 新 UI（/lesson 里的 stories-element）封面只有 [data-test="stories-player-continue"]「继续」，
// 不点它就不会请求 stories API，形成「等数据→不点→没数据」的死锁。
// 只在该节点还没拿到故事数据、且本节点还没点过封面时返回动作，避免把阅读中每屏的「继续」当封面连点。
function storyCoverAction({ hasStoryStart = false, hasContinue = false, hasElements = false, hasData = false, alreadyCoverClicked = false } = {}) {
  if (alreadyCoverClicked) return null;
  // 旧 UI 的「开始读故事」只在封面出现：即使故事数据已预加载，也必须点它才能进阅读器
  if (hasStoryStart) return 'start';
  // 新 UI 数据已到，说明封面已点过，每屏的「继续」交给 storyRunner.step
  if (hasData) return null;
  if (hasElements && hasContinue) return 'continue';
  return null;
}

// 普通练习/单元复习的引导屏（2026-11-20 unit 73 l6 practice 取证）：
// 点路径节点后进 /lesson 先出现「来巩固一下你最薄弱的语法知识点吧！」（session-splash-title）
// + 「开始练习」（player-next），session 在点这个按钮后才请求；不点就永远等不到数据。
// 只在普通模式、还没拿到 session、本节点还没点过时点一次；故事/电台有各自入口，不套用。
function shouldClickSplash({ mode = 'legendary', type = '', hasData = false, alreadyClicked = false, hasSplashTitle = false, hasPlayerNext = false } = {}) {
  if (mode !== 'normal' || hasData || alreadyClicked) return false;
  if (type === 'story' || type === 'duo_radio') return false;
  return !!(hasSplashTitle && hasPlayerNext);
}

// 首帧 session 兜底（2026-11-20）：题目页已出现、但 30 秒没收到 session 数据时，
// 主动 reload 一次强制平台重新请求（实测这类失败是「进课没触发请求」，加时长等不到）；
// 已 reload 过就不再（不无限重试），reload 后由调用方从当前时刻重新计时。
function shouldReloadForSession({ hasData = false, startedAt = null, now = Date.now(), isQuestion = false, alreadyReloaded = false, thresholdMs = 30000 } = {}) {
  if (hasData || alreadyReloaded || !isQuestion) return false;
  if (!Number.isFinite(startedAt) || !Number.isFinite(now)) return false;
  return now - startedAt > thresholdMs;
}

// 弹层归属校验（2026-12-04）：点开节点气泡后页面上可能同时存在多个气泡，
// 只操作离目标节点最近的那一个；都超出 maxDist 就当没有可靠入口（返回 null），
// 由调用方回退，避免在错误弹层上点「稍后选择」。
// 弹层归属（2026-12-04 收紧）：只认「点击目标节点之后新出现」的气泡，
// 距离 250px 以内且位于节点下方；before 里已有的残留气泡一律排除。
function sameBox(a, b) {
  return a && b && Math.abs(a.x - b.x) <= 4 && Math.abs(a.y - b.y) <= 4 &&
    Math.abs((a.w || 0) - (b.w || 0)) <= 6 && Math.abs((a.h || 0) - (b.h || 0)) <= 6;
}
function chooseBubble(cands, nodeBox, { maxDist = 250, below = true, before = [] } = {}) {
  if (!Array.isArray(cands) || !cands.length) return null;
  if (!nodeBox || !Number.isFinite(nodeBox.x) || !Number.isFinite(nodeBox.y)) return null;
  const nx = nodeBox.x + (Number(nodeBox.width) || 0) / 2;
  const ny = nodeBox.y + (Number(nodeBox.height) || 0) / 2;
  let best = null;
  cands.forEach((c, i) => {
    if (!c || !Number.isFinite(c.x) || !Number.isFinite(c.y)) return;
    if (Array.isArray(before) && before.some((b) => sameBox(b, c))) return;
    const cx = c.x + (Number(c.w) || 0) / 2;
    const cy = c.y + (Number(c.h) || 0) / 2;
    if (below && cy < ny - 10) return;
    const d = Math.hypot(cx - nx, cy - ny);
    if (d <= maxDist && (!best || d < best.distance)) best = { index: i, distance: Math.round(d) };
  });
  return best;
}

// 结算判定（2026-12-04）：XP 未确认时先看节点是否推进（state 变化或已完成会话数增加），
// 推进了就算成功（回读延迟），没推进才算未确认结算。
function settleOutcome({ mode = 'normal', wantState = 'passed', xpBefore = 0, xpAfter = 0, stateBefore = '', stateAfter = '', sessionsBefore = {}, sessionsAfter = {} } = {}) {
  const xpOk = Number(xpAfter) > Number(xpBefore);
  const stateOk = mode === 'normal' ? true : stateAfter === wantState;
  if (xpOk && stateOk) return 'settled';
  const finBefore = Number((sessionsBefore || {}).finishedSessions || 0);
  const finAfter = Number((sessionsAfter || {}).finishedSessions || 0);
  const advanced = (stateAfter && stateAfter !== stateBefore) || finAfter > finBefore;
  if (advanced && (mode === 'normal' || stateAfter === wantState)) return 'node-advanced';
  return 'unconfirmed';
}

// 节点状态复判（2026-12-05）：所有节点级失败在计入阻塞/退出码 10 之前统一走这里。
// 复用 settleOutcome，不另写一套：XP 项传相等的值（0/0），只有节点自身推进才算成功——
// 不能用全局 XP 差值，因为期间别的关卡也会涨 XP。
function recheckOutcome({ mode = 'normal', wantState = 'passed', stateBefore = null, stateAfter = null, sessionsBefore = null, sessionsAfter = null } = {}) {
  // 「已到目标状态」只在基线还没到时才算推进（本来就 passed 的节点不能算这次成功了）
  const atTarget = stateAfter === 'legendary' || (mode === 'normal' && stateAfter === 'passed');
  const wasAtTarget = stateBefore === 'legendary' || (mode === 'normal' && stateBefore === 'passed');
  if (atTarget && !wasAtTarget) return 'node-advanced';
  // 没有基线就不靠会话数差猜；只认上面「已到目标状态」
  if (!stateBefore || !sessionsBefore || !sessionsAfter) return 'unconfirmed';
  const v = settleOutcome({ mode, wantState, xpBefore: 0, xpAfter: 0, stateBefore, stateAfter, sessionsBefore, sessionsAfter });
  return v === 'node-advanced' ? 'node-advanced' : 'unconfirmed';
}

// unit_review 无独立传说入口（2026-12-05）：刷新路径页重读节点状态后，只有真的变成 legendary
// 才算验收通过；UNMATCHED/SCROLL_LIMIT 之类读不到状态时一律不算，避免把「没读到」当成功。
function acceptUnitReviewGold({ type = '', stateAfter = null } = {}) {
  return type === 'unit_review' && stateAfter === 'legendary';
}

module.exports={classifyLevel,planCourse,planNormal,nextCycleBatch,stopDecision,skipKind,createRetryTracker,chainReport,storyCoverAction,shouldClickSplash,shouldReloadForSession,chooseBubble,settleOutcome,recheckOutcome,acceptUnitReviewGold};
