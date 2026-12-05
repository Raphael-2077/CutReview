# SPEC.md — AI 视频审片与提示词生成工作台（MVP 完整架构与像素级 UI/UX 执行规范）

> 本文档为 Codex 代码执行端的唯一最高规范。严格按本文档的目录结构、数据模型、技术实现方案、色值、间距、圆角、阴影、字体层级与交互细节实现，严禁擅自更改配色、删减功能或简化交互。
> **禁止修改**根目录的 `AGENTS.md`、`SPEC.md`、`初版设计文档.md`、`彩色垂直投影带颜色.jpeg` 及 `.agent/` 目录。

---

## 0. 【当前最高优先级】Round 3 迭代工单：时间轴上边缘上下拖拽缩放与视频视口联动放大（Resizable Timeline Split）

> **背景与目标**：Round 2 已完成统一后台解码与快拖即时代理帧覆盖（基线提交 `de5faec`）。当前底部时间轴卡片写死 `h-[260px]`，用户在 1080p（含 125%–150% DPI 缩放）笔记本或审阅 9:16 竖屏/高信息密度画面时，无法放大左上角视频预览区域看清细节，也无法在多轨批注堆叠时拉高时间轴一次查看更多轨道。
> 本轮在**时间轴卡片上边缘**增加丝滑、零视觉噪音的**上下拖拽调高分割热区**：
> - **向下拖动**：时间轴卡片平滑缩小（最低可收折至 `82px` 极简刻度尺模式，按“批注轨收至 1 轨 -> 原视频/波形轨平滑隐藏 -> 收折至纯刻度尺”三段无跳变渐进压缩），上半区域同步扩大，**左上无卡片视频视口（含 `<video>`、代理画布、演示画布与归一化向量标注层）及右上工单面板实时 60fps 联动放大**。
> - **向上拖动**：时间轴卡片平滑增高（露出更多堆叠批注轨），上半区域同步收缩并受安全最小高度保护，绝不压塌预览与播控条。
> - **快捷重置/切换与记忆**：双击分割热区在默认高度（`260px`）与极简模式（`82px`）间一键切换；拖拽调节后的高度自动持久化至 `localStorage`，切换视频、切换轮次或刷新页面不丢失。
>
> **范围与红线**：
> - 仅修改本工单涉及的业务源码（新增 `src/hooks/useTimelineResize.ts`，更新 `src/App.tsx`、`src/components/timeline/TimelineCard.tsx`、`src/components/timeline/AnnotationLanes.tsx`、`src/components/timeline/MediaTrack.tsx`）；**严禁修改** `vite.config.ts`、`AGENTS.md`、`SPEC.md`、`初版设计文档.md`、`彩色垂直投影带颜色.jpeg` 及 `.agent/` 目录。
> - 保持默认高度 `260px` 下的全部三区静态悬浮卡片布局、间距（上下间距仍为精确 `14px`）、色彩体系、快拖代理帧、滚轮缩放、快捷键与导出能力 **100% 像素一致且无回归**。
> - 完成后运行 `npx tsc --noEmit` 与 `npm run build` 验证零报错，**严禁执行任何 git 提交命令**，保留工作区增量变更待架构师验收。

### 任务 #1：新建时间轴竖向缩放控制 Hook（`src/hooks/useTimelineResize.ts`）

集中管理时间轴高度状态、窗口尺寸动态钳位、指针拖拽手势、双击切换、键盘微调与 `localStorage` 持久化，确保切换视频/轮次时 `TimelineCard` 重挂载不会丢失用户已调好的高度。

- **核心参数常量（在文件顶部集中导出声明，便于微调）**：
  - `TIMELINE_DEFAULT_HEIGHT = 260`：默认高度（与当前基线 `h-[260px]` 像素一致）。
  - `TIMELINE_MIN_HEIGHT = 82`：极简刻度尺最小高度（`2px` 卡片上下描边 + `36px` 顶部工具条 + `36px` 刻度尺 + `8px` 底部留白）。
  - `MIN_UPPER_HEIGHT = 260`：上半区安全最小高度（保障 `TopBar` `42px` + `TransportPill` `54px` + 视频舞台至少 `164px` 完整可见、右工单面板不压塌）。
  - `MAX_TIMELINE_RATIO = 0.62`：高分辨率大屏下的时间轴最大占比上限（不超过 `<main>` 内容高度的 `62%`）。
  - `SPLITTER_HEIGHT = 14`：上下区之间的分割槽位高度（精确替代原 `<main>` 上的 `gap-3.5`，不增加一像素额外间隙）。
  - `STORAGE_KEY = 'cutreview.timelineHeight'`：`localStorage` 持久化键名。
  - `KEYBOARD_STEP = 24`、`KEYBOARD_LARGE_STEP = 64`：键盘上下键普通步长与 `Shift` 大步长。

