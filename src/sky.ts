// 亮星增亮校样（附件 case 2）的纯绘制引擎。
//
// 规则与附件《复现说明》严格一致：
// - 星图原生画布 240×120；每颗星是中心 ±3 的 7×7 方块；
// - 经度以每度 4 列编码在 1440 列环上，A 版 0 度、单幕、跨 0 环绕投影；
// - 星点按编号升序绘制，较大编号后画，自然盖住较小编号；
// - 两套颜色：常亮 ink = #64e5e0 / #f8b640，增亮态仅把 721 号起的讲解星
//   换成 #dffffb / #ffd993；天幕底色恒为 #0b1328；
// - 增亮/恢复只改变 721+ 讲解星的颜色，因此受损像素只可能落在这些星的 7×7
//   方块并集内。本引擎把这些方块按相交关系合并成若干“脏块”，每次切换只对
//   脏块做：先提交底色恢复，再按编号升序把所有与脏块相交的星（含压在旁边的
//   普通星）裁剪回脏块内重画。脏块外的画布像素逐位不动，脏块内重建结果与
//   整屏重绘完全一致——星号、位置、遮挡顺序、背景全部保住。

export const WIDTH = 240;
export const HEIGHT = 120;
export const RADIUS = 3;
export const SQUARE = 2 * RADIUS + 1; // 7
export const WORLD = 1440; // 360 度 × 4 列/度
export const HALF_WORLD = WORLD / 2;

export const DAY_SKY = '#0b1328';
/** 第一套颜色：常亮青 / 橙（ink 0 / ink 1）。 */
export const INK_COLORS = ['#64e5e0', '#f8b640'] as const;
/** 第二套颜色：增亮讲解星的浅青 / 浅橙（仅 id >= 721）。 */
export const BRIGHT_COLORS = ['#dffffb', '#ffd993'] as const;
export const HIGHLIGHT_FROM_ID = 721;

export type Level = 0 | 1;
export type Phase = 'initial' | 'brighten' | 'restore';

export interface Star {
  id: number;
  longitude: number; // 四分之一度列坐标，0..1439
  height: number; // 原生行坐标（中心）
  ink: number; // 0 青 / 1 橙
}

