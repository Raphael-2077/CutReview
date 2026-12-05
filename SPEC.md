# SPEC.md — AI 视频审片与提示词生成工作台（MVP 完整架构与像素级 UI/UX 执行规范）

> 本文档为 Codex 代码执行端的唯一最高规范。严格按本文档的目录结构、数据模型、技术实现方案、色值、间距、圆角、阴影、字体层级与交互细节实现，严禁擅自更改配色、删减功能或简化交互。
> **禁止修改**根目录的 `AGENTS.md`、`SPEC.md`、`初版设计文档.md`、`彩色垂直投影带颜色.jpeg` 及 `.agent/` 目录。

---

## 0. 【当前最高优先级】Round 2 迭代工单：轻量快拖即时代理帧覆盖方案（Scrub Proxy Overlay）

> **背景与目标**：Round 1 已完成单飞合并 seek、双向速度感知磁吸与全局防缩放（基线提交 `4a149d8`）。在 Chrome / Edge 中因引擎未实现 `video.fastSeek()`，快拖长 GOP（2–5s 关键帧间隔）真实 MP4 时硬件解码器仍需从前一个 I 帧逐帧解码，导致 `video.seeking === true` 期间主画面短暂迟滞。
> 本轮落地**轻量即时代理帧方案**：由单个统一后台解码器完成时间轴缩略图与全片粗到细 `ImageBitmap` 代理帧预抽，在快拖且主 `<video>` 尚未落帧期间，以像素严格对齐的 `<canvas>` 同步绘制最近代理帧实现 60fps 跟手预览；一旦主 `<video>` 完成 `seeked`（或回到原位空闲），立即无缝切回原清 `<video>`。
>
> **范围与红线**：
> - 仅修改本工单涉及的业务源码；**严禁修改** `vite.config.ts`、`AGENTS.md`、`SPEC.md`、`初版设计文档.md`、`彩色垂直投影带颜色.jpeg` 及 `.agent/` 目录。
> - 不要重做已验收通过的三区静态悬浮卡片布局、色彩体系、快捷键、导出与 Prompt 编译器。
> - 完成后运行 `npx tsc --noEmit` 与 `npm run build` 验证零报错，**严禁执行任何 git 提交命令**，保留工作区增量变更待架构师验收。

### 任务 #1：新建统一后台解码与双层代理帧缓存模块（`src/utils/mediaProxy.ts`）

合并原 `MediaTrack.tsx` 独立后台解码器与全片快拖代理预抽为**单实例后台 `<video>` 控制器**（避免同时开启多个后台 `<video>` 抢占 Chromium 硬件解码槽位），供 `MediaTrack.tsx` 与 `VideoViewport.tsx` 共享。

- **核心参数常量（在文件顶部集中声明，便于微调）**：
  - `PROXY_LONG_EDGE = 360`：代理帧长边像素（16:9 为 `360×202`，9:16 为 `202×360`；原视频长边小于 `360` 时按 `Math.min(1, ...)` 不放大）。
  - `FILMSTRIP_LONG_EDGE = 160`：时间轴缩略图条轻量化 JPEG 长边像素。
  - `MAX_BASELINE_FRAMES = 160`：全片常驻基线代理帧上限。
  - `MAX_EPHEMERAL_PROXY_FRAMES = 80`：额外动态代理帧 LRU 上限（来自缩放后缩略图与主 `<video>` 顺手采集）。
  - `FILMSTRIP_CACHE_LIMIT = 240`：`MediaTrack` 缩略图 `dataUrl` LRU 下限（动态取 `Math.max(240, visibleTimes.length + 1)`）。
  - `BASELINE_MATCH_RATIO = 0.35`：若已解码帧与未完成基线槽位时间差 `<= baselineInterval * 0.35`，直接复用并标记该基线槽位已完成，不重复解码。
  - `CAPTURE_MIN_GAP_SECONDS = 0.18`：主 `<video>` 顺手采集去重最小间隔。

- **全片自适应基线间隔与“粗到细”二分递进预抽算法**：
  - 根据视频 `duration` 计算基线步长 `baselineInterval`：
    - `duration <= 40` 秒：`0.5` 秒（2 fps）
    - `duration <= 160` 秒：`1.0` 秒（1 fps）
    - `duration > 160` 秒：`duration / MAX_BASELINE_FRAMES`
  - 构造覆盖 `[0, Math.max(0, duration - 0.05)]` 的等间距基线时间点数组 `baselineSlots`（含首帧与尾帧，长度 `<= MAX_BASELINE_FRAMES + 1`）。
  - **禁止线性从 `0s` 顺序抽到末尾**，必须按**二分中点 BFS 顺序（Progressive Coarse-to-Fine）**排列预抽队列：先抽首帧 `0`、尾帧 `end`、中点 `50%`，再逐层抽取 `25% / 75%`、`12.5% / 37.5% / 62.5% / 87.5%`……确保打开视频 `< 400ms` 即完成全片粗略覆盖，随后数秒内平滑加密至完整基线密度。

- **单后台 `<video>` 双优先级调度与活跃让路（Pause Arbitration）**：
  - 通过 `openVideo(url, false, signal)` 懒创建**唯一**后台 `<video>`；同时准备两张独立离屏画布：`proxyCanvas`（`PROXY_LONG_EDGE`）与 `stripCanvas`（`FILMSTRIP_LONG_EDGE`），以及专供 `captureFromVideo` 使用的独立 `harvestCanvas`（防止并发覆写）。
  - **优先级 1（最高）**：`visibleFilmstripQueue`（`MediaTrack` 当前屏幕缺失的缩略图时间点，倒序入栈并从栈尾 `pop()` 实现从左向右填图）。每解出一帧：
    1. 绘制到 `stripCanvas` 产出 `image/jpeg`（质量 `0.74`）存入 `filmstripCache`（LRU 裁剪）并触发缩略图订阅通知。
    2. 同时绘制到 `proxyCanvas` 并在 `typeof createImageBitmap === 'function'` 时生成 `ImageBitmap` 写入代理缓存（命中邻近未完成基线槽位则升格为常驻基线帧并推进预热计数，否则写入 `ephemeralProxies` LRU）。
  - **优先级 2（后台空闲预热）**：仅当 `visibleFilmstripQueue` 为空且 `!paused` 时，从 `baselineQueue` 取出下一个尚未被邻近帧覆盖的时间点，解码后仅捕获 `PROXY_LONG_EDGE` 的 `ImageBitmap` 存入 `baselineProxies` 并更新预热进度；每帧之间通过 `await new Promise(resolve => window.setTimeout(resolve, 0))` 礼让主线程。
  - **硬件解码让路 `setPaused(paused: boolean)`**：当 `paused === true`（主视频正在播放、正在拖动游标或正在导出截图）时，后台循环在当前等待边界挂起（等待恢复 Promise），**绝不销毁后台 `<video>`**，待 `setPaused(false)` 后立即断点续抽。

- **主 `<video>` 零额外解码顺手采集 `captureFromVideo(time: number, video: HTMLVideoElement)`**：
  - 当主 `<video>` 完成 `loadeddata` 或 `seeked` 且 `video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && video.videoWidth > 0` 时调用。
  - 若环境不支持 `createImageBitmap`，或当前代理缓存中已有时间距离 `< CAPTURE_MIN_GAP_SECONDS` 的帧，直接返回。
  - 同步将 `video` 绘制到独立 `harvestCanvas`（`PROXY_LONG_EDGE`）后异步 `createImageBitmap(harvestCanvas)` 入库；若 Promise 回调时控制器已 `dispose()`，必须立即调用 `bitmap.close()` 防止 GPU 内存泄漏。

- **内存安全与 O(log N) 最近邻查询接口**：
  - 合并 `baselineProxies` 与 `ephemeralProxies` 维护按 `time` 升序的懒刷新索引数组（仅入库/淘汰时置脏，60fps 查询纯二分查找、零数组拷贝）。
  - **强制 GPU 内存释放**：`ephemeralProxies` 发生 LRU 淘汰、同时间戳覆盖或调用 `dispose()` 时，必须对每个被移除的 `ImageBitmap` 调用 `bitmap.close()`。
  - 导出工厂函数 `createMediaProxy(url: string, duration: number)`，返回接口包含：
    - `baselineInterval: number`
    - `filmstripCache: Map<number, string>`
    - `setVisibleFilmstripTimes(times: number[]): void`
    - `setPaused(paused: boolean): void`
    - `captureFromVideo(time: number, video: HTMLVideoElement): void`
    - `findNearestProxy(targetTime: number): { time: number; bitmap: ImageBitmap; distance: number } | null`
    - `hasDenseProxyNear(targetTime: number, maxGapSeconds?: number): boolean`（默认 `maxGapSeconds = Math.max(1.5, baselineInterval * 1.15)`）
    - `getWarmProgress(): { completed: number; total: number; ratio: number; done: boolean }`
    - `subscribeFilmstrip(listener: () => void): () => void`
    - `subscribeProxy(listener: () => void): () => void`
    - `dispose(): void`（中止 AbortController、唤醒并终止暂停等待、`releaseVideo`、关闭全部 `ImageBitmap`、清空全部集合与监听）

### 任务 #2：升级单飞 Seek 控制器（`src/utils/videoScrubber.ts`）

在保留 Round 1 单飞合并、`fastSeek` 兼容（Firefox/Safari）与 watchdog 兜底的基础上，增加**密集代理覆盖下的快拖延迟解码（`deferSeek`）**与**精准生命周期回调**，避免快拖期间主 `<video>` 解码大量无用中间帧导致松手落帧排队变慢：

- 扩展类型签名：
  ```ts
  export type SeekOptions = { scrubbing?: boolean; fast?: boolean; deferSeek?: boolean }
  export type ScrubberCallbacks = {
    onFrameDecoded?: (renderedTime: number, video: HTMLVideoElement) => void
    onIdle?: (renderedTime: number) => void
    onSeekingChange?: (seeking: boolean) => void
  }
  export function createVideoScrubber(video: HTMLVideoElement, callbacks?: ScrubberCallbacks)
  ```
