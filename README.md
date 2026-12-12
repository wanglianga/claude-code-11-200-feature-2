# 亮星增亮校样（A 版 0°）· 四次往返局部重绘修订

天文馆星图放映台「亮星增亮校样」（附件 `.env` 固定 `VITE_SKY_CASE=2`）的修订交付。
本题要求：A 版、中心朝向 **0 度** 的常亮与增亮反复切换，共 **四次往返**；增亮只把
**721 号起的讲解星**换成附件给定的第二套颜色，恢复常亮后普通星必须仍在原位置，
星号、位置、遮挡顺序与背景全部保住；在 **800×640、设备像素比 1 的空缓存 Chromium**
下逐步实画、逐步核对整屏色槽；从初始完成到最后恢复，为恢复背景实际提交给可见画布的
原生像素合计 **≤ 9000**（重复提交照计）。

本仓库**根目录就是附件根目录对应的当前独立任务入口**（React 19 + TypeScript + Vite，
单幕 `#sky` 画布恒为 240×120 原生像素、CSS 放大到 480×240、`image-rendering: pixelated`）。
`fixture/` 是题目附件的预留副本，不参与根目录构建与 Docker 镜像（已在 `.dockerignore` 排除）。

## 旧台问题与本次修订

旧实现（附件 `src/strategy.ts` 的 `paint`）每次亮度切换都执行
`fillStyle=底色; fillRect(0,0,240,120)`——**每改一次亮度就重画整块 28800 原生像素的
背景**；若切换时只补画讲解星方块，脏块内被讲解星压住/相邻的普通星会被底色覆盖后不再
补回，表现为普通星丢失或移位。

修订后的 `src/sky.ts` 采用**脏块增量重建**：

1. **首次出画**仍整屏绘制一次：整块 `#0b1328` 底 + 全部 125 颗可见星按编号升序盖画。
2. 亮度只影响 `id ≥ 721` 的讲解星颜色，因此可能变化的像素只落在这些星的 7×7 方块并集内。
   把 0° 可见的 6 颗讲解星（721、722、723、724、725、727；726 投影到窗外不可见）的
   方块按相交/链式相交合并成 **3 个脏块**。
3. 每次切换（增亮或恢复）对每个脏块只做两件事：
   - 在**脏块矩形内**提交一次底色 `fillRect` 恢复背景（不是整块画布）；
   - 按编号升序重画**所有与脏块相交的星**（含压在旁边的普通星 435、330、581），
     且每颗星的落笔矩形裁剪到脏块内，绝不写脏块外的稳定像素。
4. 脏块外逐位不动；脏块内重建结果与「整屏重画」逐像素一致（已用独立参考实现对 9 个
   状态、共 9×28800 像素逐一比对，0 不符；四次恢复帧与初始帧 SHA-256 完全相同）。

## 两套颜色（严格使用附件给定值）

| 用途 | ink 0（青） | ink 1（橙） | 背景 |
| --- | --- | --- | --- |
| 常亮 `level=0`（全部星） | `#64e5e0` | `#f8b640` | `#0b1328` |
| 增亮 `level=1`（仅 id ≥ 721 讲解星） | `#dffffb` | `#ffd993` | `#0b1328` |

## A@0 脏块与重绘预算（由 `public/sky/A-frozen.json` 实测）

星表 727 条（紧凑四元组，与 `A.json` 同数据）；A@0 单幕环绕投影后可见 **125** 颗。

| 脏块（原生像素坐标） | 尺寸 | 背景像素/次 | 块内相交的普通星（被一并重建） | 块内讲解星 |
| --- | --- | --- | --- | --- |
| `(113,32)` | 13×11 | 143 | **435**（中心 118,44，压在块下缘） | 721/722/723/727（紧密星团） |
| `(134,32)` | 7×7 | 49 | **330**（中心 131,31，角部相交） | 724 |
| `(169,35)` | 7×7 | 49 | **581**（中心 169,38，与 725 重叠） | 725 |
| **合计** | — | **241 / 3 次底色提交** | — | 6 颗可见 |

- 每次恢复常亮：背景提交 **3 笔、241 原生像素**；连同 9 个被裁剪的星点落笔，
  一次切换共 **12 笔 `fillRect`**。
- 四次往返的**恢复背景**提交合计：`4 × 241 = 964` 原生像素、`4 × 3 = 12` 次背景更新，
  远低于 **9000** 上限（约为预算的 10.7%；重叠/重复提交均照计，此处每次都是全新提交）。