- **动态高度边界与窗口缩放兼容**：
  - 接收 `containerRef: RefObject<HTMLElement>`（指向 `<main>`）与 `disabled: boolean`（传入 `busy`）。
  - 通过 `ResizeObserver` 监听 `<main>` 内容区高度 `innerHeight = Math.max(0, el.clientHeight - parseFloat(paddingTop) - parseFloat(paddingBottom))`（首帧未测量前使用 `Math.max(400, window.innerHeight - 32)` 兜底）。
  - 动态计算上限：
    ```ts
    const maxHeight = Math.max(
      TIMELINE_MIN_HEIGHT,
      Math.min(innerHeight - SPLITTER_HEIGHT - MIN_UPPER_HEIGHT, Math.round(innerHeight * MAX_TIMELINE_RATIO))
    )
    ```
  - **分离用户偏好高度 `preferredHeight` 与实际生效高度 `height`**：
    - `preferredHeight` 仅在初始化读取 `localStorage`、用户拖拽、双击切换或键盘微调时更新；读取时校验 `Number.isFinite(v) && v >= TIMELINE_MIN_HEIGHT`，无效或异常时安全回退 `TIMELINE_DEFAULT_HEIGHT`（所有 `localStorage` 读写均用 `try/catch` 兜底）。
    - `height = Math.max(TIMELINE_MIN_HEIGHT, Math.min(maxHeight, preferredHeight))`：当浏览器窗口临时变矮时自动压缩保护上半区，窗口恢复后无损还原用户偏好高度。

- **指针拖拽与零死区跟手（Pointer Capture）**：
  - `onPointerDown`：仅响应主按键（`event.button === 0 && event.isPrimary && !disabled`）；调用 `event.preventDefault()`（防止文字选中且不抢占焦点，避免松手后按 `Space` 无法播放视频），主动失焦当前输入框（`if (document.activeElement instanceof HTMLElement) document.activeElement.blur()`），执行 `event.currentTarget.setPointerCapture(event.pointerId)`。
  - 拖拽起点以当前生效高度 `startHeight = height` 为基准（即使此前因窗口缩小被钳位，起拖也 **1:1 零死区跟手**），记录 `startY = event.clientY`、`moved = false`，置 `resizing = true`。
  - `onPointerMove`：计算 `deltaY = event.clientY - startY`；向下拖动 `deltaY > 0` 使时间轴变小（上半区与预览视频变大），向上拖动 `deltaY < 0` 使时间轴变大：`nextHeight = clamp(Math.round(startHeight - deltaY), TIMELINE_MIN_HEIGHT, maxHeight)`；当 `Math.abs(deltaY) >= 1` 置 `moved = true` 并实时更新高度。
  - `onPointerUp` / `onPointerCancel` / `onLostPointerCapture`（以及 `disabled` 变为 `true` 时）：结束拖拽状态，安全释放指针捕获；仅当 `moved` 为 `true` 时将最终高度写入 `localStorage`（绝不在 `pointermove` 逐帧高频写磁盘）。
  - **拖拽期全局光标锁定**：当 `resizing === true` 时通过 `useEffect` 暂存并设置 `document.documentElement.style.cursor = 'row-resize'`，卸载或结束拖拽时精确还原原值，防止快速拖动划过 `<video>` 或 `<canvas>` 时光标闪烁。