- 将 `SETTLE_MS` 调整为 `90`（ms）。
- **`deferSeek` 行为**：
  - 当 `options?.scrubbing && options?.deferSeek` 为 `true`（外层已确认当前快拖位置附近存在密集代理帧覆盖）时：
    - 清除旧 `settleTimer`，记录 `pendingTime = time`、`pendingFast = false`、`pendingDeferred = true`，通知 `onSeekingChange?.(true)`。
    - **不立即调用 `decodeLatest()`**（让硬件解码器保持空闲，专注响应最终停手位置），同时启动 `SETTLE_MS`（`90ms`）定时器在用户暂停移动时自动调用精确 `seek(time)`。
  - 当 `deferSeek` 为 `false`（慢拖、无密集代理帧回退、停手定时器触发、松手 `endScrub`、逐帧步进或点击播放）时：
    - 置 `pendingDeferred = false`，正常进入 `decodeLatest()`。
- **容差早退必须触发 `onIdle`（防代理图层卡死的关键修复）**：
  - 在 `decodeLatest()` 中，若 `(fast || !lastSeekWasFast) && Math.abs(video.currentTime - target) <= tolerance`（说明 `<video>` 本身已停在目标精确帧，不会触发新的 `seeked` 事件，例如用户快拖出去后又拖回原位置松手），在 `return` 前必须调用 `onIdle?.(video.currentTime)` 与 `onSeekingChange?.(false)`！
- **`checkCompletion()` 回调时机**：
  - 确认 `!video.seeking` 且 `inFlight` 复位后，先触发 `onFrameDecoded?.(video.currentTime, video)`。
  - 仅在 `!pendingDeferred` 时调用 `decodeLatest()` 追赶最新目标；若追赶后 `!inFlight && pendingTime === null && !video.seeking`，触发 `onIdle?.(video.currentTime)` 与 `onSeekingChange?.(false)`。
- `dispose()` 清理全部定时器、事件监听并释放内部引用。

### 任务 #3：全局状态与解码调度协调（`src/store/useReviewStore.tsx`）

- **托管单实例 `mediaProxy`**：
  - 在 `useWorkbench()` 中，当 `!isDemo && session?.mediaUrl && session.round.duration > 0` 时，通过 `useEffect` 创建 `createMediaProxy(session.mediaUrl, session.round.duration)` 并保存至 state（或 ref + state，确保 `VideoViewport` 与 `MediaTrack` 在换片时拿到新实例）；演示模式或关闭视频时为 `null`，清理函数中调用 `proxy.dispose()`。
- **明确三态拖动状态 `scrubMode: 'idle' | 'scrubbing' | 'settling'`**（可用 ref + 轻量订阅/state，避免破坏现有 60fps 渲染性能）：
  - `seek(seconds, options)`：
    - 若 `options?.scrubbing === true`：置 `scrubMode = 'scrubbing'`；计算 `const deferSeek = Boolean(options.fast && mediaProxy?.hasDenseProxyNear(t))`，调用 `previewScrubber.current?.seek(t, { scrubbing: true, fast: options.fast, deferSeek })`。
    - 若 `!options?.scrubbing`（逐帧步进 `←`/`→`、点击参考帧缩略图、点击播放等）：置 `scrubMode = 'idle'`，调用 `previewScrubber.current?.seek(t)` 走帧级精确解码，不激活代理覆盖。
  - `endScrub(finalTime)`：
    - 将时间钳位至 `[0, duration]`、同步 `updatePlayback(t)`、保持暂停并清空选中图形。
    - 若此前处于 `'scrubbing'`，将 `scrubMode` 转为 `'settling'`（允许代理帧在松手后的 ~100ms 精确解码窗口继续稳住目标画面，避免松手瞬间闪回旧帧），随后调用 `previewScrubber.current?.seek(t)`（精确、不延迟）。
    - 若调用后 `!previewScrubber.current?.isSeeking()`，立即将 `scrubMode` 复位为 `'idle'`。
  - 当 `videoScrubber` 触发 `onIdle` 时：若当前为 `'settling'`，立即将 `scrubMode` 复位为 `'idle'`。
  - 当 `playing` 变为 `true`、视频切换或发生播放错误时，重置 `scrubMode = 'idle'`。
- **后台预热暂停仲裁**：
  - 只要 `playing || scrubMode !== 'idle' || busy`，调用 `mediaProxy?.setPaused(true)`；当全部回到空闲后延时 `180ms` 再调用 `mediaProxy?.setPaused(false)`（确保主 `<video>` 刚刚完成落帧且用户未立刻继续操作后再恢复后台预抽）。
- 将 `mediaProxy`、`scrubMode` 及 `videoScrubber` 回调桥接能力暴露给 `VideoViewport.tsx` 与 `MediaTrack.tsx`。

### 任务 #4：零闪烁像素对齐代理覆盖层（`src/components/VideoViewport.tsx`）

在左上无卡片视频视口内增加与 `<video>` 100% 像素重合的轻量代理 `<canvas>` 图层，严格遵守**“永不劣于 `<video>`、零闪烁、无重影、零多余浮标”**四条准则：

- **图层结构（位于 `<div style={{ width, height }} className="relative overflow-hidden rounded-[6px] bg-black ...">` 内部）**：
  1. 原生 `<video>`（或演示模式 `<canvas ref={demo}>`）。
  2. 非演示模式紧随 `<video>` 之后渲染代理画布：
     ```tsx
     <canvas
       ref={proxyCanvasRef}
       aria-hidden="true"
       className="pointer-events-none absolute inset-0 block h-full w-full"
       style={{ opacity: 0 }}
     />
     ```
     - **严禁**添加 CSS `blur()` 滤镜、**严禁**添加 `transition-opacity` 淡出动效（避免切回原清 `<video>` 时产生半透明重影）、**严禁**在画面上叠加任何“代理预览中”文字角标。
  3. 顶层保持 `<AnnotationOverlay ... />` 与错误提示条不变（确保画板交互与 `canvasExport.ts` 原分辨率导出完全不受代理层影响）。
- **准确追踪主 `<video>` 屏幕实际已呈现时间戳 `lastRenderedVideoTimeRef`**：
  - 注意：赋值 `video.currentTime = target` 后 `video.currentTime` 属性会立刻变为 `target`，但屏幕画面在 `seeked` 前仍停留在旧帧！因此**只能**在以下时机更新 `lastRenderedVideoTimeRef.current`：
    - 切换 `mediaUrl` 时重置为 `null`。
    - `<video>` 触发 `loadeddata` 时设为 `video.currentTime`，并调用 `mediaProxy?.captureFromVideo(video.currentTime, video)`。
    - `<video>` 触发 `timeupdate` 且 `!video.seeking` 时设为 `video.currentTime`。
    - `videoScrubber` 触发 `onFrameDecoded(renderedTime, video)` 时设为 `renderedTime`，并调用 `mediaProxy?.captureFromVideo(renderedTime, video)`。
- **代理显隐与同步绘制状态机（直接操作 Canvas Ref 与 `style.opacity`，在 `useLayoutEffect` 中与游标同帧更新）**：
  - 阈值常量：
    - `PROXY_ADVANTAGE_SECONDS = Math.max(0.08, 2 / round.fps)`（只有当代理帧比当前 `<video>` 已呈现帧至少更接近 `80ms` 或 `2` 帧时才切入代理，保证慢速单帧微调始终保持原清 `<video>`）。
    - `MAX_PROXY_DISTANCE_SECONDS = Math.max(2.0, (mediaProxy?.baselineInterval ?? 1) * 2)`（防止显示距目标过远的过时帧）。
  - **强制隐藏**：当 `isDemo || !mediaProxy || !video || video.error`，或正常播放中（`playing && !video.paused && !scrubber?.isSeeking()`），或 `scrubMode === 'idle'`，或 `!scrubber?.isSeeking()` 时隐藏代理画布。
  - **切回原清 `<video>` 的防 1 帧旧图闪烁保护**：
    - 当代理当前可见且因 `seeked` / `onIdle` 即将切回 `<video>` 时，为防止 Chromium 硬件合成器在 `seeked` 后的当前帧尚未提交新纹理，使用 `video.requestVideoFrameCallback`（如支持）与 `requestAnimationFrame`（配 `34ms` 兜底）竞速 1 帧后再置 `proxyCanvas.style.opacity = '0'`；若在等待期间用户重新开始快拖，立即取消挂起的隐藏任务保持代理连续。
    - 若 `<video>` 原本就在目标精确帧（容差命中未发起新解码），直接同步隐藏。
  - **显示与刷新**：当 `(scrubMode === 'scrubbing' || scrubMode === 'settling') && scrubber?.isSeeking()` 时：
    - 调用 `const nearest = mediaProxy.findNearestProxy(currentTime)`；计算 `videoErr = lastRenderedVideoTimeRef.current === null ? Infinity : Math.abs(currentTime - lastRenderedVideoTimeRef.current)`。
    - 若代理尚未显示：仅当 `nearest && nearest.distance <= MAX_PROXY_DISTANCE_SECONDS && nearest.distance + PROXY_ADVANTAGE_SECONDS < videoErr` 时显示。
    - 若代理已显示：只要 `nearest && nearest.distance <= MAX_PROXY_DISTANCE_SECONDS && nearest.distance < videoErr` 即继续更新；若 `videoErr <= (nearest?.distance ?? Infinity)`（`<video>` 恰好追上并更近），立即切回原清 `<video>`。
    - 绘制时仅当 `nearest.bitmap !== lastDrawnBitmapRef.current` 才更新：若 `canvas.width !== bitmap.width || canvas.height !== bitmap.height` 同步调整画布内部分辨率，随后 1:1 `ctx.drawImage(nearest.bitmap, 0, 0)` 并置 `canvas.style.opacity = '1'`（交由浏览器 GPU 合成器高质量双线性放大到视口尺寸）。
  - 订阅 `mediaProxy.subscribeProxy(...)`：在拖动初期后台刚解出更近的代理帧且仍处于 `seeking` 时，即时补刷一次当前目标时间的代理画布。

