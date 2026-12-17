// 工作台的操作入口，管理播放、拖动游标、后台取图和工单编辑。下面可调整后台恢复等待时间和可撤销步数。
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { COLOR_KEYS } from '../constants/palette'
import { getPreferredTemplate, rememberTemplate } from '../constants/presets'
import type { BrushColorHex, CanvasShape, DrawTool, ReferenceFrame, ReviewItem, ReviewRoundData } from '../types/review'
import { AUTOSAVE_MS, exportRound, lastWorkspace, listRounds, loadRound, rememberWorkspace, scanVideos, writeRound, type WorkspaceVideo } from '../utils/fsWorkspace'
import { createDemoRound } from '../utils/demoGenerator'
import { readVideoMetadata } from '../utils/mediaDecoder'
import { createMediaProxy, type MediaProxy } from '../utils/mediaProxy'
import { parseMp4Fps } from '../utils/mp4FpsParser'
import { compilePrompt, sortedItems } from '../utils/promptCompiler'
import { frameAt } from '../utils/timecode'
import { createVideoScrubber, type ScrubberCallbacks, type SeekOptions } from '../utils/videoScrubber'

const HISTORY_LIMIT = 50
const PROXY_RESUME_MS = 180 // 单位是毫秒。调大后，两次拖动间更少启动后台解码；调小后，缩略图和代理帧更早继续补齐。
type ScrubMode = 'idle' | 'scrubbing' | 'settling'
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))
type Session = {
  root: FileSystemDirectoryHandle | null
  videos: WorkspaceVideo[]
  rounds: number[]
  mediaUrl: string | null
  mediaFile: File | null
  round: ReviewRoundData
}
type HistoryEntry = { round: ReviewRoundData; selected: string | null }
type SavedEdit = { root: FileSystemDirectoryHandle; round: ReviewRoundData }

// 短区间至少留一帧；倒着拖、在片尾按入点键、载入不足一秒的短片也能得到有效范围。
function bounds(start: number, end: number, round: ReviewRoundData) {
  const step = Math.min(round.duration, 1 / round.fps)
  const startTime = clamp(Math.min(start, end), 0, round.duration - step)
  return { startTime, endTime: clamp(Math.max(start, end), startTime + step, round.duration) }
}

// 自动建区通常保留前半秒及后一点五秒；片尾空间不足时向左补足至少一秒。
function around(time: number, round: ReviewRoundData) {
  const end = Math.min(round.duration, time + 1.5)
  return bounds(Math.min(time - 0.5, end - 1), end, round)
}

// 打开媒体前先取实际宽高和时长。已保存的轮次保留人工校正的帧率与编辑内容。
async function openVideo(root: FileSystemDirectoryHandle, videos: WorkspaceVideo[], rounds: number[], video: WorkspaceVideo, n: number, restored?: ReviewRoundData, previousTemplate?: string): Promise<Session> {
  const mediaFile = await video.handle.getFile()
  const mediaUrl = URL.createObjectURL(mediaFile)
  try {
    const [metadata, fps] = await Promise.all([
      readVideoMetadata(mediaUrl),
      restored ? Promise.resolve(null) : parseMp4Fps(mediaFile)
    ])
    // 已设置过模板时，新轮次与历史轮次都使用最近的选择；新建轮次的工单第一次写盘就带上这个值。
    const templateName = getPreferredTemplate(restored?.templateName ?? previousTemplate)
    const round: ReviewRoundData = restored ? { ...restored, templateName } : {
      schemaVersion: 1, roundNumber: n, videoFile: video.path,
      fps: fps ?? 30, fpsSource: fps ? 'parsed' : 'fallback',
      templateName, updatedAt: new Date().toISOString(), items: [],
      videoWidth: metadata.width, videoHeight: metadata.height, duration: metadata.duration
    }
    if (!restored) await writeRound(root, round)
    return { root, videos, rounds: [...new Set([...rounds, n])].sort((a,b) => a-b), mediaFile, mediaUrl, round }
  } catch (error) { URL.revokeObjectURL(mediaUrl); throw error }
}