- **双击一键切换 & 键盘无障碍**：
  - `onDoubleClick`：
    - 若当前 `Math.abs(height - TIMELINE_DEFAULT_HEIGHT) > 4`：重置为 `clamp(TIMELINE_DEFAULT_HEIGHT, TIMELINE_MIN_HEIGHT, maxHeight)`（恢复默认 `260px`）并持久化。
    - 若当前已处于默认高度（`<= 4px` 差值）：一键切换为 `TIMELINE_MIN_HEIGHT`（`82px` 极简刻度尺模式，瞬间最大化预览视频）并持久化。
  - `onKeyDown`（仅在键盘 Tab 聚焦分割线时生效）：
    - `ArrowUp`：增高 `Shift ? KEYBOARD_LARGE_STEP : KEYBOARD_STEP`
    - `ArrowDown`：降低 `Shift ? KEYBOARD_LARGE_STEP : KEYBOARD_STEP`
    - `Home`：恢复默认 `TIMELINE_DEFAULT_HEIGHT`
    - `End`：收折至 `TIMELINE_MIN_HEIGHT`
    - `Enter`：执行与双击相同的默认/极简切换
    - 所有上述按键必须调用 `event.preventDefault()` 与 `event.stopPropagation()`；**禁止拦截 `Space` 键**，保证空格键在任何非输入框场景始终控制播放/暂停。

### 任务 #2：工作台主布局接入时间轴上边缘拖拽分割条（`src/App.tsx`）

- 将 `Workbench` 中 `<main>` 的 `gap-3.5` 移除（改由 `h-3.5` 分割条占位，保持默认态上下间距精确 `14px` 不变），使用共享 `mainRef` 同时管理 `node.inert = busy`（经 `useEffect` 同步）与 `useTimelineResize(mainRef, busy)`。
- 在上半区 `<div className="flex min-h-0 flex-1 gap-4">` 与 `<TimelineCard height={timelineHeight} ... />` 之间渲染上边缘拖拽分割条（像素级视觉规范，严格遵循纯黑/纯白极简体系）：
  - **外层占位槽位**：`relative z-20 h-3.5 shrink-0`（精确 `14px` 高度，与 `#F5F5F5` 底层画布融为一体，处于 `TopBar` `z-40`/`z-50` 菜单与 `ToastContainer` `z-[100]` 下方，且覆盖在时间轴卡片顶部描边之上）。
  - **跨边缘扩大隐形命中热区（`role="separator"`）**：
    - 定位与尺寸：`group absolute inset-x-0 -bottom-[4px] top-[2px] flex cursor-row-resize touch-none items-center justify-center focus-visible:outline-none`
    - 几何说明：总命中高度 `16px`，上缘距 `TransportPill` / `WorkOrderPanel` 留 `2px` 防误触，下缘向下延伸 `4px` 覆盖时间轴卡片最顶缘的空白留白区（header 按钮位于卡片内 `y: 6px..30px`，完全无冲突），无论鼠标停在卡片上边缘线上还是卡片上方间隙内，均立刻出现 `row-resize` 上下双向箭头光标！
    - 无障碍属性：`role="separator"`、`aria-orientation="horizontal"`、`aria-label="调节时间轴高度"`、`aria-valuemin={minHeight}`、`aria-valuemax={maxHeight}`、`aria-valuenow={Math.round(timelineHeight)}`、`tabIndex={0}`、`title="上下拖动调节时间轴高度 · 双击切换极简/默认"`。
  - **极简微交互视觉指示器（视觉中心严格对齐 `h-3.5` `14px` 槽位正中线 `y = 7px`）**：
    1. **全宽微对齐参考线**：`pointer-events-none absolute inset-x-4 top-[5px] h-px transition-opacity duration-150`
       - 默认隐藏：`opacity-0 bg-black/[0.12]`
       - 悬停态：`group-hover:opacity-100`
       - 拖拽中（`resizing === true`）：`opacity-100 bg-black/25`
       - 键盘聚焦态：`group-focus-visible:opacity-100 bg-black/20`
       - 注意 `inset-x-4`（左右各缩进 `16px`），与时间轴卡片 `rounded-2xl`（`16px` 圆角）直边起点精确齐平，绝不探出圆角外！
    2. **居中胶囊抓手条**：`pointer-events-none relative -translate-y-[3px] h-[3px] rounded-full transition-all duration-150`
       - 默认静息态：`w-10 bg-black/[0.14]`（`40px × 3px`，在 `#F5F5F5` 上克制可见、不抢 `TransportPill` 主视觉；上下各距 `5.5px` 居中对齐槽位）
       - 悬停态：`group-hover:w-14 group-hover:bg-black/45`（展开至 `56px` 并加深）
       - 拖拽中（`resizing === true`）：`w-16 bg-black`（展开至 `64px` 纯黑实心）
       - 键盘聚焦态：`group-focus-visible:w-16 group-focus-visible:bg-black group-focus-visible:ring-2 group-focus-visible:ring-black/25 group-focus-visible:ring-offset-2`