### 任务 #5：重构 `MediaTrack.tsx` 复用统一解码器 + 极简 1.5px 预热微进度线

- **彻底移除 `MediaTrack.tsx` 内独立的 `createFilmstripDecoder` 实例**（及 `src/utils/mediaDecoder.ts` 中若已无外部引用的冗余 `createFilmstripDecoder`）：
  - 非演示模式下：将 `missing` 可见时间点直接提交给 `mediaProxy.setVisibleFilmstripTimes(missing)`，通过 `mediaProxy.subscribeFilmstrip(...)` + `requestAnimationFrame` 合并触发重绘，继续使用 `mediaProxy.filmstripCache`、离散阶梯 `FRAME_STEPS` 与 `visibleThumbnails()` 就近占位防闪烁逻辑。
  - 演示模式下：完整保留现有分批 `drawDemoFrame` 缩略图绘制逻辑。
- **全片代理预热极简微进度线（仅非演示模式渲染）**：
  - 紧贴 `MediaTrack` 上层缩略图条（`h-[46px]`）内顶缘叠加一条不占布局高度的极细指示线：
    - 外层轨道：`pointer-events-none absolute inset-x-0 top-0 z-10 h-[1.5px] overflow-hidden`
    - 进度条本体：`h-full w-full origin-left bg-black/25 transition-[transform,opacity] duration-200 ease-out`
    - 样式驱动：`style={{ transform: \`scaleX(\${warmRatio})\`, opacity: warmDone ? 0 : 1 }}`（从 `0` 平滑推进至 `1` 后淡出隐形，无文字噪音、不改变 `#FFFFFF` 底色与 `#E5E5E5` 上下描边结构）。

> **交付自检**：
> 1. 核验仅创建 **1 个** 后台 `<video>` 供缩略图与代理预热共享（播放/快拖/导出时自动暂停让路），切换视频或卸载时全部 `ImageBitmap` 均已 `.close()` 释放。
> 2. 核验快拖真实长 GOP MP4 时画面 60fps 跟手无冻结；松手或暂停移动 `90ms` 后立即以单次解码切回原清 `<video>` 且无 1 帧闪回旧图；快拖后拖回原位松手代理必隐藏不卡死；逐帧 `←`/`→`、播放与演示模式行为与画质 100% 不受影响。
> 3. 运行 `npx tsc --noEmit` 与 `npm run build` 验证零报错，**不要执行任何 git 提交命令**，保留工作区增量改动供首席架构师验收。

---

---

## 1. 产品定位与技术栈底座

### 1.1 产品定位
一款纯前端本地运行的轻量级视频审片台（Review-to-Prompt Workbench），面向 `Codex + lemo-opuscar` 代码驱动视频剪辑工作流：通过浏览器 File System Access API 直写本地项目目录 `./.review/round-N/`，将区间批注、画面框选/箭头标注与原分辨率参考帧编译为精准的结构化 Markdown Prompt 并复制到剪贴板。

### 1.2 技术栈与依赖
在项目根目录初始化以下工程底座（保留现有文档文件）：
- **构建工具**：Vite 6 + TypeScript（`strict: true`）
- **前端框架**：React 18+（函数组件 + Hooks）
- **样式方案**：Tailwind CSS v3.4+（配合 `postcss`、`autoprefixer`）
- **图标库**：`lucide-react`（全局统一线性图标，默认 `strokeWidth={1.75}`）
- **零重型第三方音视频库**：严禁引入 FFmpeg.wasm 等几十 MB 重依赖；MP4 帧率解析、视频抽帧缩略图、Web Audio 音频波形提取、离屏原分辨率 Canvas 导出均用原生浏览器 API 轻量实现。
- **验收脚本要求**：项目需配置 `npm run dev`、`npm run build` 和 `npx tsc --noEmit`，交付前必须运行 `npx tsc --noEmit` 与 `npm run build` 确保零 TypeScript 错误、零构建报错。

### 1.3 推荐源码目录结构
```text
index.html
package.json
tsconfig.json
tailwind.config.js
postcss.config.js
vite.config.ts
src/
├── main.tsx
├── App.tsx
├── index.css
├── types/
│   └── review.ts               # 核心数据结构定义
├── constants/
│   ├── palette.ts              # 5 色调色板（取自 彩色垂直投影带颜色.jpeg）与画笔色配置
│   └── presets.ts              # 意图标签、倍速档位、FPS 预设、默认模板名
├── utils/
│   ├── timecode.ts             # 秒/帧互转、时间码格式化、截图文件名生成
│   ├── mp4FpsParser.ts         # 轻量 MP4 ISO BMFF 头解析真实 FPS（moov->trak->mdia->mdhd/stts）
│   ├── fsWorkspace.ts          # File System Access API 封装、IndexedDB 句柄持久化、目录视频扫描、.review/round-N 读写
│   ├── mediaDecoder.ts         # 后台视频打开/释放/精准 seek 基础设施 & Web Audio API 波形采样提取（含大文件/无音轨保护）
│   ├── mediaProxy.ts           # 单后台解码器统一调度：时间轴缩略图 + 粗到细全片 ImageBitmap 代理帧缓存 + O(log N) 最近邻查询
│   ├── videoScrubber.ts        # 单飞合并 + fastSeek 兼容 + 密集代理快拖 deferSeek 与生命周期回调控制器
│   ├── canvasExport.ts         # 离屏原分辨率截图合成（视频帧 + 归一化向量标注 + 编号角标 -> PNG Blob）
│   ├── laneLayout.ts           # 重叠区间自动纵向分轨（贪心区间装箱算法）
│   ├── promptCompiler.ts       # 将当前 Round 编译为结构化 Markdown Prompt
│   └── demoGenerator.ts        # 零等待演示模式数据与合成 30fps 演示画面/波形渲染器
├── store/
│   └── useReviewStore.tsx      # 全局状态管理 + 撤销/重做历史栈（最多 50 步）
├── hooks/
│   └── useKeyboardShortcuts.ts # 焦点隔离全局快捷键监听
└── components/
    ├── EmptyWorkspaceState.tsx # 未绑定目录时的极简引导悬浮卡片（授权目录 / 恢复上次目录 / 体验演示模式）
    ├── TopBar.tsx              # 左上视口顶缘无卡片极简项目栏（目录、视频切换、Round 管理、FPS、模板名）
    ├── VideoViewport.tsx       # 左上无卡片视频预览视口（自适应 16:9 / 9:16 等任意画幅）
    ├── AnnotationOverlay.tsx   # 严格贴合视频真实内容区的透明向量画板（矩形框、方向箭头、编号徽章、实时坐标 HUD）
    ├── TransportPill.tsx       # 视频下方居中的纯白悬浮播控与画笔胶囊条
    ├── WorkOrderPanel.tsx      # 右上静态悬浮圆角卡片：修改工单编辑面板 + 全部总览与 Prompt 实时预览
    ├── ToastContainer.tsx      # 右下/顶部极简纯黑反馈 Toast
    └── timeline/
        ├── TimelineCard.tsx    # 底部通栏静态悬浮圆角卡片主容器
        ├── FrameRuler.tsx      # 纯白底 + 上下 1px 描边 + 浅灰精细逐帧刻度尺 Canvas
        ├── AnnotationLanes.tsx # 纯白浮动批注轨区（拖选新建、平移、调边缘、磁吸、边缘自动滚屏）
        └── MediaTrack.tsx      # 纯白底 + 上下 1px 描边只读原视频缩略图轨与浅灰音频波形轨
```

---

## 2. 视觉设计系统（防丑像素级规范）

### 2.1 核心配色方案（方案 A：纯黑 / 纯白极简工作台 + 指定 5 色时间轴体系）

| 视觉角色 | 精确色值 / Tailwind 类名 | 使用场景 |
| :--- | :--- | :--- |
| **底层工作台画布** | `#F5F5F5` (`bg-[#F5F5F5]`) | 全屏根容器底色；左上无卡片视频视口直接落在此画布上 |
| **静态悬浮卡片背景** | `#FFFFFF` (`bg-white`) | 右上工单面板、底部通栏时间轴卡片、视频下方播控胶囊条、弹窗/下拉菜单 |
| **卡片外描边** | `1px solid rgba(0,0,0,0.08)` (`border border-black/[0.08]`) | 所有静态悬浮卡片、胶囊条、下拉浮层 |
| **卡片静态悬浮阴影** | `shadow-[0_12px_32px_-4px_rgba(0,0,0,0.06),0_2px_6px_-1px_rgba(0,0,0,0.04)]` | 右上工单卡片、底部通栏时间轴卡片 |
| **轻量胶囊/浮层阴影** | `shadow-[0_6px_20px_-2px_rgba(0,0,0,0.07),0_1px_3px_rgba(0,0,0,0.04)]` | 视频下方悬浮播控胶囊条、下拉菜单 |
| **卡片圆角** | `rounded-2xl` (`16px`) | 右上工单面板卡片、底部通栏时间轴卡片、引导弹窗卡片 |
| **强调文字 / 主内容** | `#000000` (`text-black`) | 标题、选中的 Tab、时间码数字、输入框正文、活跃按钮文字、强提示 |
| **常规次级正文** | `#262626` (`text-[#262626]`) | Prompt 预览代码正文、较长辅助说明 |
| **非强调文字 / 标签** | `#8C8C8C` (`text-[#8C8C8C]`) | 区块小标题、帧号副标、未选中 Tab、图标默认态、刻度尺时间文字 |
| **极浅辅助文字 / 占位符** | `#B5B5B5` (`text-[#B5B5B5]`) | Input Placeholder、快捷键弱提示、禁用态、帧级细刻度数字 |
| **内部结构分割线 / 轨道上下描边** | `#E5E5E5` (`border-[#E5E5E5]`) | 时间轴刻度尺上下描边、只读视频轨上下描边、面板头部底线、按钮描边 |
| **轨道内极细辅助线** | `#F0F0F0` (`border-[#F0F0F0]`) | 批注轨行间横线、视频缩略图与波形分界线 |
| **主操作实心按钮** | `bg-black text-white hover:bg-[#1F1F1F] active:scale-[0.98]` | “保存截图并复制 Prompt”、播放按钮、选中的意图胶囊、激活的绘图工具 |
| **次级描边按钮** | `bg-white border border-[#E5E5E5] text-black hover:bg-[#F5F5F5] hover:border-[#D4D4D4]` | 切换目录、新建轮次、次级操作按钮 |