export interface Dot {
  id: number;
  x: number; // 投影后的中心列（原生像素坐标）
  y: number; // 中心行
  ink: number;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface FillRecord extends Rect {
  kind: 'bg' | 'star';
  pixels: number; // 实际提交的原生像素数 w*h（裁剪后）
  color: string;
  id?: number;
}

export interface StepLedger {
  seq: number; // 第几次出画（初始 = 1，其后每次切换 +1）
  kind: Phase;
  round: number; // 往返序号（初始为 0；增亮为奇数步、恢复为偶数步）
  level: Level; // 本次画完后的亮度等级
  clickPerf: number; // 点击处理入口 performance.now()
  paintPerf: number; // 同步绘制完成 performance.now()
  drawMs: number; // 纯画布提交耗时
  confirmWaitMs?: number; // 点击入口到两个 rAF 出画确认的页面内等待（由 React 层回填）
  bgRects: Rect[]; // 本次为恢复背景提交的底色块
  bgCalls: number; // 底色 fillRect 提交次数（更新次数之一）
  bgPixels: number; // 恢复背景实际提交的原生像素（重复提交照计）
  starCalls: number; // 星点 fillRect 提交次数
  starPixels: number; // 星点提交的原生像素
  totalFillCalls: number;
  totalFillPixels: number;
  fills: FillRecord[]; // 逐笔提交，供验收脚本与画布钩子交叉核对
}

export interface SkyHook {
  entry: number;
  version: string;
  centre: number;
  readonly level: Level;
  readonly paintSeq: number;
  readonly toggleCount: number;
  readonly dirtyRects: Rect[];
  readonly log: StepLedger[];
  snapshot(): SkySnapshot;
}

export interface SkySnapshot {
  entry: number;
  version: string;
  centre: number;
  level: Level;
  paintSeq: number;
  toggleCount: number;
  dirtyRects: Rect[];
  log: StepLedger[];
  restoreBackground: { round: number; bgPixels: number; bgCalls: number; totalFillCalls: number; drawMs: number }[];
  cumulativeRestoreBgPixels: number;
}

/** 环上最短差，结果落在 [-720, 720)，天然支持跨 0 度。 */
export function wrapDelta(dx: number): number {
  return ((((dx + WORLD + HALF_WORLD) % WORLD) + WORLD) % WORLD) - HALF_WORLD;
}

/** 附件 strategy.load：case !== 0 时读取紧凑四元组 *-frozen.json。 */
export async function loadStars(version: 'A' | 'B' = 'A'): Promise<Star[]> {
  const caseNo = Number(import.meta.env.VITE_SKY_CASE || 2);
  const frozen = caseNo !== 0;
  const base = `${import.meta.env.BASE_URL}sky/`;
  const response = await fetch(`${base}${version}${frozen ? '-frozen' : ''}.json`);
  if (!response.ok) throw new Error('星表无法读取');
  if (!frozen) return (await response.json()) as Star[];
  const rows = (await response.json()) as Array<[number, number, number, number]>;
  return rows.map(([id, longitude, height, ink]) => ({ id, longitude, height, ink }));
}

/** A 版 0 度单幕投影；返回按编号升序的可见星点（决定盖画顺序）。 */
export function projectDots(stars: Star[], centre = 0): Dot[] {
  const origin = centre * 4;
  return stars
    .flatMap(({ id, longitude, height: y, ink }) => {
      const dx = wrapDelta(longitude - origin);
      if (dx < -WIDTH / 2 || dx >= WIDTH / 2) return []; // 左含右不含
      return [{ id, x: dx + WIDTH / 2, y, ink }];
    })
    .sort((a, b) => a.id - b.id);
}

/** 星点的 7×7 方块（中心 ±3），坐标可能越界，绘制时再按画布/脏块裁剪。 */
export function starRect(dot: Dot): Rect {
  return { x: dot.x - RADIUS, y: dot.y - RADIUS, w: SQUARE, h: SQUARE };
}

export function rectsOverlap(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

/** 把相交（含链式相交）的方块合并为最小包围矩形。 */
export function mergeRects(rects: Rect[]): Rect[] {
  let current = rects.map((r) => ({ ...r }));
  let mergedAny = true;
  while (mergedAny) {
    mergedAny = false;
    const used = new Array<boolean>(current.length).fill(false);
    const next: Rect[] = [];
    for (let i = 0; i < current.length; i += 1) {
      if (used[i]) continue;
      let r = { ...current[i] };
      used[i] = true;
      let grew = true;
      while (grew) {
        grew = false;
        for (let j = 0; j < current.length; j += 1) {
          if (used[j]) continue;
          const b = current[j];
          if (!rectsOverlap(r, b)) continue;
          const x = Math.min(r.x, b.x);
          const y = Math.min(r.y, b.y);
          const right = Math.max(r.x + r.w, b.x + b.w);
          const bottom = Math.max(r.y + r.h, b.y + b.h);
          r = { x, y, w: right - x, h: bottom - y };
          used[j] = true;
          grew = true;
          mergedAny = true;
        }
      }
      next.push(r);
    }
    current = next;
  }
  return current.sort((a, b) => a.x - b.x || a.y - b.y);
}

/** 本次亮度切换可能变色的讲解星方块合并出的脏块（A@0 实测为 3 块）。 */
export function buildDirtyRects(dots: Dot[]): Rect[] {
  const highlightBoxes = dots.filter((d) => d.id >= HIGHLIGHT_FROM_ID).map(starRect);
  return mergeRects(highlightBoxes);
}

export function colorFor(dot: Dot, level: Level): string {
  if (level === 1 && dot.id >= HIGHLIGHT_FROM_ID) return BRIGHT_COLORS[dot.ink];
  return INK_COLORS[dot.ink];
}

function clippedRect(box: Rect, clip: Rect): Rect | null {
  const x0 = Math.max(box.x, clip.x, 0);
  const y0 = Math.max(box.y, clip.y, 0);
  const x1 = Math.min(box.x + box.w - 1, clip.x + clip.w - 1, WIDTH - 1);
  const y1 = Math.min(box.y + box.h - 1, clip.y + clip.h - 1, HEIGHT - 1);
  if (x0 > x1 || y0 > y1) return null;
  return { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

/**
 * 持有可见星点与脏块，负责初始整屏出画与每次往返的脏块重建。
 * 所有对可见画布的写入都经过这里，记账与真实 fillRect 一一对应。
 */
export class SkyRenderer {
  readonly ctx: CanvasRenderingContext2D;
  readonly dots: Dot[];
  readonly dirtyRects: Rect[];
  level: Level = 0;
  paintSeq = 0;
  toggleCount = 0;
  readonly log: StepLedger[] = [];

  constructor(canvas: HTMLCanvasElement, dots: Dot[]) {
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('无法获取 2D 画布上下文');
    this.ctx = ctx;
    this.dots = dots;
    this.dirtyRects = buildDirtyRects(dots);
  }

  /** 初始画面：整块底色 + 全部星点按编号升序整屏绘制（只在首次出画时一次）。 */
  renderInitial(clickPerf: number = performance.now()): StepLedger {
    const fills: FillRecord[] = [];
    this.ctx.fillStyle = DAY_SKY;
    this.ctx.fillRect(0, 0, WIDTH, HEIGHT);
    fills.push({ kind: 'bg', x: 0, y: 0, w: WIDTH, h: HEIGHT, pixels: WIDTH * HEIGHT, color: DAY_SKY });

    for (const dot of this.dots) {
      const r = clippedRect(starRect(dot), { x: 0, y: 0, w: WIDTH, h: HEIGHT });
      if (!r) continue;
      const color = colorFor(dot, 0);
      this.ctx.fillStyle = color;
      this.ctx.fillRect(r.x, r.y, r.w, r.h);
      fills.push({ kind: 'star', ...r, pixels: r.w * r.h, color, id: dot.id });
    }

    this.level = 0;
    this.paintSeq = 1;
    const paintPerf = performance.now();
    const ledger = this.buildLedger('initial', 0, 0, clickPerf, paintPerf, fills);
    this.log.push(ledger);
    return ledger;
  }

  /**
   * 一次亮度切换（增亮或恢复）。同步完成画布提交后返回记账。
   * 每个脏块：先整块补底色（恢复背景提交），再把所有与脏块相交的星
   * （dots 已按编号升序）裁剪到脏块内重画，保证遮挡顺序与普通星不丢。
   */
  toggle(clickPerf: number = performance.now()): StepLedger {
    const n = this.toggleCount + 1;
    this.toggleCount = n;
    const round = Math.ceil(n / 2);
    const kind: Phase = n % 2 === 1 ? 'brighten' : 'restore';
    const next: Level = kind === 'brighten' ? 1 : 0;
    const fills: FillRecord[] = [];

    for (const dirty of this.dirtyRects) {
      // 1) 仅在脏块范围内恢复天幕背景（不是整块 240×120）。
      this.ctx.fillStyle = DAY_SKY;
      this.ctx.fillRect(dirty.x, dirty.y, dirty.w, dirty.h);
      fills.push({
        kind: 'bg',
        x: dirty.x,
        y: dirty.y,
        w: dirty.w,
        h: dirty.h,
        pixels: dirty.w * dirty.h,
        color: DAY_SKY,
      });

      // 2) 重建脏块内的全部星点（含压在讲解星旁边/下面的普通星），
      //    裁剪到脏块，绝不写脏块外的稳定像素。
      for (const dot of this.dots) {
        const box = starRect(dot);
        if (!rectsOverlap(dirty, box)) continue;
        const r = clippedRect(box, dirty);
        if (!r) continue;
        const color = colorFor(dot, next);
        this.ctx.fillStyle = color;
        this.ctx.fillRect(r.x, r.y, r.w, r.h);
        fills.push({ kind: 'star', ...r, pixels: r.w * r.h, color, id: dot.id });
      }
    }

    this.level = next;
    this.paintSeq += 1;
    const paintPerf = performance.now();
    const ledger = this.buildLedger(kind, round, next, clickPerf, paintPerf, fills);
    this.log.push(ledger);
    return ledger;
  }

  private buildLedger(
    kind: Phase,
    round: number,
    level: Level,
    clickPerf: number,
    paintPerf: number,
    fills: FillRecord[],
  ): StepLedger {
    const bg = fills.filter((f) => f.kind === 'bg');
    const star = fills.filter((f) => f.kind === 'star');
    return {
      seq: this.paintSeq,
      kind,
      round,
      level,
      clickPerf,
      paintPerf,
      drawMs: Number((paintPerf - clickPerf).toFixed(3)),
      bgRects: bg.map(({ x, y, w, h }) => ({ x, y, w, h })),
      bgCalls: bg.length,
      bgPixels: bg.reduce((sum, f) => sum + f.pixels, 0),
      starCalls: star.length,
      starPixels: star.reduce((sum, f) => sum + f.pixels, 0),
      totalFillCalls: fills.length,
      totalFillPixels: fills.reduce((sum, f) => sum + f.pixels, 0),
      fills,
    };
  }

  snapshot(): SkySnapshot {
    const restoreBackground = this.log
      .filter((l) => l.kind === 'restore')
      .map((l) => ({
        round: l.round,
        bgPixels: l.bgPixels,
        bgCalls: l.bgCalls,
        totalFillCalls: l.totalFillCalls,
        drawMs: l.drawMs,
      }));
    return {
      entry: 2,
      version: 'A',
      centre: 0,
      level: this.level,
      paintSeq: this.paintSeq,
      toggleCount: this.toggleCount,
      dirtyRects: this.dirtyRects.map((r) => ({ ...r })),
      log: this.log.map((l) => ({ ...l, bgRects: l.bgRects.map((r) => ({ ...r })), fills: l.fills.map((f) => ({ ...f })) })),
      restoreBackground,
      cumulativeRestoreBgPixels: restoreBackground.reduce((s, r) => s + r.bgPixels, 0),
    };
  }
}