- **禁止**在拖拽过程中给 `<TimelineCard>` 或上半区容器加 `transition-[height]`（必须 0 延迟 1:1 跟手，避免橡皮筋滞后感）。

### 任务 #3：时间轴卡片动态高度与三段无跳变渐进压缩（`TimelineCard.tsx`、`AnnotationLanes.tsx`、`MediaTrack.tsx`）

使时间轴卡片在 `82px`（极简刻度尺）至 `maxHeight`（多轨展开）任意高度下均保持 **1px 描边洁净、零双线、零残缺滚动条、零音频重解码、垂直投影带与播放头 100% 对齐**：

- **外层与主视口调整（`src/components/timeline/TimelineCard.tsx`）**：
  - `TimelineCard` 接收 `height: number` prop 并传给内部 `Timeline`（`height` 变化**不得**触发内部 `Timeline` 重挂载）。
  - `<section ref={cardRef}>` 将固定 `h-[260px]` 替换为内联 `style={{ height }}`，其余类名（`flex shrink-0 flex-col overflow-hidden rounded-2xl border border-black/[0.08] bg-white shadow-[0_12px_32px_-4px_rgba(0,0,0,0.06),0_2px_6px_-1px_rgba(0,0,0,0.04)]`）保持完全不变。
  - 将底部 `8px` 呼吸留白从 `MediaTrack` 的 `mb-2` 上移至 `viewportRef` 的 `pb-2`（`className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-white pb-2"`），确保贯穿全轨道的 3 层叠加物（彩色垂直投影带、磁吸虚线、纯黑播放头，`absolute bottom-2 top-0`）在任何压缩状态下底端都精确落于当前最底部轨道的描边线上。
  - **三段渐进压缩精确公式**（常量：`TIMELINE_MIN_HEIGHT = 82`、`MIN_ONE_LANE_HEIGHT = 118`、`MEDIA_TRACK_FULL_HEIGHT = 76`）：
    ```ts
    const rawMediaHeight = Math.max(0, Math.min(MEDIA_TRACK_FULL_HEIGHT, height - MIN_ONE_LANE_HEIGHT))
    const mediaTrackHeight = rawMediaHeight >= 2 ? rawMediaHeight : 0
    const lanesHeight = Math.max(0, height - TIMELINE_MIN_HEIGHT - mediaTrackHeight)
    const lanesCollapsed = lanesHeight === 0
    const lanesScrollable = lanesHeight >= 36
    const showLanesBottomBorder = mediaTrackHeight === 0 && !lanesCollapsed
    ```
    行为验证：
    1. **`height >= 194px`（含默认 `260px` 与向上拉高）**：`MediaTrack` 保持满高 `76px`（缩略图 `46px` + 波形 `28px` + 上下描边 `2px`），`AnnotationLanes` 占据剩余全部高度（`>= 36px`，至少 1 完整轨，拉高时一次露出多轨）。
    2. **`120px <= height < 194px`（向下继续压缩原视频轨）**：`AnnotationLanes` 稳定维持 `36px`（1 完整轨，**绝不反向跳大**），`MediaTrack` 外容器高度从 `76px` 平滑收至 `2px`（先后顺滑藏起底部波形与缩略图，内部画布尺寸不变，零重复重绘）。
    3. **`82px <= height < 120px`（收折至 1 轨 -> 极简刻度尺模式）**：`MediaTrack` 高度归 `0` 隐去（保持挂载不断开波形缓存）；`height > 82` 时 `AnnotationLanes` 底部自动补 `border-b border-[#E5E5E5]`，维持底部清晰 `1px` 界线；`height === 82` 时仅呈现顶部工具条（`36px`）+ 逐帧刻度尺（`36px`，自带上下 `#E5E5E5` 描边）+ 底部 `8px` 呼吸白边，完整保留游标快拖、缩放与彩色投影标尺，将最大画面空间让给上方预览视频！