### 2.2 时间轴区间块与彩色垂直投影带调色板（严格取自 `彩色垂直投影带颜色.jpeg`）

严禁擅自替换为 Tailwind 默认色！必须在 `src/constants/palette.ts` 中精确固化以下 5 色，新创建的区间块按 `blue -> orange -> red -> mint -> purple` 顺序循环分配，并在右上编辑面板支持手动点击 5 色圆点切换：

| Key | 名称 | 原图精确 Hex | 选中态区间块填充 & 边框 & 文字 | 未选中态区间块填充 & 边框 & 文字 | 垂直投影带填充 (Overlay) | 垂直投影左右边界线 (`1.5px`) |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `blue` | 钴蓝 | `#4B75FF` | `bg-[#4B75FF] border-[#4B75FF] text-white` | `bg-[#4B75FF]/[0.12] border-[#4B75FF]/[0.45] text-black` | `rgba(75, 117, 255, 0.16)` | `#4B75FF` |
| `orange` | 琥珀橙 | `#FFA213` | `bg-[#FFA213] border-[#E68A00] text-black` | `bg-[#FFA213]/[0.16] border-[#FFA213]/[0.55] text-black` | `rgba(255, 162, 19, 0.18)` | `#E68A00` |
| `red` | 朱砂红 | `#B72818` | `bg-[#B72818] border-[#B72818] text-white` | `bg-[#B72818]/[0.11] border-[#B72818]/[0.45] text-black` | `rgba(183, 40, 24, 0.15)` | `#B72818` |
| `mint` | 薄荷绿 | `#ADEEC5` | `bg-[#ADEEC5] border-[#47B872] text-black` | `bg-[#ADEEC5]/[0.35] border-[#66CC8E] text-black` | `rgba(173, 238, 197, 0.34)` | `#47B872` |
| `purple` | 深梅紫 | `#480058` | `bg-[#480058] border-[#480058] text-white` | `bg-[#480058]/[0.10] border-[#480058]/[0.40] text-black` | `rgba(72, 0, 88, 0.14)` | `#480058` |

> **关键对比度规则**：`orange`（`#FFA213`）与 `mint`（`#ADEEC5`）明度较高，其选中态文字必须使用纯黑 `#000000`；`blue`、`red`、`purple` 选中态文字使用纯白 `#FFFFFF`。所有未选中态区块标题均使用纯黑 `#000000` 保证清晰可读。

### 2.3 视频画布内标注笔触色（仅用于视频叠加层与导出截图）
提供 3 个极简圆点画笔色供视频内标注切换（避免标注色融进视频画面）：
1. **高辨识朱红（默认）**：`#FF3B30`，附带 `1.5px` 白色外描边光晕（`rgba(255,255,255,0.9)`）
2. **纯白**：`#FFFFFF`，附带 `1.5px` 黑色外描边光晕（`rgba(0,0,0,0.75)`）
3. **警戒黄**：`#FFD60A`，附带 `1.5px` 黑色外描边光晕（`rgba(0,0,0,0.75)`）

### 2.4 字体与排版规范
- **无衬线正文字体**：`'Inter', -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif`
- **等宽数字字体（时间码 / 帧号 / 归一化坐标 / Prompt 预览）**：`'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`，必须加 `tabular-nums` 防止播放时数字横向抖动。
- **字号层级**：
  - 顶栏品牌 / 项目名：`text-[13px] font-semibold tracking-[-0.01em] text-black`
  - 面板主标题 / 按钮主文字：`text-[13px] font-medium`
  - 区块微标题（修改意图 / 修改说明 / 参考帧）：`text-[11px] font-medium tracking-[0.02em] text-[#8C8C8C]`
  - 时间码主读数：`font-mono text-[13px] font-semibold tabular-nums text-black`
  - 帧号与辅助统计：`font-mono text-[11px] font-normal tabular-nums text-[#8C8C8C]`
  - 刻度尺数字：`10px` JetBrains Mono，`#8C8C8C`（秒级主标签）与 `#B0B0B0`（帧级副标签）
- **自定义滚动条**：所有内部可滚动容器使用极细滚动条（宽 `5px`，滑块 `rgba(0,0,0,0.16)`，Hover `rgba(0,0,0,0.32)`，轨道透明，圆角 `9999px`）。

---

## 3. 三区工作台空间布局与组件规格

整体为单屏锁高工作台：`h-screen w-screen overflow-hidden bg-[#F5F5F5] p-4 flex flex-col gap-3.5 select-none`（窗口最小建议宽 `1024px`，小于 `1200px` 时右侧卡片自动收窄至 `340px`）。

### 3.1 上半区域容器
- `flex-1 min-h-0 flex gap-4`
- 左侧为无卡片视频视口（`flex-1 min-w-0 flex flex-col`），右侧为静态悬浮工单卡片（`w-[340px] lg:w-[380px] xl:w-[408px] shrink-0`）。

### 3.2 左上：无卡片视频预览与标注视口（严禁在外面套卡片）

1. **顶部无边框项目栏（`TopBar.tsx`，`h-9 shrink-0 flex items-center justify-between px-1 mb-1.5`）**
   - 直接浮于 `#F5F5F5` 画布顶部，无大背景卡片。
   - **左侧**：
     - 极简标识：`CUTREVIEW`（`text-[12px] font-bold tracking-[0.08em] text-black`）
     - 分隔斜杠：`/`（`text-[#CCCCCC] mx-1.5`）
     - 目录按钮：文件夹图标 + 目录名（演示模式显示 `演示项目`，Hover 背景 `hover:bg-black/[0.05]`，`rounded-lg px-2 py-1 text-[12px] font-medium text-black transition-colors`），点击重新选择本地项目目录。
     - 视频文件下拉选择器：展示当前视频相对路径（如 `v1.mp4`），点击弹出纯白圆角菜单（`bg-white rounded-xl border border-black/[0.08] shadow-lg py-1 min-w-[200px]`）列出扫描到的全部 `.mp4 / .mov / .webm` 文件。
   - **右侧（`flex items-center gap-2`）**：
     - **轮次选择器**：白色轻量药丸（`h-7 px-2.5 rounded-full bg-white border border-black/[0.08] text-[12px] font-medium text-black flex items-center gap-1.5 hover:border-black/25 transition-colors`），显示 `Round 1 ▾`，下拉支持切换历史轮次或点击 `+ 开启新一轮 (Round N+1)`。
     - **FPS 选择器**：白色轻量药丸（`h-7 px-2.5 rounded-full bg-white border border-black/[0.08] font-mono text-[11px] tabular-nums text-[#8C8C8C] hover:text-black transition-colors`），显示如 `30 fps`（自动解析成功时 hover 提示“从 MP4 文件头自动识别”），点击可手动覆盖为 `24 / 25 / 30 / 60 fps`。
     - **模板名徽章**：可点击内联编辑（默认 `lemo-opuscar`），`h-7 px-2.5 rounded-full bg-transparent hover:bg-black/[0.04] text-[11px] text-[#8C8C8C] hover:text-black transition-colors`，点击变为小型输入框回车确认并持久化。

2. **视频与标注画布舞台（`VideoViewport.tsx`，`flex-1 min-h-0 relative flex items-center justify-center px-2 py-1`）**
   - **严禁外层套卡片**，背景透明直接透出 `#F5F5F5`。
   - **精准画幅适配（完美兼容 `16:9` 横屏、`9:16` 竖屏、`1:1` 方形）**：
     - 使用 `ResizeObserver` 监听舞台可用宽高 `(stageW, stageH)`，按视频原始宽高比 `videoWidth / videoHeight` 精确计算视频容器的像素尺寸 `(fitW, fitH)`，保证始终完整居中且不溢出。
     - 视频贴合壳：`style={{ width: fitW, height: fitH }}`，样式 `relative overflow-hidden rounded-[6px] bg-black ring-1 ring-black/[0.12] shadow-[0_10px_30px_rgba(0,0,0,0.10)]`。
   - **快拖即时代理帧图层（非演示模式，位于 `<video>` 之上、`<AnnotationOverlay>` 之下）**：
     - 像素 100% 重合的 `<canvas aria-hidden="true" className="pointer-events-none absolute inset-0 block h-full w-full" />`；在快拖且主 `<video>` 尚在解码期间同步绘制最近 `ImageBitmap` 代理帧（无模糊滤镜、无渐隐重影、无文字浮标），一旦 `<video>` 落帧即刻隐去恢复原清画面。
   - **透明向量标注图层（`AnnotationOverlay.tsx`，`absolute inset-0`）**：
     - 与视频内容区 **100% 像素重合**，所有图形坐标均以归一化坐标 `[0, 1]` 存储（`x, y, w, h` 或 `x1, y1, x2, y2`）。
     - **矩形框（`box`）**：拖拽绘制，`strokeWidth={2.5}`，带反差外描边光晕；左上角渲染编号角标（`1`, `2`, `3`...，尺寸 `20px × 20px`，`rounded-[5px]`，实心画笔色 + 粗体反白/反黑数字）。
     - **方向箭头（`arrow`）**：拖拽从起点指向终点，绘制清晰箭杆 + 实心三角箭头头部（带反差光晕），起点旁渲染对应编号角标。
     - **选中与编辑**：切换到选择工具 (`V`) 或点击已有图形时可高亮选中并按 `Delete/Backspace` 删除单个图形（或点击图形旁迷你 `×` 按钮删除）。
     - **绘制实时坐标 HUD**：拖拽绘制时，在视频右下角（`bottom-3 right-3`）浮现半透明纯黑胶囊（`bg-black/80 text-white font-mono text-[11px] tabular-nums px-2.5 py-1 rounded-full backdrop-blur-sm`），实时显示归一化坐标（如 `x: 0.42~0.68, y: 0.30~0.48`）。
     - **展示同步规则**：当播放头停留在某张参考帧所在帧（允许 `±0.5` 帧误差）时，画板自动显示该参考帧上已绘制的全部图形；播放头移开或视频播放时隐藏静态标注（避免挡画面）。若当前选中区间的其他参考帧上有标注，在右侧缩略图点击即可精准跳回该帧并重新显示/编辑。

