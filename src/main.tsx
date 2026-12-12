import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  SkyRenderer,
  loadStars,
  projectDots,
  type StepLedger,
} from './sky';
import './style.css';

// 本题固定为附件 case 2：A 版、中心朝向 0 度的“亮星增亮校样”。
const ENTRY = Number(import.meta.env.VITE_SKY_CASE || 2);
const VERSION = 'A' as const;
const CENTRE = 0;
const READY_KEY = `${VERSION}-${CENTRE}-0`;
const BG_BUDGET = 9000;

function App() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rendererRef = useRef<SkyRenderer | null>(null);
  const clickPerfRef = useRef<number>(0);
  const [ready, setReady] = useState('');
  const [problem, setProblem] = useState('');
  const [level, setLevel] = useState<0 | 1>(0);
  const [, setTick] = useState(0);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const stars = await loadStars(VERSION);
        if (!alive || !canvasRef.current) return;
        const dots = projectDots(stars, CENTRE);
        const renderer = new SkyRenderer(canvasRef.current, dots);
        renderer.renderInitial();
        rendererRef.current = renderer;

        // 供验收脚本与外部核对读取的稳定钩子（只读快照 + 实时引用）。
        const hook = {
          entry: ENTRY,
          version: VERSION,
          centre: CENTRE,
          get level() {
            return renderer.level;
          },
          get paintSeq() {
            return renderer.paintSeq;
          },
          get toggleCount() {
            return renderer.toggleCount;
          },
          dirtyRects: renderer.dirtyRects,
          get log() {
            return renderer.log;
          },
          snapshot: () => renderer.snapshot(),
        };
        window.__SKY__ = hook;

        setReady(READY_KEY);
        setTick((t) => t + 1);
      } catch {
        if (alive) setProblem('合成星图无法读取');
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  function handleToggle() {
    const renderer = rendererRef.current;
    if (!renderer || ready !== READY_KEY) return;
    // 在点击处理的第一时间打点；渲染在同一任务内同步提交到画布。
    clickPerfRef.current = performance.now();
    const ledger: StepLedger = renderer.toggle(clickPerfRef.current);
    // 两个 rAF 后视为该步已实际出画，回填页面内等待（与验收脚本的出画确认同口径）。
    const clickStart = clickPerfRef.current;
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        ledger.confirmWaitMs = Number((performance.now() - clickStart).toFixed(2));
        setTick((t) => t + 1);
        window.dispatchEvent(
          new CustomEvent('sky:confirmed', {
            detail: { seq: ledger.seq, kind: ledger.kind, confirmWaitMs: ledger.confirmWaitMs },
          }),
        );
      });
    });
    setLevel(renderer.level);
    setTick((t) => t + 1);
    window.dispatchEvent(
      new CustomEvent('sky:painted', {
        detail: { seq: ledger.seq, kind: ledger.kind, level: ledger.level },
      }),
    );
  }

  const log = rendererRef.current?.log ?? [];
  const restoreRows = log.filter((l) => l.kind === 'restore');
  const cumulativeBg = restoreRows.reduce((sum, l) => sum + l.bgPixels, 0);
  const paintSeq = rendererRef.current?.paintSeq ?? 0;

  return (
    <main data-entry={ENTRY} data-ready={ready} data-paint-seq={paintSeq} data-level={level}>
      <header className="page-head">
        <h1>亮星增亮校样 · A 版 0°</h1>
        <p className="sub">
          星团讲解反复突出 721 号起的讲解星；增亮使用浅青 <code>#dffffb</code> / 浅橙{' '}
          <code>#ffd993</code>，常亮使用 <code>#64e5e0</code> / <code>#f8b640</code>，天幕{' '}
          <code>#0b1328</code>。每次切换只重建脏块，恢复常亮后普通星仍在原位。
        </p>
      </header>

      <div className="stage">
        <section className="screen-col" aria-label="星图画布">
          <nav aria-label="星图状态">
            <span className="badge">星表 {VERSION} · 朝向 {CENTRE}° · 单幕 240×120 原生像素</span>
            <span className={`badge state ${level === 1 ? 'is-bright' : ''}`}>
              {level === 1 ? '当前：增亮讲解星' : '当前：常亮'}
            </span>
          </nav>
          <div className="chart">
            <canvas id="sky" ref={canvasRef} width={240} height={120} aria-label="放映星图" />
          </div>
          <div className="controls">
            <button id="expose" type="button" disabled={ready !== READY_KEY} onClick={handleToggle}>
              {level === 1 ? '恢复常亮' : '增亮讲解星'}
            </button>
            <p role="status" className="status">
              {problem || (ready === READY_KEY ? '星图就绪：每轮先“增亮讲解星”，再“恢复常亮”，共四次往返。' : '等待星图')}
            </p>
          </div>
        </section>

        <section className="ledger-col" aria-label="重绘记账">
          <h2>恢复背景重绘记账</h2>
          <p className="budget-line" id="budget" data-limit={BG_BUDGET} data-used={cumulativeBg}>
            四次恢复提交背景原生像素 <strong>{cumulativeBg}</strong> / {BG_BUDGET}
            <span className={cumulativeBg <= BG_BUDGET ? 'ok' : 'bad'}>
              {cumulativeBg <= BG_BUDGET ? ' 达标' : ' 超限'}
            </span>
          </p>
          <div className="table-wrap">
            <table id="round-table">
              <thead>
                <tr>
                  <th scope="col">步</th>
                  <th scope="col">往返</th>
                  <th scope="col">动作</th>
                  <th scope="col">背景块</th>
                  <th scope="col">背景像素</th>
                  <th scope="col">提交数</th>
                  <th scope="col">绘制ms</th>
                </tr>
              </thead>
              <tbody>
                {log.map((l) => (
                  <tr key={l.seq} data-seq={l.seq} data-kind={l.kind} data-level={l.level}>
                    <td>{l.seq}</td>
                    <td>{l.kind === 'initial' ? '初始' : l.round}</td>
                    <td>{l.kind === 'initial' ? '整屏出画' : l.kind === 'brighten' ? '增亮' : '恢复常亮'}</td>
                    <td>{l.bgCalls}</td>
                    <td className="num">{l.bgPixels}</td>
                    <td className="num">{l.totalFillCalls}</td>
                    <td className="num">{l.drawMs.toFixed(3)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="note">
            像素按 <code>fillRect</code> 实际提交的原生面积累加，重复提交照计；完整逐笔记录见
            <code> window.__SKY__.snapshot().log</code> 与 <code>test-results/brightness-report.json</code>。
          </p>
        </section>
      </div>
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