- **批注轨紧缩保护（`src/components/timeline/AnnotationLanes.tsx`）**：
  - 新增可选 Props：`collapsed?: boolean`、`scrollable?: boolean`、`bottomBorder?: boolean`（默认 `collapsed = false, scrollable = true, bottomBorder = false`）。
  - 根容器类名按状态控制：
    - `scrollable && !collapsed` 使用 `overflow-y-auto`，否则使用 `overflow-y-hidden`（防止 `< 36px` 过渡高度及 `0px` 收折态在 Windows 下出现挤压残缺滚动条）。
    - `collapsed` 为 `true` 时附加 `pointer-events-none` 与 `aria-hidden="true"`，并通过 `useEffect` 设置 `scrollRef.current.inert = collapsed`（阻止键盘 Tab 落入不可见区间按钮）。
    - `bottomBorder` 为 `true` 时附加 `border-b border-[#E5E5E5]`。

- **原视频与波形轨保活收折（`src/components/timeline/MediaTrack.tsx`）**：
  - 新增可选 Prop：`height?: number`（默认 `76`）。
  - **严禁在 `height === 0` 时卸载 `MediaTrack`**，确保已解码音频波形 `sound` 与演示缓存完全保活，重新向上拉回时瞬间显示、绝不重新解码音频。
  - 移除根 `<div>` 上的 `mb-2`（已由 `TimelineCard` `viewportRef` 的 `pb-2` 接管），改为内联 `style={{ height }}`：
    - `height > 0`：`className="relative shrink-0 touch-none cursor-ew-resize overflow-hidden border-y border-[#E5E5E5] bg-white"`
    - `height === 0`：`className="pointer-events-none relative shrink-0 overflow-hidden border-0 bg-white"`，`aria-hidden="true"`
  - 内部 `h-[46px]` 缩略图条与 `Waveform` 保持固有高度不变（依托外层 `overflow-hidden` 平滑裁切，拖拽时不触发波形 Canvas 重绘与缩略图档位重算）。
  - 当 `height === 0`（`collapsed = height === 0`）时，非演示模式向 `mediaProxy?.setVisibleFilmstripTimes([], 0)` 释放缩略图队列优先级，演示模式跳过不可见缩略图分批绘制；重新展开（`height > 0`）后 `useEffect` 自动恢复请求并即刻命中已有缓存。

> **交付自检**：
> 1. 核验鼠标移至时间轴卡片上边缘（及上方间隙）自动变为上下拖动光标 `row-resize`，悬停时居中抓手条（`w-10 -> w-14`）与参考线平滑显色；向下拖动时间轴平滑缩小至最低 `82px`，左上预览视频与画面向量标注（框/箭头/编号徽章）实时等比放大；向上拖动时间轴平滑增高露出更多批注轨，上半区始终受 `MIN_UPPER_HEIGHT` 保护不被压塌。
> 2. 核验 `260px`（默认）、`194px`、`166px`、`118px`、`100px`、`82px`（极简模式）与 `400px` 各高度下无双层描边、无残缺滚动条、垂直彩色投影带与纯黑播放头精确止于最底轨道下沿；从 `82px` 拉回 `260px` 后音频波形与缩略图瞬间恢复不重解码。
> 3. 核验双击分割热区在默认（`260px`）与极简（`82px`）间一键切换；松手后按 `Space` 仍正常播放/暂停视频；刷新页面、切换视频或切换 Round 后自定义时间轴高度保持记忆；缩小/恢复浏览器窗口高度时平滑自适应无溢出。
> 4. 运行 `npx tsc --noEmit` 与 `npm run build` 验证零报错，**不要执行任何 git 提交命令**，保留工作区增量改动供首席架构师验收。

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
│   ├── useKeyboardShortcuts.ts # 焦点隔离全局快捷键监听
│   └── useTimelineResize.ts    # 时间轴上边缘竖向拖拽调高、动态窗口钳位、双击切换与持久化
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

整体为单屏锁高工作台：`h-screen w-screen overflow-hidden bg-[#F5F5F5] p-4 flex flex-col select-none`（窗口最小建议宽 `1024px`，小于 `1200px` 时右侧卡片自动收窄至 `340px`）。上半区域与底部时间轴之间由精确 `14px` 高（`h-3.5 shrink-0`）的竖向拖拽分割条隔开，向下拖动可缩小时间轴并实时放大上半区与左上视频预览视口，向上拖动可展开更多批注轨。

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