3. **视频下方悬浮播控与画笔胶囊条（`TransportPill.tsx`，`mt-2.5 shrink-0 flex justify-center`）**
   - 容器：`h-11 px-2.5 bg-white rounded-full border border-black/[0.08] shadow-[0_6px_20px_-2px_rgba(0,0,0,0.07),0_1px_3px_rgba(0,0,0,0.04)] flex items-center gap-1`
   - **组 1（播控）**：
     - 逐帧后退 `←`（`w-8 h-8 rounded-full flex items-center justify-center text-[#525252] hover:bg-[#F5F5F5] hover:text-black transition-colors`）
     - 播放/暂停 `Space`（`w-8 h-8 rounded-full bg-black text-white flex items-center justify-center hover:bg-[#262626] active:scale-95 transition-all`）
     - 逐帧前进 `→`（同后退样式）
     - 区间循环 `L`（未激活 `text-[#8C8C8C] hover:bg-[#F5F5F5] hover:text-black`；激活 `bg-black text-white`）
   - **分割线**：`w-px h-5 bg-[#EAEAEA] mx-1`
   - **组 2（双时间基准读数）**：
     - `px-2 flex items-baseline gap-1.5 font-mono tabular-nums`
     - 当前时间码：`00:14.50`（`text-[13px] font-semibold text-black`）
     - 精确帧号：`F 435`（`text-[11px] text-[#8C8C8C]`）
   - **分割线**：`w-px h-5 bg-[#EAEAEA] mx-1`
   - **组 3（标注工具）**：
     - 选择 `V`、矩形框 `R`、方向箭头 `A`、纯截图 `C`（四个 `w-8 h-8 rounded-full` 按钮；激活态为 `bg-black text-white`，未激活为 `text-[#525252] hover:bg-[#F5F5F5] hover:text-black`）
     - 画笔色 3 点切换组（`#FF3B30`、`#FFFFFF` 带灰环、`#FFD60A`，直径 `12px`，选中态加 `ring-2 ring-offset-1 ring-black`）
     - 当当前帧存在图形时，额外显示迷你撤销画笔/清空本帧图标按钮。
   - **分割线**：`w-px h-5 bg-[#EAEAEA] mx-1`
   - **组 4（倍速与静音）**：
     - 倍速按钮：`h-7 px-2 rounded-full font-mono text-[11px] font-medium text-[#525252] hover:bg-[#F5F5F5] hover:text-black`，点击循环或弹出选择 `0.5x / 1x / 1.5x / 2x`（非 `1x` 时文字变纯黑加粗）。
     - 静音/音量图标按钮（`w-8 h-8 rounded-full`）。

---

### 3.3 右上：修改工单编辑面板（静态悬浮圆角卡片 `WorkOrderPanel.tsx`）

- **卡片容器**：`bg-white rounded-2xl border border-black/[0.08] shadow-[0_12px_32px_-4px_rgba(0,0,0,0.06),0_2px_6px_-1px_rgba(0,0,0,0.04)] flex flex-col overflow-hidden`
- **顶栏（`px-4 py-3 border-b border-[#EFEFEF] flex items-center justify-between gap-2 shrink-0`）**：
  - 左侧分段切换器（`bg-[#F5F5F5] p-0.5 rounded-xl flex items-center gap-0.5`）：
    - `当前项` / `总览 (${items.length})`
    - 激活项：`bg-white text-black font-medium shadow-[0_1px_2px_rgba(0,0,0,0.08)] rounded-[10px] px-2.5 py-1 text-[12px]`
    - 未激活项：`text-[#8C8C8C] hover:text-black px-2.5 py-1 text-[12px] transition-colors`
  - 右侧常驻主操作按钮：
    - 文案：`保存并复制 Prompt`（含图标 `Copy` / 保存中 `Loader2` / 成功态 `Check` + `已落盘并复制` 保持 2 秒）
    - 样式：`h-8 px-3 rounded-xl bg-black text-white text-[12px] font-medium flex items-center gap-1.5 hover:bg-[#1F1F1F] active:scale-[0.98] disabled:opacity-35 disabled:pointer-events-none transition-all duration-150 shrink-0`
- **内容区（`flex-1 min-h-0 overflow-y-auto px-4 py-4`）**：
  - **视图 A：当前项编辑**
    - **未选中空态**：居中极简提示（`py-12 text-center`），浅灰图标 + 文案“在下方时间轴空白处拖动以创建修改区间”（`text-[12px] text-[#8C8C8C]`）+ 描边快捷按钮 `+ 在当前位置新建区间`（`mt-4 h-8 px-3.5 rounded-xl border border-[#E5E5E5] text-[12px] font-medium text-black hover:bg-[#F5F5F5]`）。
    - **已选中编辑表单（`space-y-4`）**：
      1. **头部标识行（`flex items-center justify-between`）**：
         - 左侧：带当前区间色块的编号徽章（如 `修改项 #1`，圆点颜色取该项 `palette` 主色）+ 5 个 `14px` 迷你色点切换器（Hover 微放大 `scale-110`，当前色加 `ring-2 ring-offset-1 ring-black`）。
         - 右侧：循环播放此段小图标按钮 + 删除此项图标按钮（`text-[#8C8C8C] hover:text-[#B72818] transition-colors`）。
      2. **区间时间信息条（`rounded-xl bg-[#FAFAFA] border border-[#EFEFEF] px-3.5 py-2.5 flex items-center justify-between`）**：
         - 左侧时间段：`00:10.00 — 00:22.00`（`font-mono text-[13px] font-semibold tabular-nums text-black`）
         - 右侧帧范围与时长：`F 300–660 · 12.0s`（`font-mono text-[11px] tabular-nums text-[#8C8C8C]`）
         - 点击起始时间可将播放头跳转到该区间起点。
      3. **意图快捷胶囊（多选）**：
         - 标题：`意图标签`（`text-[11px] font-medium text-[#8C8C8C] mb-2`）
         - 预设 5 枚：`花字/字幕`、`运镜/缩放`、`特效/转场`、`节奏/时长`、`音频/卡点`，支持 `flex flex-wrap gap-1.5`。
         - 未选：`h-7 px-2.5 rounded-full bg-white border border-[#E5E5E5] text-[12px] text-[#737373] hover:border-black/30 hover:text-black transition-all`
         - 已选：`h-7 px-2.5 rounded-full bg-black border border-black text-[12px] font-medium text-white transition-all`
      4. **修改要求输入框**：
         - 标题：`修改要求`（`text-[11px] font-medium text-[#8C8C8C] mb-1.5`）
         - `<textarea>`：必须绑定 `ref`，在时间轴松手新建区间块后自动 `focus()`。样式：`w-full min-h-[92px] rounded-xl bg-white border border-[#E5E5E5] focus:border-black focus:ring-1 focus:ring-black px-3 py-2.5 text-[13px] leading-[1.55] text-black placeholder:text-[#B5B5B5] resize-y outline-none transition-colors`。
      5. **参考帧与画面标注列表**：
         - 标题行：`参考帧 (${frames.length})`（`text-[11px] font-medium text-[#8C8C8C]`）+ 右侧快捷按钮 `+ 截取当前帧`（`text-[11px] font-medium text-black hover:underline`）。
         - 空态提示框：`rounded-xl border border-dashed border-[#E5E5E5] py-5 px-3 text-center text-[11px] text-[#8C8C8C]`（提示“在区间内任意帧画面上画框/箭头，或按 C 键截取参考帧”）。
         - 每张参考帧卡片（`rounded-xl border p-2.5 space-y-2 transition-colors`，默认 `border-[#EAEAEA] hover:border-black/25 bg-white`，当播放头正位于该帧时 `border-black ring-1 ring-black/10`）：
           - 顶行（`flex items-center gap-2.5`）：
             - 缩略图（`w-[72px] h-[42px] rounded-lg overflow-hidden bg-black shrink-0 relative cursor-pointer ring-1 ring-black/10`），实时渲染含标注图形的缩略图，点击跳回该帧。
             - 元信息（`flex-1 min-w-0`）：时间码 `00:14.50`（`font-mono text-[12px] font-semibold text-black`）+ 帧号 `F 435`（`font-mono text-[11px] text-[#8C8C8C] ml-1.5`）；次行显示图形汇总（如 `框 ×1 · 箭头 ×1` 或 `纯参考帧`，`text-[11px] text-[#8C8C8C]`）。
             - 删除按钮（`w-6 h-6 rounded-md text-[#B5B5B5] hover:text-[#B72818] hover:bg-[#B72818]/[0.08] flex items-center justify-center transition-colors`）。
           - 底行备注输入框：`w-full rounded-lg bg-[#FAFAFA] border border-[#EFEFEF] focus:bg-white focus:border-black px-2.5 py-1.5 text-[12px] text-black placeholder:text-[#B5B5B5] outline-none transition-colors`，placeholder：`补充该帧画面说明（如：框#1花字挡脸，按箭头#2上移）...`
  - **视图 B：全部总览 & Prompt 实时预览**
    - **上部（修改项清单）**：按开始时间升序排列所有修改项，每行 `rounded-xl border border-[#EAEAEA] hover:border-black/30 p-3 cursor-pointer transition-colors`，展示对应调色板左侧 `3px` 圆角竖条、编号 `#1`、时间段、意图胶囊摘要、需求首行文字、参考帧数量；点击立即选中该项、跳转播放头到起点并切回“当前项”。
    - **下部（实时 Prompt 预览）**：标题 `Prompt 实时预览`（`text-[11px] font-medium text-[#8C8C8C] mt-5 mb-2`）+ 可选中复制的预览框（`rounded-xl bg-[#FAFAFA] border border-[#EBEBEB] p-3 font-mono text-[11px] leading-[1.6] text-[#262626] whitespace-pre-wrap select-text break-words`），完整展示点击“保存并复制 Prompt”后将写入剪贴板的真实内容。