- 对照旧台：仅四次恢复的整块背景就是 `4 × 28800 = 115200` 像素，且会丢星。

整屏色槽（240×120，alpha 全 255；像素数为本次实测）：

| 状态 | `#0b1328` | `#f8b640` | `#64e5e0` | `#ffd993` | `#dffffb` |
| --- | ---: | ---: | ---: | ---: | ---: |
| 初始 / 四次恢复（常亮） | 23606 | 3056 | 2138 | — | — |
| 四次增亮（增亮态，四帧完全相同） | 23606 | 2910 | 2073 | 146 | 65 |

## 本地开发

运行时：Node 22 + npm（本机固定入口 `/opt/node-22/bin/node`、`/opt/node-22/bin/npm`；
npm 已配置 `https://registry.npmmirror.com`）。

```bash
npm ci          # 或 npm install；lockfile 与 package.json 已同步
npm run dev     # Vite 开发服务器 http://127.0.0.1:5173
npm run build   # 类型无关的 Vite 生产构建，产出 dist/（base=./，可放任意静态目录）
npm run preview # 本地静态预览 http://127.0.0.1:4199
```

**无测试账号**：本应用是纯前端静态星图，星表随 `public/sky/A-frozen.json` 等发布，
不涉及登录、后端或数据库。

## 一键启动（Docker / Compose）

交付物含多阶段 `Dockerfile`（Node 22 构建 `dist/` → nginx 1.27-alpine 托管）与
`docker-compose.yml`，nginx 对 `/sky/` 设置 `no-cache`、对带哈希的 `/assets/` 长缓存，
Docker 配置文件均为 LF 行尾。

```bash
# 默认发布到宿主机 8080
docker compose up --build
# 本批次验收端口为 3200（任务环境变量 CC_PUBLISH_PORT=3200，compose 自动插值）
CC_PUBLISH_PORT=3200 docker compose up --build   # 然后访问 http://127.0.0.1:3200
```

> 说明：当前隔离沙箱内没有 `docker` 可执行文件/守护进程，**未实际构建镜像**；
> 已在容器内原样验证镜像构建的两步——`npm ci`（干净安装 64 包成功）与
> `npm run build`（成功产出 `dist/`），并用 Python 静态服务器在 **127.0.0.1:3200**
> 托管同一份 `dist/`、以 `--url` 模式跑通下面的验收脚本（等价于 nginx 根路径静态托管）。

## 本题验证方式（800×640 / DPR1 / 空缓存 Chromium，四次往返）

```bash
npm run build
npm run verify
# 等价于：node scripts/brightness-check.mjs
# 脚本会自行在 4199 端口启动 vite preview，并用全局 Playwright 1.65.1 自带的
# Chromium 159（Google Chrome for Testing）新建全新 BrowserContext：
# viewport 800×640、deviceScaleFactor 1（并在页面实测 innerWidth/innerHeight/dpr 断言）。

# 验收已由 Docker/静态服务器发布的地址（例如 compose 的 3200 端口）：
npm run verify -- --url http://127.0.0.1:3200
```

`scripts/brightness-check.mjs` 严格按题设执行：

1. 全新浏览器 + 全新上下文 = 空缓存（无持久化 profile、无历史 HTTP 缓存）；
2. 等待 `main[data-ready="A-0-0"]` 与 `window.__SKY__.paintSeq`，再过两个 rAF，
   对**初始常亮画面**做整屏 240×120 色槽与逐像素核对；
3. 共 4 轮，每轮真实点击 `#expose` 两次（`增亮讲解星` → `恢复常亮`），合计 8 次；
   每一步都轮询 `getImageData` 与**独立参考投影实现**逐像素一致、并再过两个 rAF
   才继续（每步“实际画好后再继续”）；
4. 通过 `context.addInitScript` 在页面脚本前包裹
   `CanvasRenderingContext2D.prototype.fillRect`，独立记录每一步提交给 `#sky`
   （240×120 画布）的每笔 `x/y/w/h/面积/fillStyle/变换`，按底色 `#0b1328`
   归并出“恢复背景像素/背景更新次数”，并与应用自记账 `window.__SKY__.snapshot().log`
   逐笔交叉核对；
5. 对 9 个状态记录整屏 RGBA 色槽直方图，断言两套颜色出现/消失正确；断言四次恢复帧
   与初始帧 SHA-256 相同、四次增亮帧彼此相同；断言实测视口为 800×640@1、
   无页面错误；
