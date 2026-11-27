// 只读探测：回读法语课程指定单元的节点状态（不回写进度、不点任何入口）
// 用法：node probe-french-units.js [section] [unitStart] [unitEnd]
const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');
const SYSTEM_CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const sectionIndex = Number(process.argv[2] ?? 3);
const fromUnit = Number(process.argv[3] ?? 88);
const toUnit = Number(process.argv[4] ?? 90);
(async () => {
  const ctx = await chromium.launchPersistentContext(path.join(__dirname, 'profile'), {
    executablePath: fs.existsSync(SYSTEM_CHROME) ? SYSTEM_CHROME : undefined,
    headless: true,
    args: ['--no-proxy-server'],
  });
  const page = ctx.pages()[0] || await ctx.newPage();
  await page.goto('https://www.duolingo.com/learn', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(7000);
  const out = await page.evaluate(async () => {
    const r = await fetch('/2023-05-23/users/769346152?fields=currentCourse,totalXp', { credentials: 'include', cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  });
  const section = (out.currentCourse.pathSectioned || []).find(s => s.index === sectionIndex);
  const units = (section?.units || []).filter(u => u.unitIndex >= fromUnit && u.unitIndex <= toUnit);
  const levels = units.flatMap(unit => (unit.levels || []).map((l, i) => ({
    unit: unit.unitIndex, l: i, id: l.id, type: l.type, state: l.state,
    fin: l.finishedSessions ?? null, total: l.totalSessions ?? null,
    name: l.debugName, nodeState: l.pathLevelMetadata?.nodeState,
  })));
  console.log(JSON.stringify({ at: new Date().toISOString(), course: out.currentCourse.id, xp: out.totalXp, section: sectionIndex, levels }, null, 1));
  await ctx.close();
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