---

### 3.4 底部：通栏时间轴静态悬浮圆角卡片（`TimelineCard.tsx`）

> **核心视觉美学指令**：外层是纯白圆角悬浮卡片；内部的**刻度尺**与**原视频轨**同样保持**纯白底色 `#FFFFFF`**，通过**上下 `1px` 清晰浅灰描边 `#E5E5E5`** 界定轨道边界；刻度尺呈现**浅灰色、逐帧精细卡尺质感**，绝不用刺眼纯黑画刻度线；选中的彩色区间块向下投射来自 `彩色垂直投影带颜色.jpeg` 的半透明彩色投影带与清晰垂直对齐线，贯穿所有批注轨与底部视频/音频轨。

- **外层悬浮卡片**：`h-[260px] shrink-0 bg-white rounded-2xl border border-black/[0.08] shadow-[0_12px_32px_-4px_rgba(0,0,0,0.06),0_2px_6px_-1px_rgba(0,0,0,0.04)] flex flex-col overflow-hidden`
- **顶部工具条（`h-9 shrink-0 px-4 bg-white flex items-center justify-between`）**：
  - 左侧：标题 `时间轴`（`text-[12px] font-semibold text-black`）+ 总时长与缩放倍率读数（`00:14.50 / 00:45.00 · F 435 / 1350`，`font-mono text-[11px] tabular-nums text-[#8C8C8C] ml-3`）+ 操作微提示（`滚轮平移 · Shift+滚轮纵滚 · Alt+滚轮缩放`，`text-[11px] text-[#B5B5B5] ml-4 hidden xl:inline`）。
  - 右侧（`flex items-center gap-2`）：
    - 边缘磁吸开关：`h-6 px-2 rounded-md text-[11px] font-medium flex items-center gap-1 transition-colors`（开启态 `bg-black text-white`，关闭态 `bg-[#F5F5F5] text-[#8C8C8C]`）。
    - 缩放控制区：缩小图标 `-` + 极简滑块（宽度 `96px`，轨道 `h-1 bg-[#E5E5E5] rounded-full`，滑块圆点 `w-3 h-3 bg-black rounded-full`）+ 放大图标 `+` + `适应全片` 按钮（`h-6 px-2 rounded-md border border-[#E5E5E5] text-[11px] text-[#525252] hover:text-black hover:bg-[#F5F5F5]`）。

- **时间轴主视口容器（`flex-1 min-h-0 relative flex flex-col bg-white`）**：
  - 维护统一横向坐标状态：`pixelsPerSecond`（范围从 `fitPxPerSec` 到 `fps * 26`，即最大可放大到约 `26px/帧` 逐帧级精度！）与 `scrollLeftPx`。
  - **三层纯白轨道堆叠结构（共享同一横向时间坐标系）**：

  1. **第一层：浅灰逐帧精度刻度尺（`FrameRuler.tsx`，`h-9 shrink-0 bg-white border-t border-b border-[#E5E5E5] relative cursor-ew-resize`）**
     - 纯白背景 `#FFFFFF`，上下清晰 `1px solid #E5E5E5` 描边。
     - 使用高分屏适配（`devicePixelRatio`）`<canvas>` 绘制浅灰游标卡尺式逐帧刻度（全部从底边向上生长，营造精密仪器感）：
       - **逐帧刻度模式（当 `pxPerFrame >= 4` 时强制激活）**：
         - **每一帧（1 frame）**：高度 `5px`，线宽 `1px`，色值 **`#DEDEDE`**（浅灰，清晰但不刺眼）
         - **每 5 帧（5 frames）**：高度 `9px`，线宽 `1px`，色值 **`#C6C6C6`**
         - **每 10 / 15 帧**：高度 `12px`，线宽 `1px`，色值 **`#B0B0B0`**
         - **每整秒（Major）**：高度 `16px`，线宽 `1px`，色值 **`#969696`**，顶部标注等宽时间码（如 `00:12`，`10px JetBrains Mono`，色值 **`#8C8C8C`**）；当 `pxPerFrame >= 12` 时，在每 5 帧处额外标注极简浅灰帧号（如 `5f`, `10f`, `15f` 或绝对帧号 `365`，色值 **`#B0B0B0`**）。
       - **自适应缩放降档（当 `pxPerFrame < 4` 时）**：自动切换次刻度步长为 `5f / 10f / 0.5s / 1s / 2s / 5s`，始终保留三档浅灰刻度高度（`#DEDEDE` 微刻度、`#C6C6C6` 次刻度、`#969696` 主刻度）与 `#8C8C8C` 主标签，确保任何缩放下刻度都不糊成一团且保持浅灰精密卡尺美感。
     - 交互：鼠标按下或拖动刻度尺任意位置，平滑拖动播放头并实时 `seek` 视频。

  2. **第二层：纯白浮动批注轨区（`AnnotationLanes.tsx`，`flex-1 min-h-0 bg-white relative overflow-y-auto overflow-x-hidden`）**
     - 纯白背景 `#FFFFFF`。
     - **纵向分轨与行线**：通过 `laneLayout.ts` 贪心区间装箱算法自动将时间重叠的区间块分配到 `lane 0, 1, 2...`；每条轨高 `36px`，底部带 `1px solid #F2F2F2` 极细水平分割线；至少渲染 3 条轨道高度（不足时补空轨），多轨时支持纵向滚动。
     - 背景竖向微网格：与刻度尺主时间线对齐的 `1px` 极淡竖线（`rgba(0,0,0,0.03)`）。
     - **浮动彩色区间块（`h-[26px]` 居中置于 `36px` 轨内，`rounded-lg border transition-shadow`）**：
       - 使用该区间所属调色板的精确色值（选中态实心高对比 + `shadow-[0_2px_8px_rgba(0,0,0,0.12)]`；未选中态浅色半透明填充 + 彩色细边框 + 纯黑文字）。
       - 块内内容：`px-2 flex items-center gap-1.5 overflow-hidden h-full`：
         - 编号 `#1`（`font-mono text-[10px] font-bold shrink-0`）
         - 摘要文本（优先展示修改要求前文，空则展示已选意图标签，再空显示“未填写修改说明”，`text-[11px] font-medium truncate`）
         - 挂载帧数徽章（若 `frames.length > 0`，靠右显示小相机图标 + 数量，`text-[10px] font-mono opacity-80 shrink-0`）
         - 块底部内缘在每张挂载参考帧的精确时间位置渲染 `4px × 4px` 小圆点标记（Pin）。
       - **交互热区**：
         - 左边缘 `6px`、右边缘 `6px` 宽度为 `cursor-ew-resize` 调时长热区，Hover/选中时显示 `2px × 12px` 竖向抓手条。
         - 块中段为 `cursor-grab / active:cursor-grabbing` 整体平移热区；单击选中并触发垂直投影带高亮。
         - 空白处按住左键横向拖动，实时绘制半透明新建预览块，松手落盘成新区间并自动聚焦右侧“修改要求”输入框。

  3. **第三层：纯白带上下描边的只读原视频与音频波形轨（`MediaTrack.tsx`，`h-[76px] shrink-0 bg-white border-t border-b border-[#E5E5E5] mb-2 relative overflow-hidden`）**
     - 纯白背景 `#FFFFFF`，明确的顶部与底部 `1px solid #E5E5E5` 描边（底部与外层卡片边缘留 `8px` (`mb-2`) 呼吸白边，强化“纯白卡片内嵌纯白描边轨道”的精致结构感）。
     - **上层视频缩略图条（`h-[46px] bg-white relative overflow-hidden`）**：复用统一 `mediaProxy` 单后台解码器，按当前可视时间窗口平铺渲染缓存的视频关键帧缩略图（相邻缩略图间 `1px` 纯白微缝），解码未完成时优先以邻近缓存占位防闪烁、无缓存时展示极浅脉冲占位条（`bg-[#F5F5F5] animate-pulse`）；真实视频后台预热代理帧期间，在缩略图条内顶缘叠加不占布局高度的 `1.5px` 极细半透明黑进度线（`bg-black/25`），完成后平滑淡出隐形。
     - **下层音频波形条（`h-[28px] bg-white border-t border-[#F0F0F0] relative overflow-hidden`）**：高分屏 `<canvas>` 渲染居中对称的极简浅灰波形柱（柱宽 `1.5px`，间距 `1px`，色值 **`#C8C8C8`**），严格与时间轴缩放/平移同步；若视频无音轨或超过 `250MB` 解码阈值，渲染一条居中的 `#E5E5E5` 水平细线并左侧轻标 `无音轨` / `大文件已跳过波形解码`。

  4. **贯穿全三层的叠加层（`pointer-events-none absolute inset-0`）**
     - **彩色垂直投影带（选中态区间专属）**：
       - 当存在 `selectedItemId` 时，计算该区间的屏幕 `[leftPx, rightPx]`，从刻度尺底缘（或顶缘）直穿所有批注轨与底部视频缩略图/音频波形轨：
         - 中间区域填充该区间调色板的 `overlay` 半透明彩色带（`#4B75FF` / `#FFA213` / `#B72818` / `#ADEEC5` / `#480058` 精确透明层）。
         - 左右边界各绘制一条贯穿上下的 `1.5px` 实线垂直对齐线（取调色板 `lineColor`）。
     - **磁吸对齐提示线**：当拖动区间平移或调边缘触发吸附（距离播放头或其他区间边缘 `<= 8px`）时，在吸附位置绘制一条贯穿三层的 `1px` 纯黑虚线（`border-l border-dashed border-black/60`）。
     - **纯黑播放头（Playhead）**：
       - 位于最顶层（`z-30`），`1.5px` 宽纯黑 `#000000` 竖线贯穿刻度尺、批注轨与原视频轨；顶部（刻度尺顶缘）带一个 `11px × 10px` 纯黑 `#000000` 倒五边形针帽。