6. 预算断言：四次恢复背景原生像素合计 **≤ 9000**，否则非零退出；任何像素/断言不符
   同样以退出码 1 失败。

产物写入 `test-results/`：`brightness-report.json`（完整数值、逐笔调用、色槽、不变量）、
`brightness-00-initial-viewport.png`（800×640 初始整屏）、
`brightness-final-restore-viewport.png`（第四次恢复后的 800×640 整屏）、
`brightness-00-initial-canvas.png` 与 `brightness-step-01..08-*.png`（每步画布截图）。

### 本次实测记录（最终一次 `npm run verify`，机器：本隔离容器）

画面正确性：9 个状态 × 整屏像素与参考实现**逐像素 0 不符**；
`invariants` 全部 `true`（`allStatesPixelExact / allRestoresEqualInitial /
allBrightenEqualFirst / monitorLedgerMatch / budgetOk / noPageErrors`），进程退出码 0。

第一次往返：

| 步骤 | 恢复背景像素 | 背景更新次数（底色 fillRect） | 该步总提交笔数 | 页面内出画等待（点击→双 rAF） | 纯绘制耗时 | 与初始一致 |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| 第 1 轮 · 增亮（step 1） | 241（脏块重建的底色） | 3 | 12 | 44.5 ms | 0.4 ms | — |
| 第 1 轮 · 恢复常亮（step 2） | **241** | **3** | 12 | **34.3 ms** | 0.2 ms | ✅ SHA 相同 |

其后各次恢复背景：

| 恢复 | 背景像素 | 背景更新次数 | 总提交笔数 | 页面内出画等待 | 纯绘制耗时 | 与初始一致 |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| 第 2 次（step 4） | 241 | 3 | 12 | 35.0 ms | 0.2 ms | ✅ |
| 第 3 次（step 6） | 241 | 3 | 12 | 26.5 ms | 0.0 ms | ✅ |
| 第 4 次（step 8） | 241 | 3 | 12 | 30.6 ms | 0.1 ms | ✅ |

**预算合计：四次恢复背景 964 原生像素 / 12 次底色更新 ≤ 9000，达标。**
等待随机器负载波动（脚本报告另存了含整屏像素回读/CDP 序列化的验收门墙钟
`waitMs`，约 0.5–0.7 s，那是校验脚本传输 115200 字节像素数组的开销，不是绘制等待；
上表 `confirmWaitMs` 才是页面内“实际画好（两个 rAF）”的等待口径，与旧台走查的
双 rAF 确认同口径）。完整逐次数值以 `test-results/brightness-report.json` 为准。

`--url http://127.0.0.1:3200` 对静态托管 `dist/` 的同样序列也已实跑通过
（视口实测 800×640@1，合计 964/9000，0 不符，退出码 0）。

## 目录结构

```
.env                       VITE_SKY_CASE=2（本题入口选择；代码默认也回落到 2）
index.html                 挂载 /src/main.tsx
package.json               dev/build/preview/verify 脚本与依赖
vite.config.ts             React 插件、base=./、preview 4199
Dockerfile                 node:22 构建 + nginx:1.27 发布（LF）
docker-compose.yml         端口 ${CC_PUBLISH_PORT:-8080}:80
docker/nginx.conf          SPA 回退、/sky no-cache、/assets 长缓存
src/sky.ts                 几何/两套颜色/脏块合并/增量重建渲染器与逐笔记账
src/main.tsx               放映台界面、#expose 往返按钮、记账表、window.__SKY__ 钩子
src/style.css              800×640 下的双栏布局与像素化画布样式
public/sky/A-frozen.json   A 版 727 星表（case 2 实际加载；与 A.json 同数据）
public/sky/A.json B.json B-frozen.json B-frozen.json track.json  附件全套数据
scripts/brightness-check.mjs  四次往返 + 色槽/像素/调用/等待/9000 预算验收脚本
test-results/              报告与截图（gitignore，验收产物）
```

页面在每次绘制后通过 `window.__SKY__.snapshot()` 暴露：当前等级/序号、3 个脏块、
逐笔 `fills`（kind/x/y/w/h/pixels/color/id）、每步 `bgPixels/bgCalls/totalFillCalls/
drawMs/confirmWaitMs` 以及 `cumulativeRestoreBgPixels`，便于外部验收独立取数。