- **外层悬浮卡片**：默认 `260px` 高，通过内联 `style={{ height }}` 由上边缘拖拽分割条实时驱动（范围 `82px` 至动态上限 `min(innerHeight - 14 - 260, round(innerHeight * 0.62))`），类名 `shrink-0 bg-white rounded-2xl border border-black/[0.08] shadow-[0_12px_32px_-4px_rgba(0,0,0,0.06),0_2px_6px_-1px_rgba(0,0,0,0.04)] flex flex-col overflow-hidden`。
- **上边缘竖向拖拽分割条（位于上半区与时间轴卡片之间）**：占位 `relative z-20 h-3.5 shrink-0`（精确 `14px` 间隙），内含跨边缘 `16px` 隐形命中热区（`top-[2px] -bottom-[4px] cursor-row-resize touch-none`），静息居中显示 `w-10 h-[3px] rounded-full bg-black/[0.14]` 极简抓手条，悬停展开为 `w-14 bg-black/45` 并浮现 `inset-x-4 h-px bg-black/[0.12]` 参考线，拖拽时呈 `w-16 bg-black` + `bg-black/25` 参考线；支持双击在 `260px` 默认态与 `82px` 极简刻度尺态间一键切换，高度记忆于 `localStorage`。
- **顶部工具条（`h-9 shrink-0 px-4 bg-white flex items-center justify-between`）**：
  - 左侧：标题 `时间轴`（`text-[12px] font-semibold text-black`）+ 总时长与缩放倍率读数（`00:14.50 / 00:45.00 · F 435 / 1350`，`font-mono text-[11px] tabular-nums text-[#8C8C8C] ml-3`）+ 操作微提示（`滚轮平移 · Shift+滚轮纵滚 · Alt+滚轮缩放`，`text-[11px] text-[#B5B5B5] ml-4 hidden xl:inline`）。
  - 右侧（`flex items-center gap-2`）：
    - 边缘磁吸开关：`h-6 px-2 rounded-md text-[11px] font-medium flex items-center gap-1 transition-colors`（开启态 `bg-black text-white`，关闭态 `bg-[#F5F5F5] text-[#8C8C8C]`）。
    - 缩放控制区：缩小图标 `-` + 极简滑块（宽度 `96px`，轨道 `h-1 bg-[#E5E5E5] rounded-full`，滑块圆点 `w-3 h-3 bg-black rounded-full`）+ 放大图标 `+` + `适应全片` 按钮（`h-6 px-2 rounded-md border border-[#E5E5E5] text-[11px] text-[#525252] hover:text-black hover:bg-[#F5F5F5]`）。

- **时间轴主视口容器（`flex-1 min-h-0 relative flex flex-col overflow-hidden bg-white pb-2`）**：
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

  3. **第三层：纯白带上下描边的只读原视频与音频波形轨（`MediaTrack.tsx`，默认 `height: 76px`，`shrink-0 bg-white border-y border-[#E5E5E5] relative overflow-hidden`）**
     - 纯白背景 `#FFFFFF`，明确的顶部与底部 `1px solid #E5E5E5` 描边（底部 `8px` 呼吸白边由主视口容器 `pb-2` 统一提供，确保压缩收折至任意高度时叠加层底缘与最底轨道描边 1px 严密对齐；向下拖小卡片至 `< 194px` 时平滑压缩并保活挂载，收折至 `0px` 时去描边并暂停缩略图排程，重新拉大时零重载瞬时恢复）。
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
3. **交互无误触与实时响应**：时间轴上边缘支持上下平滑拖拽调高（向下缩小时左上视频视口与标注层实时等比放大，最低可收折至 `82px` 极简刻度尺模式，支持双击一键切换与本地记忆）；直接滚轮横向平移、Shift+滚轮纵滚批注轨、Alt+滚轮以鼠标为中心缩放、全局禁用 Ctrl/Cmd+滚轮及 Ctrl/Cmd+`+`/`-`/`0` 页面缩放；快拖游标时在主 `<video>` 尚在解码期间通过像素对齐 `ImageBitmap` 代理画布实现 60fps 跟手刷新，松手或停顿 `90ms` 后立即切回原清 `<video>` 无闪回、无滞留，且支持双向速度感知磁吸；在右侧输入框打字时 `Space`/`Backspace`/`I`/`O`/`L`/`C` 全部焦点隔离不误触发。
4. **核心闭环**：画框/箭头归一化坐标精准、支持单帧多标注与编号角标、原分辨率导出清晰、Prompt 输出符合双时间基准与路径规范、`npx tsc --noEmit` 与 `npm run build` 零报错。
