// 亮星增亮校样（A 版 0°）四次往返验收。
//
// 严格按题设协议执行：
//   1. 全新（空缓存）Chromium，视口 800×640、devicePixelRatio=1；
//   2. 等待 A@0 初始画面实际出画并做整屏（240×120 原生）色槽/像素核对；
//   3. 依次“增亮 → 恢复常亮”，共 4 次往返、8 次点击；每步都等到画布像素与
//      无优化参考实现逐像素一致并再过两个 rAF 才继续；
//   4. 通过 addInitScript 包裹 CanvasRenderingContext2D.fillRect，独立记录
//      每一步真正提交给 #sky 可见画布的原生像素、提交次数（更新次数）与等待；
//   5. 分别汇总第一次往返与其后各次“恢复背景”的像素/更新次数/等待；
//   6. 从初始完成到最后恢复，四次恢复为背景提交的原生像素合计必须 ≤ 9000，
//      重复提交照计；任何像素不符或预算超限都以非零码退出。
//
// 用法：
//   npm run build && npm run verify
//   node scripts/brightness-check.mjs --url http://127.0.0.1:3200   # 验收已运行的服务

import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { readFile, mkdir, writeFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
let playwright;
try {
  playwright = require('playwright');
} catch {
  playwright = require('/opt/node-22/lib/node_modules/playwright');
}
const { chromium } = playwright;
const pwVersion = (() => {
  try {
    return require('playwright/package.json').version;
  } catch {
    try {
      return require('/opt/node-22/lib/node_modules/playwright/package.json').version;
    } catch {
      return 'unknown';
    }
  }
})();

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = join(ROOT, 'test-results');
const PORT = Number(process.env.BRIGHTNESS_PORT || 4199);
const BASE_URL = `http://127.0.0.1:${PORT}/`;
const BUDGET_PIXELS = 9000;
const VIEWPORT = { width: 800, height: 640 };

// ---- 与 src/sky.ts 完全一致的参考几何 / 配色（独立实现，用于逐像素真值） ----
const W = 240;
const H = 120;
const R = 3;
const WORLD = 1440;
const HALF = 720;
const BG = [11, 19, 40, 255]; // #0b1328
const INK = [
  [100, 229, 224, 255], // #64e5e0 青
  [248, 182, 64, 255], // #f8b640 橙
];
const BRIGHT = [
  [223, 255, 251, 255], // #dffffb 浅青
  [255, 217, 147, 255], // #ffd993 浅橙
];
const BG_KEY = '11,19,40';

const wrapDelta = (dx) => ((((dx + WORLD + HALF) % WORLD) + WORLD) % WORLD) - HALF;
const rectOf = (x, y) => ({ x: x - R, y: y - R, w: 7, h: 7 });
const overlap = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

function mergeRects(rects) {
  let cur = rects.map((r) => ({ ...r }));
  let changed = true;
  while (changed) {
    changed = false;
    const used = new Array(cur.length).fill(false);
    const out = [];
    for (let i = 0; i < cur.length; i += 1) {
      if (used[i]) continue;
      let r = { ...cur[i] };
      used[i] = true;
      let grew = true;
      while (grew) {
        grew = false;
        for (let j = 0; j < cur.length; j += 1) {
          if (used[j]) continue;
          const b = cur[j];
          if (!overlap(r, b)) continue;
          const x = Math.min(r.x, b.x);
          const y = Math.min(r.y, b.y);
          const right = Math.max(r.x + r.w, b.x + b.w);
          const bottom = Math.max(r.y + r.h, b.y + b.h);
          r = { x, y, w: right - x, h: bottom - y };
          used[j] = true;
          grew = true;
          changed = true;
        }
      }
      out.push(r);
    }
    cur = out;
  }
  return cur.sort((a, b) => a.x - b.x || a.y - b.y);
}

function buildReference(rows) {
  const stars = rows.map(([id, longitude, height, ink]) => ({ id, longitude, height, ink }));
  const dots = stars
    .flatMap(({ id, longitude, height: y, ink }) => {
      const dx = wrapDelta(longitude); // centre = 0
      if (dx < -W / 2 || dx >= W / 2) return [];
      return [{ id, x: dx + W / 2, y, ink }];
    })
    .sort((a, b) => a.id - b.id);
  const dirtyRects = mergeRects(dots.filter((d) => d.id >= 721).map((d) => rectOf(d.x, d.y)));

  function plate(level) {
    const buf = Buffer.alloc(W * H * 4);
    for (let p = 0; p < buf.length; p += 4) buf.set(BG, p);
    for (const d of dots) {
      const b = rectOf(d.x, d.y);
      const col = level === 1 && d.id >= 721 ? BRIGHT[d.ink] : INK[d.ink];
      const x0 = Math.max(0, b.x);
      const x1 = Math.min(W - 1, b.x + 6);
      const y0 = Math.max(0, b.y);
      const y1 = Math.min(H - 1, b.y + 6);
      for (let y = y0; y <= y1; y += 1) {
        for (let x = x0; x <= x1; x += 1) {
          buf.set(col, (y * W + x) * 4);
        }
      }
    }
    return buf;
  }

  function slots(buf) {
    const map = new Map();
    for (let p = 0; p < buf.length; p += 4) {
      const key = `${buf[p]},${buf[p + 1]},${buf[p + 2]},${buf[p + 3]}`;
      map.set(key, (map.get(key) || 0) + 1);
    }
    return [...map.entries()]
      .map(([rgba, count]) => {
        const [r, g, b, a] = rgba.split(',').map(Number);
        const hex = `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
        return { rgba: `${r},${g},${b},${a}`, hex, count };
      })
      .sort((a, b2) => b2.count - a.count || a.hex.localeCompare(b2.hex));
  }

  return { dots, dirtyRects, plate, slots };
}

function compareBuffer(actualArray, expectedBuf) {
  let mismatch = 0;
  let first = -1;
  for (let i = 0; i < expectedBuf.length; i += 4) {
    if (
      actualArray[i] !== expectedBuf[i] ||
      actualArray[i + 1] !== expectedBuf[i + 1] ||
      actualArray[i + 2] !== expectedBuf[i + 2] ||
      actualArray[i + 3] !== expectedBuf[i + 3]
    ) {
      mismatch += 1;
      if (first < 0) first = i / 4;
    }
  }
  return { mismatch, firstPixel: first < 0 ? null : { x: first % W, y: Math.floor(first / W) } };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForServer(url, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      /* 等待 preview 起来 */
    }
    await sleep(250);
  }
  throw new Error(`预览服务未在 ${timeoutMs}ms 内就绪：${url}`);
}

function startPreview() {
  const viteBin = join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
  const child = spawn(process.execPath, [viteBin, 'preview', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
    env: process.env,
  });
  child.stdout.on('data', (d) => process.stdout.write(`[preview] ${d}`));
  child.stderr.on('data', (d) => process.stderr.write(`[preview] ${d}`));
  return child;
}

// 在页面脚本之前安装的原生画布提交监视器（独立于应用自记账）。
const MONITOR_INIT = () => {
  if (window.__canvasMonitorInstalled) return;
  window.__canvasMonitorInstalled = true;
  const calls = [];
  window.__canvasCalls = calls;
  const parseColor = (s) => {
    if (typeof s !== 'string') return null;
    const t = s.trim().toLowerCase();
    let m = t.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/);
    if (m) {
      let h = m[1];
      if (h.length === 3) h = h.split('').map((c) => c + c).join('');
      return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
    }
    m = t.match(/^rgba?\(([^)]+)\)$/);
    if (m) {
      const p = m[1].split(',').map((x) => parseFloat(x.trim()));
      return [p[0], p[1], p[2]];
    }
    return null;
  };
  const colorKey = (s) => {
    const c = parseColor(s);
    return c ? c.join(',') : String(s);
  };
  const proto = CanvasRenderingContext2D.prototype;
  const origFillRect = proto.fillRect;
  proto.fillRect = function fillRectMonitored(x, y, w, h) {
    try {
      const tr = typeof this.getTransform === 'function' ? this.getTransform() : null;
      calls.push({
        k: 'fillRect',
        t: performance.now(),
        x: Number(x),
        y: Number(y),
        w: Number(w),
        h: Number(h),
        area: Math.max(0, Number(w)) * Math.max(0, Number(h)),
        style: String(this.fillStyle),
        styleKey: colorKey(this.fillStyle),
        id: this.canvas ? this.canvas.id : null,
        cw: this.canvas ? this.canvas.width : null,
        ch: this.canvas ? this.canvas.height : null,
        sx: tr ? tr.a : 1,
        sy: tr ? tr.d : 1,
      });
    } catch {
      /* 监视绝不影响绘制 */
    }
    return origFillRect.apply(this, arguments);
  };
  const origDrawImage = proto.drawImage;
  proto.drawImage = function drawImageMonitored(...args) {
    try {
      calls.push({ k: 'drawImage', t: performance.now() });
    } catch {
      /* ignore */
    }
    return origDrawImage.apply(this, args);
  };
  const origPutImageData = proto.putImageData;
  proto.putImageData = function putImageDataMonitored(...args) {
    try {
      calls.push({ k: 'putImageData', t: performance.now() });
    } catch {
      /* ignore */
    }
    return origPutImageData.apply(this, args);
  };
  window.__monitorMark = () => calls.length;
  window.__monitorSlice = (n) => calls.slice(n);
};

async function grabCanvasArray(page) {
  return page.evaluate(() => {
    const c = document.getElementById('sky');
    const ctx = c.getContext('2d', { willReadFrequently: true });
    return Array.from(ctx.getImageData(0, 0, c.width, c.height).data);
  });
}

async function doubleRaf(page) {
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(null)))),
  );
}

/** 轮询直到画布与期望整屏逐像素一致（每步“实际画好”的硬门）。 */
async function waitForPlate(page, expectedBuf, timeoutMs = 8000) {
  const t0 = Date.now();
  let last = { mismatch: -1, firstPixel: null };
  while (Date.now() - t0 < timeoutMs) {
    const data = await grabCanvasArray(page);
    last = compareBuffer(data, expectedBuf);
    if (last.mismatch === 0) return { ok: true, waitedMs: Date.now() - t0 };
    await sleep(16);
  }
  return { ok: false, waitedMs: Date.now() - t0, ...last };
}

function aggregateMonitor(slice) {
  const fills = slice.filter((c) => c.k === 'fillRect' && c.id === 'sky' && c.cw === W && c.ch === H);
  const bg = fills.filter((c) => c.styleKey === BG_KEY);
  const star = fills.filter((c) => c.styleKey !== BG_KEY);
  const transformScaled = fills.filter((c) => Math.abs(c.sx - 1) > 1e-6 || Math.abs(c.sy - 1) > 1e-6);
  return {
    fillCalls: fills.length,
    bgCalls: bg.length,
    bgPixels: bg.reduce((s, c) => s + c.area, 0),
    bgRects: bg.map((c) => ({ x: c.x, y: c.y, w: c.w, h: c.h, pixels: c.area, style: c.style })),
    starCalls: star.length,
    starPixels: star.reduce((s, c) => s + c.area, 0),
    otherKinds: slice.filter((c) => c.k !== 'fillRect').map((c) => c.k),
    transformScaledCalls: transformScaled.length,
    rawCalls: slice,
  };
}

async function main() {
  const externalUrl = process.argv.includes('--url')
    ? process.argv[process.argv.indexOf('--url') + 1]
    : null;

  await rm(OUT_DIR, { recursive: true, force: true });
  await mkdir(OUT_DIR, { recursive: true });

  const preview = externalUrl ? null : startPreview();
  const url = externalUrl ?? BASE_URL;
  const baseUrl = url.endsWith('/') ? url : `${url}/`;
  const failures = [];
  const consoleErrors = [];
  let browser;
  let report;

  try {
    if (!externalUrl && !existsSync(join(ROOT, 'dist', 'index.html'))) {
      throw new Error('未发现 dist/index.html，请先执行 npm run build');
    }
    await waitForServer(url);

    // 真值星表（与页面实际加载的 A-frozen.json 同源同文件）。
    const rows = JSON.parse(await readFile(join(ROOT, 'public', 'sky', 'A-frozen.json'), 'utf8'));
    const ref = buildReference(rows);
    const served = await fetch(`${baseUrl}sky/A-frozen.json`).then((r) => r.json());
    if (JSON.stringify(served) !== JSON.stringify(rows)) {
      failures.push('服务端 /sky/A-frozen.json 与仓库 public 数据不一致');
    }
    const expectedLevel0 = ref.plate(0);
    const expectedLevel1 = ref.plate(1);
    const expectedSlots0 = ref.slots(expectedLevel0);
    const expectedSlots1 = ref.slots(expectedLevel1);

    browser = await chromium.launch({ headless: true });
    const browserVersion = browser.version();
    // 全新上下文 = 空缓存；显式固定 800×640、DPR 1（注意必须嵌套在 viewport 下）。
    const context = await browser.newContext({ viewport: { ...VIEWPORT }, deviceScaleFactor: 1, locale: 'zh-CN' });
    await context.addInitScript(MONITOR_INIT);
    const page = await context.newPage();
    page.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        const text = msg.text();
        if (!/favicon|Failed to load resource/i.test(text)) consoleErrors.push(`console.error: ${text}`);
      }
    });

    const runStartedAt = new Date().toISOString();
    await page.goto(baseUrl, { waitUntil: 'load', timeout: 20000 });
    await page.waitForSelector('#sky', { timeout: 10000 });
    await page.waitForFunction(() => document.querySelector('main')?.dataset.ready === 'A-0-0', null, { timeout: 10000 });
    await page.waitForFunction(() => Boolean(window.__SKY__ && window.__SKY__.paintSeq >= 1), null, { timeout: 10000 });
    await doubleRaf(page);

    // 硬性核对题设浏览器口径：800×640、设备像素比 1（以页面实测为准）。
    const viewportMeasured = await page.evaluate(() => ({
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      dpr: window.devicePixelRatio,
    }));
    const configuredViewport = page.viewportSize();
    if (
      viewportMeasured.innerWidth !== VIEWPORT.width ||
      viewportMeasured.innerHeight !== VIEWPORT.height ||
      viewportMeasured.dpr !== 1
    ) {
      failures.push(`浏览器视口/DPR 不符合 800×640@1：实测 ${JSON.stringify(viewportMeasured)}，Playwright 配置 ${JSON.stringify(configuredViewport)}`);
    }

    // ---- 初始画面（常亮 level 0） ----
    const initGate = await waitForPlate(page, expectedLevel0);
    if (!initGate.ok) failures.push(`初始画面与参考不符：${JSON.stringify(initGate)}`);
    await doubleRaf(page);
    const initArray = await grabCanvasArray(page);
    const initCmp = compareBuffer(initArray, expectedLevel0);
    const initSlots = ref.slots(Buffer.from(initArray));
    const initSha = createHash('sha256').update(Buffer.from(initArray)).digest('hex');
    await page.screenshot({ path: join(OUT_DIR, 'brightness-00-initial-viewport.png') });
    await page.locator('#sky').screenshot({ path: join(OUT_DIR, 'brightness-00-initial-canvas.png') });

    const appSnapshot0 = await page.evaluate(() => window.__SKY__.snapshot());
    if (JSON.stringify(appSnapshot0.dirtyRects) !== JSON.stringify(ref.dirtyRects)) {
      failures.push(`页面脏块与参考不一致：page=${JSON.stringify(appSnapshot0.dirtyRects)} ref=${JSON.stringify(ref.dirtyRects)}`);
    }
    if (appSnapshot0.cumulativeRestoreBgPixels !== 0) {
      failures.push('初始状态累计恢复背景像素应为 0');
    }

    const states = [
      {
        index: 0,
        label: 'initial',
        level: 0,
        mismatchPixels: initCmp.mismatch,
        firstPixel: initCmp.firstPixel,
        slots: initSlots,
        expectedSlots: expectedSlots0,
        slotsEqual: JSON.stringify(initSlots) === JSON.stringify(expectedSlots0),
        plateSha256: initSha,
        gateWaitedMs: initGate.waitedMs,
      },
    ];

    const actions = [];
    const restores = [];

    // ---- 四次往返：每次 增亮(->1) 然后 恢复常亮(->0) ----
    for (let round = 1; round <= 4; round += 1) {
      for (const phase of ['brighten', 'restore']) {
        const expectedLevel = phase === 'brighten' ? 1 : 0;
        const expectedBuf = expectedLevel === 1 ? expectedLevel1 : expectedLevel0;
        const stepIndex = actions.length + 1; // 1..8
        const seqBefore = await page.evaluate(() => window.__SKY__.paintSeq);
        const mark = await page.evaluate(() => window.__monitorMark());

        const tStart = Date.now();
        await page.click('#expose');
        const gate = await waitForPlate(page, expectedBuf);
        await doubleRaf(page);
        const waitMs = Date.now() - tStart;

        if (!gate.ok) failures.push(`第 ${round} 往返 ${phase}（第 ${stepIndex} 步）像素门未通过：${JSON.stringify(gate)}`);

        const dataArray = await grabCanvasArray(page);
        const cmp = compareBuffer(dataArray, expectedBuf);
        if (cmp.mismatch !== 0) {
          failures.push(`第 ${round} 往返 ${phase}：${cmp.mismatch} 个像素不符，首个 ${JSON.stringify(cmp.firstPixel)}`);
        }
        const slots = ref.slots(Buffer.from(dataArray));
        const expectedSlots = expectedLevel === 1 ? expectedSlots1 : expectedSlots0;
        if (JSON.stringify(slots) !== JSON.stringify(expectedSlots)) {
          failures.push(`第 ${round} 往返 ${phase}：整屏色槽与参考不一致`);
        }
        const sha = createHash('sha256').update(Buffer.from(dataArray)).digest('hex');

        const monitorSlice = await page.evaluate((n) => window.__monitorSlice(n), mark);
        const mon = aggregateMonitor(monitorSlice);
        const snap = await page.evaluate(() => window.__SKY__.snapshot());
        const ledger = snap.log[snap.log.length - 1];

        // 独立画布钩子 vs 应用自记账 必须逐笔一致。
        if (ledger.kind !== phase || ledger.round !== round || ledger.level !== expectedLevel) {
          failures.push(`第 ${round} ${phase}：应用记账阶段标记错误 ${JSON.stringify({ kind: ledger.kind, round: ledger.round, level: ledger.level })}`);
        }
        if (mon.bgPixels !== ledger.bgPixels || mon.bgCalls !== ledger.bgCalls || mon.fillCalls !== ledger.totalFillCalls) {
          failures.push(
            `第 ${round} ${phase}：监视器与应用记账不一致 mon=${JSON.stringify({ bgPixels: mon.bgPixels, bgCalls: mon.bgCalls, fillCalls: mon.fillCalls })} ledger=${JSON.stringify({ bgPixels: ledger.bgPixels, bgCalls: ledger.bgCalls, totalFillCalls: ledger.totalFillCalls })}`,
          );
        }
        if (mon.transformScaledCalls !== 0) {
          failures.push(`第 ${round} ${phase}：存在非单位变换的 fillRect，原生像素口径被缩放`);
        }
        if (mon.otherKinds.length !== 0) {
          failures.push(`第 ${round} ${phase}：出现预期之外的画布提交 ${mon.otherKinds}`);
        }
        if (seqBefore + 1 !== snap.paintSeq) {
          failures.push(`第 ${round} ${phase}：paintSeq 未按 +1 推进（${seqBefore} -> ${snap.paintSeq}）`);
        }

        await page.locator('#sky').screenshot({
          path: join(OUT_DIR, `brightness-step-${String(stepIndex).padStart(2, '0')}-r${round}-${phase}-L${expectedLevel}-canvas.png`),
        });
        if (phase === 'restore' && round === 4) {
          await page.screenshot({ path: join(OUT_DIR, 'brightness-final-restore-viewport.png') });
        }

        const action = {
          stepIndex,
          round,
          phase,
          levelAfter: expectedLevel,
          paintSeq: snap.paintSeq,
          waitMs,
          gateWaitedMs: gate.waitedMs,
          appDrawMs: ledger.drawMs,
          appConfirmWaitMs: ledger.confirmWaitMs ?? null,
          mismatchPixels: cmp.mismatch,
          firstPixel: cmp.firstPixel,
          slots,
          slotsEqual: JSON.stringify(slots) === JSON.stringify(expectedSlots),
          plateSha256: sha,
          monitor: {
            fillCalls: mon.fillCalls,
            bgCalls: mon.bgCalls,
            bgPixels: mon.bgPixels,
            bgRects: mon.bgRects,
            starCalls: mon.starCalls,
            starPixels: mon.starPixels,
            totalArea: mon.bgPixels + mon.starPixels,
          },
          ledger: {
            bgCalls: ledger.bgCalls,
            bgPixels: ledger.bgPixels,
            starCalls: ledger.starCalls,
            totalFillCalls: ledger.totalFillCalls,
            totalFillPixels: ledger.totalFillPixels,
            drawMs: ledger.drawMs,
          },
        };
        actions.push(action);
        states.push({
          index: stepIndex,
          label: `${phase}-r${round}`,
          level: expectedLevel,
          mismatchPixels: cmp.mismatch,
          firstPixel: cmp.firstPixel,
          slots,
          expectedSlots,
          slotsEqual: action.slotsEqual,
          plateSha256: sha,
          gateWaitedMs: gate.waitedMs,
        });

        if (phase === 'restore') {
          restores.push({
            round,
            stepIndex,
            paintSeq: snap.paintSeq,
            bgPixels: mon.bgPixels, // 预算口径：监视器独立统计的“恢复背景”原生像素
            bgUpdateCount: mon.bgCalls, // 背景提交次数（更新次数）
            totalSubmitCalls: mon.fillCalls,
            starRedrawCalls: mon.starCalls,
            waitMs,
            confirmWaitMs: ledger.confirmWaitMs ?? null, // 页面内点击→双 rAF 出画等待
            appDrawMs: ledger.drawMs,
            mismatchPixels: cmp.mismatch,
            plateSha256: sha,
            identicalToInitial: sha === initSha,
          });
        }
      }
    }

    // ---- 全局不变量 ----
    const totalRestoreBgPixels = restores.reduce((s, r) => s + r.bgPixels, 0);
    const totalRestoreBgCalls = restores.reduce((s, r) => s + r.bgUpdateCount, 0);
    const budgetOk = totalRestoreBgPixels <= BUDGET_PIXELS;
    if (!budgetOk) failures.push(`四次恢复背景像素合计 ${totalRestoreBgPixels} > 预算 ${BUDGET_PIXELS}`);

    const restoreShas = restores.map((r) => r.plateSha256);
    const allRestoresEqualInitial = restoreShas.every((s) => s === initSha);
    if (!allRestoresEqualInitial) failures.push('存在恢复常亮后的整屏与初始画面不一致（普通星位置/遮挡/背景被破坏）');
    const brightActions = actions.filter((a) => a.phase === 'brighten');
    const allBrightenEqual = brightActions.every((a) => a.plateSha256 === brightActions[0].plateSha256);
    if (!allBrightenEqual) failures.push('各次增亮画面不一致');
    const allPixelExact = states.every((s) => s.mismatchPixels === 0 && s.slotsEqual);
    if (!allPixelExact) failures.push('存在非逐像素一致的状态');
    if (consoleErrors.length) failures.push(`页面错误：${consoleErrors.join(' | ')}`);

    // 色槽专项断言：两套颜色都被使用，且常亮态不含增亮色。
    const slotHex = (st) => new Set(st.slots.map((s) => s.hex));
    const initHex = slotHex(states[0]);
    const brightHex = slotHex(states[1]);
    for (const hex of ['#64e5e0', '#f8b640', '#0b1328']) {
      if (!initHex.has(hex)) failures.push(`初始常亮色槽缺少 ${hex}`);
    }
    if (initHex.has('#dffffb') || initHex.has('#ffd993')) failures.push('初始常亮画面不应出现增亮色');
    for (const hex of ['#dffffb', '#ffd993']) {
      if (!brightHex.has(hex)) failures.push(`首次增亮色槽缺少第二套颜色 ${hex}`);
    }
    for (const r of restores) {
      const st = states[r.stepIndex];
      const hexes = slotHex(st);
      if (hexes.has('#dffffb') || hexes.has('#ffd993')) failures.push(`第 ${r.round} 次恢复后仍残留增亮色`);
    }

    const firstRound = {
      round: 1,
      brighten: actions[0] ? pickRoundAction(actions, 1, 'brighten') : null,
      restore: restores[0] ?? null,
    };
    const laterRestores = restores.slice(1);

    report = {
      meta: {
        task: 'A 版 0° 常亮/增亮四次往返与恢复背景重绘预算',
        startedAt: runStartedAt,
        finishedAt: new Date().toISOString(),
        url,
        externalUrl: Boolean(externalUrl),
        viewport: VIEWPORT,
        viewportMeasured,
        viewportConfigured: configuredViewport,
        deviceScaleFactor: 1,
        cache: 'fresh Chromium launch + fresh BrowserContext（空缓存，无持久化 profile）',
        browser: `Playwright ${pwVersion} / Chromium ${browserVersion}`,
        node: process.version,
        canvasNativeSize: { width: W, height: H },
        colorSets: {
          constant: { background: '#0b1328', ink0: '#64e5e0', ink1: '#f8b640' },
          bright: { highlightFromId: 721, ink0: '#dffffb', ink1: '#ffd993' },
        },
      },
      reference: {
        visibleDots: ref.dots.length,
        dirtyRects: ref.dirtyRects,
        initialSlots: expectedSlots0,
        brightSlots: expectedSlots1,
      },
      budget: {
        metric: '四次“恢复常亮”步骤中，为恢复背景实际提交给 #sky 可见画布的 fillRect 原生像素面积之和；重复提交照计',
        limitPixels: BUDGET_PIXELS,
        totalRestoreBgPixels,
        totalRestoreBgCalls,
        perRestore: restores.map((r) => ({ round: r.round, bgPixels: r.bgPixels, bgUpdateCount: r.bgUpdateCount })),
        ok: budgetOk,
      },
      initial: {
        mismatchPixels: initCmp.mismatch,
        slots: initSlots,
        plateSha256: initSha,
        gateWaitedMs: initGate.waitedMs,
        dirtyRectsMatchReference: JSON.stringify(appSnapshot0.dirtyRects) === JSON.stringify(ref.dirtyRects),
      },
      states,
      actions,
      roundTrips: [1, 2, 3, 4].map((round) => ({
        round,
        brighten: pickRoundAction(actions, round, 'brighten'),
        restore: restores.find((r) => r.round === round) ?? null,
      })),
      firstRound,
      laterRestores,
      invariants: {
        allStatesPixelExact: allPixelExact,
        allRestoresEqualInitial,
        allBrightenEqualFirst: allBrightenEqual,
        monitorLedgerMatch: actions.every(
          (a) => a.monitor.bgPixels === a.ledger.bgPixels && a.monitor.bgCalls === a.ledger.bgCalls && a.monitor.fillCalls === a.ledger.totalFillCalls,
        ),
        budgetOk,
        noPageErrors: consoleErrors.length === 0,
      },
      consoleErrors,
      failures,
      passed: failures.length === 0 && budgetOk && allPixelExact && allRestoresEqualInitial,
    };

    await writeFile(join(OUT_DIR, 'brightness-report.json'), JSON.stringify(report, null, 2), 'utf8');

    printConsoleTable(report);

    if (!report.passed) {
      console.error('\n❌ 验收未通过：');
      for (const f of failures) console.error('  - ' + f);
      process.exitCode = 1;
    } else {
      console.log('\n✅ 画面正确与 9000 像素重绘预算均通过。');
    }
  } catch (err) {
    console.error('\n验收脚本异常：', err);
    process.exitCode = 1;
    if (report) {
      await writeFile(join(OUT_DIR, 'brightness-report.json'), JSON.stringify(report, null, 2), 'utf8').catch(() => {});
    }
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (preview) {
      try {
        process.kill(-preview.pid, 'SIGTERM');
      } catch {
        preview.kill();
      }
    }
  }
}

function pickRoundAction(actions, round, phase) {
  const a = actions.find((x) => x.round === round && x.phase === phase);
  return a
    ? {
        stepIndex: a.stepIndex,
        levelAfter: a.levelAfter,
        waitMs: a.waitMs,
        confirmWaitMs: a.appConfirmWaitMs,
        appDrawMs: a.appDrawMs,
        mismatchPixels: a.mismatchPixels,
        bgPixels: a.monitor.bgPixels,
        bgUpdateCount: a.monitor.bgCalls,
        totalSubmitCalls: a.monitor.fillCalls,
      }
    : null;
}

function printConsoleTable(report) {
  console.log('\n=== 初始画面整屏色槽（常亮 L0）===');
  for (const s of report.initial.slots) console.log(`  ${s.hex.padEnd(8)} rgba(${s.rgba})  ${s.count} px`);
  console.log('\n=== 每步整屏色槽（ distinct 色槽 / 像素数）===');
  for (const st of report.states) {
    const brief = st.slots.map((s) => `${s.hex}:${s.count}`).join('  ');
    console.log(`  #${String(st.index).padStart(2)} ${st.label.padEnd(12)} L${st.level} 不符=${st.mismatchPixels}  ${brief}`);
  }
  console.log('\n=== 第一次往返 ===');
  const f = report.firstRound;
  if (f.brighten) {
    console.log(
      `  增亮：页面出画等待 ${f.brighten.confirmWaitMs ?? '—'}ms（纯绘制 ${f.brighten.appDrawMs}ms；验收门墙钟 ${f.brighten.waitMs}ms）提交 ${f.brighten.totalSubmitCalls} 笔，背景像素 ${f.brighten.bgPixels}，不符 ${f.brighten.mismatchPixels}`,
    );
  }
  if (f.restore) {
    console.log(
      `  恢复常亮：恢复背景像素 ${f.restore.bgPixels}，背景更新次数 ${f.restore.bgUpdateCount}，总提交 ${f.restore.totalSubmitCalls} 笔，页面出画等待 ${f.restore.confirmWaitMs ?? '—'}ms（纯绘制 ${f.restore.appDrawMs}ms），与初始一致=${f.restore.identicalToInitial}`,
    );
  }
  console.log('\n=== 其后各次恢复背景记录 ===');
  for (const r of report.laterRestores) {
    console.log(
      `  第 ${r.round} 次恢复：背景像素 ${r.bgPixels}，背景更新次数 ${r.bgUpdateCount}，总提交 ${r.totalSubmitCalls} 笔，页面出画等待 ${r.confirmWaitMs ?? '—'}ms（纯绘制 ${r.appDrawMs}ms；验收门墙钟 ${r.waitMs}ms），与初始一致=${r.identicalToInitial}`,
    );
  }
  console.log(
    `\n=== 预算核对：四次恢复背景合计 ${report.budget.totalRestoreBgPixels} / ${report.budget.limitPixels} 原生像素（更新调用 ${report.budget.totalRestoreBgCalls} 次）→ ${report.budget.ok ? '达标 ✅' : '超限 ❌'} ===`,
  );
  console.log(`报告：${join(OUT_DIR, 'brightness-report.json')}`);
}

main();