---

## 4. 完整交互行为与边界防呆规范

### 4.1 滚轮与缩放防浏览器冲突映射
在时间轴卡片区域内绑定原生 `wheel` 监听（`{ passive: false }`），并在全局 `window` 阻止浏览器误缩放：
- **直接滚动滚轮（无修饰键）**：时间轴**横向平移**（`deltaY > 0` 向后走，同时兼容触控板原生横向 `deltaX`），支持按住左键拉选区间时同步滚轮向后延伸！
- **`Shift + 滚轮`**：中间**浮动批注轨区竖直上下滚动**（解决多条批注轨堆叠时的浏览）。
- **`Alt + 滚轮`**：以**鼠标当前所指时间点为锚点**进行时间轴横向放大/缩小（`e.preventDefault()`，同时缩放滑块实时同步）。
- **全局禁用 `Ctrl/Cmd + 滚轮` 及 `Ctrl/Cmd + +/-/0` 页面缩放**：通过全局非被动 `wheel` 监听与键盘监听拦截 `preventDefault()`，防止用户在页面任意位置误触浏览器缩放。

### 4.2 双向边缘磁吸（速度感知）与边缘自动滚屏
- **双向磁吸**：
  - **标注区域 -> 吸附游标与其他区间**：拖动/拉伸区间块时，吸附目标包含当前播放头时间点 `currentTime` + 除当前块外所有其他区间块的 `startTime`/`endTime` + 视频起止点 `0`/`duration`（屏幕距离 `<= 8px` 吸附并展示纯黑虚线对齐线）。
  - **时间游标 -> 吸附标注区域（速度感知）**：在刻度尺或底部原视频轨拖动时间游标时，吸附目标包含所有区间块的 `startTime`/`endTime`、参考帧时间点及临时入点 `pendingIn`；仅当游标拖动平滑速度 `<= 280 px/s` 或单击定位时触发 `8px` 磁吸并展示虚线提示，**快速拖动（`> 280 px/s`）自动跳过磁吸**以保持丝滑预览。
- **边缘自动滚屏**：在时间轴内按住鼠标左键新建、平移或拉伸区间块时，若鼠标进入时间轴可视区左侧 `10%` 或右侧 `10%` 区域，通过 `requestAnimationFrame` 自动匀速横向滚动时间轴（速度随靠近边缘程度线性递增），并实时更新区间起止时间，实现单手跨屏框选。

### 4.3 区间与参考帧的防呆联动
1. **未选中区间 / 播放头超出当前区间直接画框或按 `C` 截图**：
   - 若当前没有选中任何区间，或当前播放头 `currentTime` 不在已选中区间的 `[startTime, endTime]` 内（容差 `0.05s`）：
   - 系统自动在当前播放头处**新建一个默认修改区间**（范围为 `[max(0, t - 0.5), min(duration, t + 1.5)]`，至少 `1s`），自动选中它并挂载该参考帧，同时弹出纯黑 Toast 提示：“已自动在当前位置创建区间 #N 并挂载参考帧”。
2. **同一帧多标注聚合**：
   - 若用户在当前选中的区间内、同一帧（`|frame.time - currentTime| < 0.5 / fps`）上连续画了矩形框和箭头，必须追加到**同一张 `ReferenceFrame` 的 `shapes` 数组中**，严禁重复创建多张同时间戳截图；图形 `index` 自动按 `1, 2, 3...` 递增。
3. **点击缩略图跳回二次编辑**：
   - 点击右侧任意参考帧缩略图时，暂停视频、精准 `seek` 至 `frame.time`，画面叠加层立即恢复显示该帧的向量图形，支持继续补充画框/箭头或删除单个图形。
4. **区间边界收缩保护**：
   - 若用户拖动区间的左右边缘导致已挂载的参考帧落到区间外，自动将该参考帧的时间钳位提示或在 UI 上标明微弱警示（不静默删除用户的标注心血）。

### 4.4 焦点隔离快捷键体系（`useKeyboardShortcuts.ts`）
当 `document.activeElement` 为 `INPUT`、`TEXTAREA`、`SELECT` 或 `isContentEditable` 时，除 `Escape`（失焦退出输入）外，**所有单键与删除快捷键必须完全屏蔽**！

| 快捷键 | 功能说明 |
| :--- | :--- |
| `Space` | 播放 / 暂停 |
| `←` / `→` | 逐帧后退 / 前进（步长 `1 / fps` 秒，同时暂停播放） |
| `I` | 设定入点：已选中区间时将区间 `startTime` 设为当前播放头（若晚于 `endTime` 则自动交换并保持最小步长）；未选中时记录临时入点标记并在刻度尺上显示微弱 `IN` 锚点 |
| `O` | 设定出点：已选中区间时将区间 `endTime` 设为当前播放头；未选中且已有临时入点时直接落成新区间并清空临时入点 |
| `L` | 开启 / 关闭当前选中区间的循环播放（开启后播放到达 `endTime` 时自动跳回 `startTime` 继续播放） |
| `C` | 截取当前帧作为纯参考帧挂载到当前区间（触发 4.3 自动建区兜底） |
| `V` / `R` / `A` | 快捷切换画板工具：选择 (`V`) / 矩形框 (`R`) / 方向箭头 (`A`) |
| `Backspace` / `Delete` | 若画板上有选中的单个图形，优先删除该图形；否则删除当前选中的批注区间块 |
| `Ctrl/Cmd + Z` | 撤销上一步操作（支持区间增删改、画板图形增删、参考帧增删、属性修改） |
| `Ctrl/Cmd + Shift + Z` / `Ctrl + Y` | 重做上一步操作 |

---

## 5. 核心数据模型、本地直写与 Prompt 编译器规范

### 5.1 TypeScript 核心数据结构（`src/types/review.ts`）
```ts
export type AccentColorKey = 'blue' | 'orange' | 'red' | 'mint' | 'purple';
export type BrushColorHex = '#FF3B30' | '#FFFFFF' | '#FFD60A';

export type CanvasShape =
  | {
      id: string;
      index: number; // 1-based badge number on frame
      type: 'box';
      color: BrushColorHex;
      // Normalized [0, 1] relative to actual video content rect
      x: number;
      y: number;
      w: number;
      h: number;
    }
  | {
      id: string;
      index: number;
      type: 'arrow';
      color: BrushColorHex;
      x1: number;
      y1: number;
      x2: number;
      y2: number;
    };

export interface ReferenceFrame {
  id: string;
  time: number;            // seconds
  frameIndex: number;      // Math.round(time * fps)
  note: string;            // optional per-frame annotation description
  shapes: CanvasShape[];
  exportedFileName?: string; // e.g., "01_00m14s50.png"
  thumbnailDataUrl?: string; // in-memory preview thumbnail (not required in review.json)
}

export interface ReviewItem {
  id: string;
  color: AccentColorKey;
  startTime: number;       // seconds
  endTime: number;         // seconds
  tags: string[];          // e.g., ["花字/字幕", "运镜/缩放"]
  requirement: string;
  frames: ReferenceFrame[];
  createdAt: number;
}

export interface ReviewRoundData {
  schemaVersion: 1;
  roundNumber: number;     // 1, 2, 3...
  videoFile: string;       // relative path from project root, e.g. "v1.mp4" or "out/v1.mp4"
  videoWidth: number;
  videoHeight: number;
  fps: number;
  fpsSource: 'parsed' | 'manual' | 'fallback';
  duration: number;
  templateName: string;    // default "lemo-opuscar"
  updatedAt: string;       // ISO 8601
  items: ReviewItem[];
}
```

### 5.2 本地工作区直写、持久化与恢复机制（`src/utils/fsWorkspace.ts`）
1. **授权与 IndexedDB 恢复**：
   - 使用 `window.showDirectoryPicker({ mode: 'readwrite' })` 授权项目根目录。
   - 将获取的 `FileSystemDirectoryHandle` 存入 IndexedDB（库名 `cutreview_db`，表名 `handles`，键 `lastWorkspace`）。
   - 页面刷新重新打开时，自动检测 IndexedDB 中是否存在上次句柄；若存在，在引导页置顶显示醒目的纯黑主按钮「一键恢复上次项目：`<目录名>`」（点击后调用 `handle.requestPermission({ mode: 'readwrite' })` 恢复读写权限，避免无用户手势触发安全异常）。
   - 若检测到当前浏览器不支持 `showDirectoryPicker`（如 Firefox/Safari），在引导页展示清晰的兼容提示（建议使用 Chrome / Edge 访问）并仍允许使用「体验演示模式」。
2. **目录视频扫描**：
   - 递归扫描项目根目录下的 `.mp4`、`.mov`、`.webm` 文件（扫描深度上限 3 层，自动忽略 `.review`、`.git`、`node_modules`、`dist`、`build`）。
   - 默认按文件修改时间倒序排列（最新导出的视频排第一，自动加载第一个）。