export function useWorkbench() {
  const [session, setSession] = useState<Session | null>(null)
  const live = useRef(session)
  const [lastHandle, setLastHandle] = useState<FileSystemDirectoryHandle | null>(null)
  const [selectedItemId, setSelection] = useState<string | null>(null)
  const [selectedShapeId, selectShape] = useState<string | null>(null)
  const [tool, setTool] = useState<DrawTool>('select')
  const [brush, setBrush] = useState<BrushColorHex>('#FF3B30')
  const [currentTime, updatePlayback] = useState(0)
  const [playing, updatePlaying] = useState(false)
  const [scrubMode, updateScrubMode] = useState<ScrubMode>('idle')
  const scrubModeRef = useRef<ScrubMode>('idle')
  const [proxySource, setProxySource] = useState<{ url: string; duration: number; proxy: MediaProxy } | null>(null)
  const [looping, setLooping] = useState(false)
  const [speed, setSpeed] = useState(1)
  const [muted, setMuted] = useState(false)
  const [pendingIn, setPendingIn] = useState<number | null>(null)
  const [focusRequest, setFocusRequest] = useState(0)
  const [panelTab, setPanelTab] = useState<'current' | 'overview'>('current')
  const [busy, setBusy] = useState(false)
  const needsDecoder = playing || scrubMode !== 'idle' || busy
  const needsDecoderRef = useRef(needsDecoder)
  const locked = useRef(false)
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'success'>('idle')
  const [message, setMessage] = useState('')
  const [toastSequence, setToastSequence] = useState(0)
  const videoRef = useRef<HTMLVideoElement>(null)
  const previewScrubber = useRef<ReturnType<typeof createVideoScrubber> | null>(null)
  const previewCallbacks = useRef<ScrubberCallbacks>({})
  const undoStack = useRef<HistoryEntry[]>([])
  const redoStack = useRef<HistoryEntry[]>([])
  const nextColor = useRef(0)
  const pending = useRef<SavedEdit | null>(null)
  const writeQueue = useRef<Promise<void>>(Promise.resolve())
  const scheduled = useRef<ReturnType<typeof setTimeout>>()
  const saveFeedback = useRef<ReturnType<typeof setTimeout>>()
  const demoRounds = useRef(new Map<number, ReviewRoundData>())
  const round = session?.round ?? null
  const mediaUrl = session?.mediaUrl ?? null
  const duration = round?.duration ?? 0
  const isDemo = !!session && !session.root
  // 切换片源后的第一次渲染就隔离旧缓存，避免旧片画面在同一个时间点短暂出现。
  const mediaProxy = proxySource && proxySource.url === mediaUrl && proxySource.duration === duration ? proxySource.proxy : null
  const selectedItem = round?.items.find(item => item.id === selectedItemId)
  const activeFrame = !playing && selectedItem?.frames.find(frame =>
    Math.abs(frame.time - currentTime) <= 0.5 / round!.fps + 1e-9) || undefined

  function notify(text: string) {
    setMessage(text)
    setToastSequence(n => n + 1)
  }

  // 拖动、松手与解码完成可能在同一次渲染前发生。先记下最新阶段，只有阶段变化时才要求界面刷新。
  const setScrubMode = useCallback((next: ScrubMode) => {
    if (scrubModeRef.current === next) return
    scrubModeRef.current = next
    updateScrubMode(next)
  }, [])
  const resetScrubMode = useCallback(() => setScrubMode('idle'), [setScrubMode])

  // 所有播放入口都先退出拖动预览，包括右侧工单里的区间播放按钮。
  const setPlaying = useCallback((next: boolean) => {
    if (next) resetScrubMode()
    updatePlaying(next)
  }, [resetScrubMode])

  // 点暂停、截图或开始画框时立即停住真实播放器。以此刻的秒数取帧，避免使用上一次界面刷新的旧时间。
  function pauseAtPlayhead() {
    const video = videoRef.current
    let time = currentTime
    if (playing && video) {
      video.pause()
      // 如果刚从另一处跳转过来，播放器可能还在解码旧位置，此时保留用户指定的游标时间。
      if (!previewScrubber.current?.isSeeking()) {
        time = video.currentTime
        updatePlayback(time)
      }
    }
    setPlaying(false)
    return time
  }
  useEffect(() => {
    if (!message) return
    const timer = setTimeout(() => setMessage(''), 4200)
    return () => clearTimeout(timer)
  }, [message, toastSequence])
  useEffect(() => { void lastWorkspace().then(setLastHandle).catch(() => {}) }, [])
  // 每段真实视频只建一套后台取图器，时间轴和预览共用。换片或退出时同时归还解码器和图片占用的显存。
  useEffect(() => {
    if (isDemo || !mediaUrl || duration <= 0) {
      setProxySource(null)
      return
    }
    const proxy = createMediaProxy(mediaUrl, duration)
    // 初次空闲打开时立即取图；若打开期间已经开始操作，新取图器从暂停状态起步。
    proxy.setPaused(needsDecoderRef.current)
    setProxySource({ url: mediaUrl, duration, proxy })
    return () => proxy.dispose()
  }, [isDemo, mediaUrl, duration])

  // 播放、拖动、等待原画落帧或导出时，优先让主任务使用解码器。手指刚松开又继续操作会取消恢复计时。
  useLayoutEffect(() => {
    needsDecoderRef.current = needsDecoder
    if (!mediaProxy) return
    if (needsDecoder) {
      mediaProxy.setPaused(true)
      return
    }
    const timer = window.setTimeout(() => mediaProxy.setPaused(false), PROXY_RESUME_MS)
    return () => window.clearTimeout(timer)
  }, [mediaProxy, needsDecoder])

  // 只在换片时替换主播放器的定位控制器。它把实际落帧时间直接交给画布，松手后精确帧到达就退出等待。
  useLayoutEffect(() => {
    const video = videoRef.current
    if (!video) return
    const controller = createVideoScrubber(video, {
      onFrameDecoded: (time, element) => previewCallbacks.current.onFrameDecoded?.(time, element),
      onSeekingChange: seeking => previewCallbacks.current.onSeekingChange?.(seeking),
      onIdle(time) {
        if (scrubModeRef.current === 'settling') resetScrubMode()
        previewCallbacks.current.onIdle?.(time)
      }
    })
    previewScrubber.current = controller
    return () => { controller.dispose(); previewScrubber.current = null }
  }, [mediaUrl, resetScrubMode])
  useEffect(() => {
    const url = session?.mediaUrl
    return () => { if (url) URL.revokeObjectURL(url) }
  }, [session?.mediaUrl])

  // 写盘排队：旧版本写完才写新版本。失败时保留待保存内容，再次编辑或切换轮次时可重试。
  const flush = useCallback(() => {
    clearTimeout(scheduled.current)
    const job = pending.current
    if (!job) return writeQueue.current
    pending.current = null
    const writing = writeQueue.current.catch(() => {}).then(() => writeRound(job.root, job.round))
    writeQueue.current = writing.catch(error => {
      if (!pending.current && live.current?.round === job.round) pending.current = job
      throw error
    })
    return writeQueue.current
  }, [])

  function autoSave(s: Session) {
    if (!s.root) { demoRounds.current.set(s.round.roundNumber, s.round); return }
    pending.current = { root: s.root, round: s.round }
    clearTimeout(scheduled.current)
    scheduled.current = setTimeout(() => {
      void flush().catch(() => notify('自动保存失败，请检查项目目录的写入权限后重试。'))
    }, AUTOSAVE_MS)
  }
  useEffect(() => {
    // 切到其他应用或标签页时提前保存，缩短误关网页造成的数据丢失窗口。
    const saveHidden = () => {
      if (document.visibilityState === 'hidden') void flush().catch(() => {})
    }
    document.addEventListener('visibilitychange', saveHidden)
    return () => { document.removeEventListener('visibilitychange', saveHidden); clearTimeout(saveFeedback.current) }
  }, [flush])

  function replace(next: Session) { live.current = next; setSession(next) }

  // 切换项目或轮次后清空该界面的撤销栈，防止撤销操作把另一轮的工单复制过来。
  function enter(next: Session, demoStart = false) {
    resetScrubMode()
    replace(next)
    undoStack.current = []; redoStack.current = []
    nextColor.current = next.round.items.length
    const first = sortedItems(next.round)[0]
    setSelection(first?.id ?? null); selectShape(null)
    setPlaying(false); setLooping(false); setPendingIn(null)
    setPanelTab('current'); setSaveState('idle'); setTool('select')
    const t = demoStart ? first?.frames[0]?.time ?? 0 : 0
    updatePlayback(t)
    if (videoRef.current && next.mediaUrl === videoRef.current.currentSrc) previewScrubber.current?.seek(t)
  }

  // 授权、切换轮次和导出都要等待完成。锁住当前操作可防止快速双击产生两份同编号的轮次。
  async function runExclusive(operation: () => Promise<void>) {
    if (locked.current) return
    locked.current = true; setBusy(true); pauseAtPlayhead()
    try { await operation() }
    catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError')) {
        notify(error instanceof Error ? error.message : '操作失败，请检查目录权限后重试。')
      }
    } finally { locked.current = false; setBusy(false) }
  }

  async function bind(root: FileSystemDirectoryHandle) {
    await flush()
    const [videos, rounds] = await Promise.all([scanVideos(root), listRounds(root)])
    if (!videos.length) throw new Error('目录中没有找到 MP4、MOV 或 WebM 视频，请选择包含视频的项目目录。')
    const latest = rounds.at(-1)
    const saved = latest ? await loadRound(root, latest) : undefined
    const original = saved && videos.find(video => video.path === saved.videoFile)
    const restored = original ? saved : undefined
    const n = restored?.roundNumber ?? (latest ?? 0) + 1
    const next = await openVideo(root, videos, rounds, original || videos[0], n, restored)
    enter(next)
    setLastHandle(root)
    try { await rememberWorkspace(root) } catch { notify('项目已打开，浏览器未能记住该目录。') }
    if (saved && !original) notify('原轮次的视频已移走，已为最新视频开启 Round ' + n + '。')
  }

  function pickWorkspace() {
    if (typeof window.showDirectoryPicker !== 'function') {
      notify('请使用 Chrome 或 Edge 打开工作台以授权本地目录。')
      return
    }
    void runExclusive(async () => { await bind(await window.showDirectoryPicker({ mode: 'readwrite' })) })
  }
  function restoreWorkspace() {
    if (!lastHandle) return
    void runExclusive(async () => {
      if (await lastHandle.requestPermission({ mode: 'readwrite' }) !== 'granted') throw new Error('恢复项目需要该目录的读写权限。')
      await bind(lastHandle)
    })
  }
  function startDemo() {
    if (locked.current) return
    const data = createDemoRound(getPreferredTemplate())
    demoRounds.current = new Map([[1, data]])
    enter({ root: null, videos: [], rounds: [1], mediaFile: null, mediaUrl: null, round: data }, true)
  }

  // 选择另一个视频一定开新轮，切换历史轮次则按文件中保存的视频相对路径恢复。
  function changeSession(target: { path?: string; number?: number }) {
    const s = live.current
    if (!s) return
    void runExclusive(async () => {
      await flush()
      const numbers = s.root ? await listRounds(s.root) : s.rounds
      const n = target.number ?? Math.max(0, ...numbers) + 1
      if (!s.root) {
        const data = demoRounds.current.get(n) ?? { ...s.round, roundNumber: n, items: [], updatedAt: new Date().toISOString() }
        const next = { ...data, templateName: getPreferredTemplate(data.templateName) }
        demoRounds.current.set(n, next)
        enter({ ...s, rounds: [...demoRounds.current.keys()], round: next })
        return
      }
      const saved = target.number ? await loadRound(s.root, n) : undefined
      const path = saved?.videoFile ?? target.path ?? s.round.videoFile
      const video = s.videos.find(v => v.path === path)
      if (!video) throw new Error('该轮次的视频已移动，请将视频放回 ' + path + '。')
      enter(await openVideo(s.root, s.videos, numbers, video, n, saved, s.round.templateName))
    })
  }

  // 工单采用不可变快照：每步只复制改动的数组或对象，撤销不需要重新解码视频。
  function applyRound(data: ReviewRoundData, selected = selectedItemId) {
    const s = live.current!
    const next = { ...s, round: { ...data, updatedAt: new Date().toISOString() } }
    replace(next); setSelection(selected); autoSave(next); setSaveState('idle')
  }
  function edit(data: ReviewRoundData, selected = selectedItemId) {
    if (!live.current || locked.current) return
    undoStack.current.push({ round: live.current.round, selected: selectedItemId })
    if (undoStack.current.length > HISTORY_LIMIT) undoStack.current.shift()
    redoStack.current = []
    applyRound(data, selected)
  }
  function history(redo: boolean) {
    const s = live.current
    if (!s || locked.current) return
    const from = redo ? redoStack : undoStack
    const to = redo ? undoStack : redoStack
    const entry = from.current.pop()
    if (!entry) return
    to.current.push({ round: s.round, selected: selectedItemId })
    // 撤销或重做改名时，把顶栏恢复出的名字也设为下次默认值。撤销其他编辑不会改变模板偏好。
    if (entry.round.templateName !== s.round.templateName) rememberTemplate(entry.round.templateName)
    applyRound(entry.round, entry.selected)
    selectShape(null)
    if (!entry.selected) setLooping(false)
  }

  function selectItem(id: string | null) {
    setSelection(id); selectShape(null)
    if (!id) setLooping(false)
    if (id) setPanelTab('current')
  }
  function makeItem(start: number, end: number, data: ReviewRoundData): ReviewItem {
    return { id: crypto.randomUUID(), ...bounds(start, end, data), color: COLOR_KEYS[nextColor.current++ % COLOR_KEYS.length],
      createdAt: Date.now(), requirement: '', tags: [], frames: [] }
  }
  function createItem(start: number, end: number, focus = true) {
    const data = live.current?.round
    if (!data || locked.current) return
    const item = makeItem(start, end, data)
    edit({ ...data, items: [...data.items, item] }, item.id)
    setPendingIn(null); selectShape(null); setPanelTab('current')
    if (focus) setFocusRequest(i => i + 1)
  }
  function createAtPlayhead() {
    if (!round) return
    const span = around(currentTime, round)
    createItem(span.startTime, span.endTime)
  }
  function updateItem(id: string, patch: Partial<ReviewItem>) {
    const data = live.current?.round
    if (!data) return
    edit({ ...data, items: data.items.map(item => item.id === id ? { ...item, ...patch } : item) })
  }
  function removeItem(id: string) {
    const data = live.current?.round
    if (!data) return
    const selected = id === selectedItemId ? null : selectedItemId
    edit({ ...data, items: data.items.filter(i => i.id !== id) }, selected)
    if (!selected) { setLooping(false); selectShape(null) }
  }

  // 截图与画笔共用入口；同帧追加图形，越出所选区间则把“新建区间 + 挂帧”合并成一步撤销。
  function capture(shape?: CanvasShape) {
    const data = live.current?.round
    if (!data || locked.current) return
    const t = clamp(pauseAtPlayhead(), 0, data.duration)
    const existing = data.items.find(i => i.id === selectedItemId && t >= i.startTime - .05 && t <= i.endTime + .05)
    const span = around(t, data)
    const item = existing ?? makeItem(span.startTime, span.endTime, data)
    const previous = item.frames.find(f => Math.abs(f.time - t) < .5 / data.fps)
    if (previous && !shape) { notify('该帧已挂载到当前修改项。'); return }
    const frame: ReferenceFrame = previous ?? { id: crypto.randomUUID(), time: t, frameIndex: frameAt(t, data.fps), note: '', shapes: [] }
    const saved = shape ? { ...frame, shapes: [...frame.shapes, { ...shape, index: 1 + Math.max(0, ...frame.shapes.map(s => s.index)) }] } : frame
    const changed = { ...item, frames: [...item.frames.filter(f => f.id !== frame.id), saved].sort((a, b) => a.time - b.time) }
    const items = existing ? data.items.map(i => i.id === item.id ? changed : i) : [...data.items, changed]
    const result = { ...data, items }
    edit(result, changed.id); setPanelTab('current'); selectShape(null)
    if (!existing) { setPendingIn(null); notify('已自动在当前位置创建区间 #' + (sortedItems(result).findIndex(i => i.id === changed.id) + 1) + ' 并挂载参考帧') }
  }
  function updateFrame(id: string, patch: Partial<ReferenceFrame>) {
    if (selectedItem) updateItem(selectedItem.id, { frames: selectedItem.frames.map(f => f.id === id ? { ...f, ...patch } : f) })
  }
  function removeFrame(id: string) {
    if (selectedItem) updateItem(selectedItem.id, { frames: selectedItem.frames.filter(f => f.id !== id) })
    selectShape(null)
  }
  function removeShape(id: string) {
    if (activeFrame) updateFrame(activeFrame.id, { shapes: activeFrame.shapes.filter(s => s.id !== id) })
    selectShape(null)
  }
  function clearShapes() {
    if (activeFrame?.shapes.length) updateFrame(activeFrame.id, { shapes: [] })
    selectShape(null)
  }

  // 所有手动定位都暂停播放并取消画板选择。返回钳制后的秒数，保证游标与播放器始终使用同一个目标。
  const movePlayhead = useCallback((seconds: number) => {
    const d = live.current?.round.duration ?? 0
    const t = clamp(seconds, 0, d)
    setPlaying(false); selectShape(null)
    const video = videoRef.current
    if (video && !video.paused) video.pause()
    updatePlayback(t)
    return t
  }, [setPlaying])

  // 快拖经过有缓存的位置时，先用小图预览，原片等游标停住后再解码。慢拖、逐帧键和参考帧仍可直接定位。
  const seek = useCallback((seconds: number, options?: SeekOptions) => {
    const t = movePlayhead(seconds)
    if (options?.scrubbing) {
      setScrubMode('scrubbing')
      const deferSeek = Boolean(options.fast && mediaProxy?.hasDenseProxyNear(t))
      previewScrubber.current?.seek(t, { scrubbing: true, fast: options.fast, deferSeek })
    } else {
      resetScrubMode()
      previewScrubber.current?.seek(t)
    }
  }, [mediaProxy, movePlayhead, resetScrubMode, setScrubMode])

  // 松手时让最后显示的小图稳住，直到精确帧就绪。拖回原位或演示模式无需等解码，立即结束。
  const endScrub = useCallback((finalTime: number) => {
    const t = movePlayhead(finalTime)
    if (scrubModeRef.current === 'scrubbing') setScrubMode('settling')
    const controller = previewScrubber.current
    controller?.seek(t)
    if (!controller?.isSeeking()) resetScrubMode()
  }, [movePlayhead, resetScrubMode, setScrubMode])
  function step(frames: number) { if (round) seek((frameAt(currentTime, round.fps) + frames) / round.fps) }
  function togglePlay() {
    if (!round) return
    if (playing) { pauseAtPlayhead(); return }
    if (looping && selectedItem && (currentTime < selectedItem.startTime || currentTime >= selectedItem.endTime)) seek(selectedItem.startTime)
    else seek(currentTime >= round.duration ? 0 : currentTime)
    setPlaying(true)
    selectShape(null)
  }
  function toggleLoop() { if (selectedItem) setLooping(on => !on) }
  function markBoundary(isIn: boolean) {
    if (!round) return
    if (selectedItem) updateItem(selectedItem.id, isIn ? bounds(currentTime, selectedItem.endTime, round) : bounds(selectedItem.startTime, currentTime, round))
    else if (isIn) setPendingIn(currentTime)
    else if (pendingIn !== null) createItem(pendingIn, currentTime, false)
  }
  function changeFps(fps: number) {
    if (!round || !(fps > 0)) return
    edit({ ...round, fps, fpsSource: 'manual', items: round.items.map(item => ({ ...item,
      frames: item.frames.map(f => ({ ...f, frameIndex: frameAt(f.time, fps) }))
    })) })
  }
  // 顶栏确认后，立即记住名称，包括空白。只有当前工单的名字发生变化时才增加一步可撤销的编辑。
  function changeTemplate(name: string) {
    const data = live.current?.round
    if (!data || locked.current) return
    const templateName = name.trim()
    rememberTemplate(templateName)
    if (data.templateName !== templateName) edit({ ...data, templateName })
  }

  // 原图和 JSON 成功写入后再复制。某些浏览器禁止后台复制时仍保留磁盘成果，并引导去总览复制。
  function saveAndCopy() {
    const s = live.current
    if (!s) return
    void runExclusive(async () => {
      clearTimeout(saveFeedback.current); setSaveState('saving')
      try {
        await flush()
        const data = s.root && s.mediaUrl ? await exportRound(s.root, s.round, s.mediaUrl) : s.round
        if (s.root) replace({ ...s, round: data })
        try { await navigator.clipboard.writeText(compilePrompt(data)) }
        catch { setPanelTab('overview'); throw new Error((s.root ? '截图和工单已保存。' : '') + '浏览器未允许复制，请在总览中手动复制 Prompt。') }
        const count = data.items.reduce((sum, i) => sum + i.frames.length, 0)
        notify(s.root ? '已保存 ' + count + ' 张原图至 ./.review/round-' + data.roundNumber + '/ 并复制 Prompt' :
          'Prompt 已复制（演示模式未绑定目录，点击左上角绑定本地目录即可自动落盘截图）')
        setSaveState('success')
        saveFeedback.current = setTimeout(() => setSaveState('idle'), 2000)
      } catch (error) { setSaveState('idle'); throw error }
    })
  }

  return { round, selectedItem, selectedItemId, activeFrame, selectedShapeId, selectShape, playing, setPlaying, pauseAtPlayhead,
    mediaProxy, scrubMode, resetScrubMode, previewCallbacks,
    currentTime, updatePlayback, looping, speed, setSpeed, muted, setMuted, tool, setTool, brush, setBrush, videoRef, previewScrubber,
    pendingIn, seek, endScrub, step, togglePlay, toggleLoop, markBoundary, capture, removeShape, clearShapes, removeFrame, updateFrame,
    updateItem, selectItem, createItem, createAtPlayhead, removeItem, undo: () => history(false), redo: () => history(true),
    focusRequest, panelTab, setPanelTab, busy, saveState, saveAndCopy, message,
    isDemo, mediaUrl, mediaFile: session?.mediaFile ?? null,
    workspaceName: session?.root?.name ?? '演示项目', videos: session?.videos ?? [], rounds: session?.rounds ?? [],
    lastName: lastHandle?.name ?? null, startDemo, restoreWorkspace, pickWorkspace, notify,
    switchVideo: (path: string) => { if (path !== round?.videoFile) changeSession({ path }) },
    switchRound: (number: number) => { if (number !== round?.roundNumber) changeSession({ number }) },
    newRound: () => changeSession({}), changeFps, changeTemplate }
}

// 只有已经打开视频的组件可以读取这份上下文，所以时间轴与画板都能直接使用当前轮次。
type ReviewState = ReturnType<typeof useWorkbench> & { round: ReviewRoundData }
export const ReviewContext = createContext<ReviewState | null>(null)
export function useReview() {
  const value = useContext(ReviewContext)
  if (!value) throw new Error('请先打开本地项目或进入演示模式。')
  return value
}