3. **`.review/round-N/` 落盘结构与覆写逻辑**：
   ```text
   项目根目录/
   ├── v1.mp4
   └── .review/
       └── round-1/
           ├── review.json
           └── frames/
               ├── 01_00m14s50.png
               └── 02_00m18s20.png
   ```
   - 打开项目目录时自动扫描 `.review/` 下已有 `round-*` 目录，默认加载编号最大的轮次并反序列化 `review.json` 恢复所有区间、备注与画板坐标（切换视频或点击「+ 新建轮次」时创建 `round-(max+1)`）。
   - 编辑过程中自动防抖（`800ms`）将 `review.json` 静默保存到当前 `round-N`（本地目录已授权时），防止误关网页丢失进度。
   - **点击「保存并复制 Prompt」时**：
     1. 按时间顺序为本轮所有有效参考帧重新生成有序文件名：`{两位全局序号}_{MM}m{SS}s{CS}.png`（例如 `01_00m14s50.png`，CS 为两位百分秒）。
     2. 离屏将视频 seek 到每张参考帧时间点，按原视频分辨率 `videoWidth × videoHeight` 绘制原帧 + 等比缩放线宽/箭头/编号徽章，导出 PNG Blob 写入 `./.review/round-N/frames/`。
     3. 清理 `frames/` 目录下不再被引用的过期旧 PNG 文件（保证同一轮反复保存时不残留垃圾图）。
     4. 更新写入 `./.review/round-N/review.json`。
     5. 调用 `navigator.clipboard.writeText(compiledPrompt)` 复制到剪贴板，弹出成功 Toast：“已保存 X 张原图至 ./.review/round-N/ 并复制 Prompt”。

### 5.3 MP4 精准帧率解析（`src/utils/mp4FpsParser.ts`）
- 在加载本地视频 `File` 时，读取 MP4 二进制 Box 结构：定位 `moov -> trak`（通过 `hdlr` box 判断 `handler_type === 'vide'` 锁定视频轨）-> 读取 `mdia -> mdhd`（获取 `timescale` 与 `duration`）和 `minf -> stbl -> stts`（统计总采样数 `sampleCount` 与总 `sampleDelta`），计算 `fps = Math.round((timescale * sampleCount / totalDelta) * 100) / 100`（常见标准帧率如 `23.976 / 24 / 25 / 29.97 / 30 / 60` 自动规整展示）。
- 若文件非标准 MP4 或解析失败，回退至 `30fps` 并标记 `fpsSource: 'fallback'`，用户随时可在顶栏 FPS 下拉手动校正。

### 5.4 原分辨率离屏截图合成规范（`src/utils/canvasExport.ts`）
- 离屏 Canvas 尺寸必须严格等于 `video.videoWidth × video.videoHeight`（演示模式为 `1280 × 720`）。
- 动态比例基准 `unit = Math.max(videoWidth, videoHeight) / 1000`：
  - 线条宽度：`Math.max(3, Math.round(unit * 3.2))`
  - 白色/黑色反差外光晕线宽：主线宽 `+ Math.max(2, Math.round(unit * 2.4))`
  - 箭头头部长度：`Math.max(16, Math.round(unit * 18))`
  - 编号角标尺寸：`Math.max(24, Math.round(unit * 26))`，圆角 `Math.round(unit * 6)`，字号 `Math.max(15, Math.round(unit * 16))` 粗体等宽数字。
- 确保无论是 `1920x1080` 横屏还是 `1080x1920` 竖屏，导出的原图红框、箭头和编号角标在 Codex 视觉识别中都清晰锐利。

### 5.5 Prompt 编译器输出规范（`src/utils/promptCompiler.ts`）
所有修改项按 `startTime` 升序编号（`#1`, `#2`, ...），严格输出以下 Markdown 纯文本格式：

```markdown
**【视频后期修改工单 - Round 1】**
* **目标视频**：`v1.mp4`（分辨率 `1920x1080`，帧率 `30fps`）
* **使用模板**：`lemo-opuscar`

**修改项 #1 [花字/字幕, 运镜/缩放]**
* **生效时间段**：`00:10.00 - 00:22.00`（`Frame 300 - 660`）
* **修改要求**：整段运镜推进速度放慢 30%，花字不要遮挡人物面部。
* **参考帧与画面标注**：
  * `00:14.50`（`Frame 435`）：请先查看本地截图 `./.review/round-1/frames/01_00m14s50.png`。标注坐标：框 #1（归一化坐标 `x: 0.42~0.68, y: 0.30~0.48`）；箭头 #2（起点 `x: 0.55, y: 0.39` -> 终点 `x: 0.55, y: 0.16`）。画面说明：花字挡脸，请按箭头方向上移至画面上方安全区。

**修改约束（请严格遵守）**：
1. 请先读取上述路径中的参考截图，结合时间段与归一化坐标定位对应代码。
2. 仅修改上述提及的时间段与对应元素，严禁改动未提及时间段的素材排列与全局风格参数。
3. 修改完成后，请列出改动的文件路径与具体参数变化。
```

细节规则：
- 若某修改项未选任何意图标签，标题省略方括号：`修改项 #1`。
- 若模板名为空，省略 `使用模板` 一行。
- 若某参考帧没有任何框或箭头（纯参考帧），省略“标注坐标：...”句段，仅输出路径与画面说明。
- 归一化坐标统一保留 **2 位小数**（如 `0.42`），矩形框保证 `xMin <= xMax, yMin <= yMax`。

---

## 6. 引导空态与零等待演示模式（`EmptyWorkspaceState.tsx` & `demoGenerator.ts`）

### 6.1 未绑定目录的极简引导页
- 背景仍为 `#F5F5F5`，中央放置一张静态悬浮纯白圆角卡片（`w-[460px] max-w-[92vw] bg-white rounded-2xl border border-black/[0.08] shadow-[0_16px_40px_-8px_rgba(0,0,0,0.08)] p-8 text-center`）。
- 顶部极简黑白图标 + 标题 `CUTREVIEW`（`text-[20px] font-bold tracking-[-0.02em] text-black`）+ 副标题“面向 Codex 视频剪辑工作流的本地轻量级审片台”（`text-[13px] text-[#8C8C8C] mt-1.5`）。
- 3 步极简工作流横排微指示（`1. 授权目录` → `2. 区间与画框标注` → `3. 落盘并复制 Prompt`，`text-[11px] text-[#8C8C8C]`）。
- 操作按钮区（`mt-7 space-y-2.5`）：
  - 若 IndexedDB 有历史目录句柄：首要按钮显示纯黑实心「恢复上次项目：`{dirName}`」，次按钮显示描边「选择其他项目目录」。
  - 若无历史句柄：首要按钮显示纯黑实心「授权本地项目目录」（`w-full h-11 rounded-xl bg-black text-white text-[13px] font-medium hover:bg-[#1F1F1F] transition-all`）。
  - 底部提供清晰的辅助入口按钮（`w-full h-10 rounded-xl bg-white border border-[#E5E5E5] text-[13px] font-medium text-black hover:bg-[#F5F5F5] transition-all`）：「进入演示模式（无需授权目录）」。

### 6.2 零等待演示模式（`demoGenerator.ts`）
- 点击「进入演示模式」后在 `< 50ms` 内直接进入完整三区工作台：
  - 内置一段 `18.00s`、`30fps`（`540 帧`）、`1280×720` 的高颜值**实时程序化合成演示视频画布**（模拟 `lemo-opuscar` 动态排版画面：随播放时间变化的网格背景、移动的人物安全区框、动态标题花字与章节卡，支持播放/暂停、逐帧步进、倍速、拖动 seek、离屏截图导出全部完整可用）。
  - 同步生成对应的**演示缩略图条**与**富有节奏感的模拟音频波形数组**。
  - 预置 **3 条典型修改区间（其中 2 条时间重叠，自动展示双轨堆叠效果！）**，分别使用调色板 `blue (#4B75FF)`、`orange (#FFA213)`、`red (#B72818)`，并默认选中第 1 条（含 1 张带红框 `#1` + 箭头 `#2` 的参考帧），让用户一进入就能直观体验彩色垂直投影带、逐帧浅灰刻度尺、双轨堆叠与实时 Prompt 编译。
  - 演示模式下点击「保存并复制 Prompt」时：仍完整执行 Prompt 复制到剪贴板，并在 Toast 提示“Prompt 已复制（演示模式未绑定目录，点击左上角绑定本地目录即可自动落盘截图）”。

---

## 7. 验收自检清单（Codex 交付前必查）
1. **视觉纯度**：底层画布 `#F5F5F5`，右上工单面板与底部时间轴为 `#FFFFFF` 圆角 `rounded-2xl` 静态悬浮卡片，左上视频预览区**绝无外层卡片包裹**。
2. **时间轴工艺**：顶部刻度尺与底部只读视频/音频轨均为纯白 `#FFFFFF` 底色 + 上下 `1px solid #E5E5E5` 描边；缩放至帧级时清晰呈现浅灰一帧一帧微刻度；选中区间块时彩色垂直投影带与 `1.5px` 垂直对齐线贯穿下方所有轨道，颜色严格符合 `彩色垂直投影带颜色.jpeg` 5 色值。
3. **交互无误触与实时响应**：直接滚轮横向平移、Shift+滚轮纵滚批注轨、Alt+滚轮以鼠标为中心缩放、全局禁用 Ctrl/Cmd+滚轮及 Ctrl/Cmd+`+`/`-`/`0` 页面缩放；快拖游标时在主 `<video>` 尚在解码期间通过像素对齐 `ImageBitmap` 代理画布实现 60fps 跟手刷新，松手或停顿 `90ms` 后立即切回原清 `<video>` 无闪回、无滞留，且支持双向速度感知磁吸；在右侧输入框打字时 `Space`/`Backspace`/`I`/`O`/`L`/`C` 全部焦点隔离不误触发。
4. **核心闭环**：画框/箭头归一化坐标精准、支持单帧多标注与编号角标、原分辨率导出清晰、Prompt 输出符合双时间基准与路径规范、`npx tsc --noEmit` 与 `npm run build` 零报错。
