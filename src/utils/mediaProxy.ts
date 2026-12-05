// 每段真实视频共用一个后台播放器。它先补时间轴缺的小图，再从全片取预览图给快拖使用。
// 常调的画面大小、缓存张数和复用距离在这里集中设置；主视频和导出的截图始终使用原尺寸。
import { openVideo, releaseVideo, seekFrame } from './mediaDecoder'

const PROXY_LONG_EDGE = 360 // 拖动预览图的长边像素，调大更清晰，也占用更多显存。
const FILMSTRIP_LONG_EDGE = 160 // 时间轴小图的长边像素，调小会节省内存。
const MAX_BASELINE_FRAMES = 160 // 全片常驻的预览图上限（含首尾），调大可让长视频采样更密。
const MAX_EPHEMERAL_PROXY_FRAMES = 80 // 额外记住多少张最近用过的图，调大可覆盖更多局部细节。
export const FILMSTRIP_CACHE_LIMIT = 240 // 时间轴至少保留的小图张数；超宽屏会扩充到一屏以上。
const BASELINE_MATCH_RATIO = 0.35 // 已有图与采样点最多可差几个采样间隔，调大可省去更多跳转。
const CAPTURE_MIN_GAP_SECONDS = 0.18 // 主视频与最近预览图相差不足这些秒时跳过采集，调大可减少复制。

// 每个采样点记录应取图的秒数。先把整段视频等分，再按首、尾、中点、左右半段中点的顺序排队。
// 增加一层就把空白区间减半；哪怕只完成前几张，也可以预览开头、中段和结尾。
function planBaseline(end: number, interval: number) {
  const count = Math.min(MAX_BASELINE_FRAMES, Math.ceil(end / interval) + 1)
  const slots = Array.from({ length: count }, (_, i) => count === 1 ? 0 : end * (i / (count - 1)))
  const order = [0]
  if (count > 1) order.push(count - 1)
  const ranges = [[0, count - 1]]
  for (let i = 0; i < ranges.length; i++) {
    const [left, right] = ranges[i]
    if (right - left < 2) continue
    const middle = Math.floor((left + right) / 2)
    order.push(middle)
    ranges.push([left, middle], [middle, right])
  }
  return { slots, queue: order.reverse() }
}

// 在按秒数排序的数组中找到第一个不早于目标的位置。拖动时每次排除一半，仅需比较附近两张图。
function lowerBound(times: number[], target: number) {
  let low = 0
  let high = times.length
  while (low < high) {
    const middle = Math.floor((low + high) / 2)
    if (times[middle] < target) low = middle + 1
    else high = middle
  }
  return low
}

// 把此刻已经解出的画面按原比例缩小。短边向下取整，横屏 16:9 得到 360×202，竖屏则反过来。
function drawScaled(video: HTMLVideoElement, canvas: HTMLCanvasElement, longEdge: number) {
  if (!video.videoWidth || !video.videoHeight) return false
  const sourceEdge = Math.max(video.videoWidth, video.videoHeight)
  const outputEdge = Math.min(longEdge, sourceEdge)
  // 先乘目标长边，再除原长边；长边恰好得到整数，避免浮点舍入将 360 意外截成 359。
  const width = Math.max(1, Math.floor(video.videoWidth * outputEdge / sourceEdge))
  const height = Math.max(1, Math.floor(video.videoHeight * outputEdge / sourceEdge))
  if (canvas.width !== width) canvas.width = width
  if (canvas.height !== height) canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) return false
  ctx.drawImage(video, 0, 0, width, height)
  return true
}

// 打开文件后创建这份共享缓存。后台用两张画布同时做小图和预览，第三张专给主视频，避免彼此覆盖。
export function createMediaProxy(url: string, duration: number) {
  const controller = new AbortController()
  const { signal } = controller
  const baselineInterval = duration <= 40 ? 0.5 : duration <= 160 ? 1 : duration / MAX_BASELINE_FRAMES
  const end = Math.max(0, duration - 0.05)
  const canCopyFrames = typeof createImageBitmap === 'function'
  const { slots, queue: baselineQueue } = canCopyFrames ? planBaseline(end, baselineInterval) : { slots: [], queue: [] }
  const completedSlots = new Set<number>()
  const retriedSlots = new Set<number>()
  const unavailableSlots = new Set<number>()
  const baselineProxies = new Map<number, ImageBitmap>()
  const ephemeralProxies = new Map<number, ImageBitmap>()
  const filmstripCache = new Map<number, string>()
  const filmstripListeners = new Set<() => void>()
  const proxyListeners = new Set<() => void>()
  const harvestInProgress = new Set<number>()
  const stripCanvas = document.createElement('canvas')
  const proxyCanvas = document.createElement('canvas')
  const harvestCanvas = document.createElement('canvas')
  let orderedTimes: number[] = []
  let indexDirty = false
  let filmstripLimit = FILMSTRIP_CACHE_LIMIT
  let visibleFilmstripQueue: number[] = []
  let requestedStripTimes = new Set<number>()
  let activeStripTime: number | undefined
  let retryStripTime: number | undefined
  let video: HTMLVideoElement | null = null
  let running = false
  let paused = false
  let backgroundUnavailable = false
  let resume: (() => void) | undefined

  // 写入或淘汰图片后，首次查询才重新排时间。游标来回拖动时复用同一个数组，不反复复制缓存。
  function sortedTimes() {
    if (indexDirty) {
      orderedTimes = [...baselineProxies.keys(), ...ephemeralProxies.keys()].sort((a, b) => a - b)
      indexDirty = false
    }
    return orderedTimes
  }

  // 时间轴输入的是秒数。比较左右两张的时间差，返回更近的一张；用到的临时图排到末尾，最后淘汰。
  function findNearestProxy(targetTime: number) {
    const times = sortedTimes()
    if (!times.length) return null
    const right = lowerBound(times, targetTime)
    const before = times[right - 1] ?? -Infinity
    const after = times[right] ?? Infinity
    const time = targetTime - before <= after - targetTime ? before : after
    let bitmap = baselineProxies.get(time)
    if (!bitmap) {
      bitmap = ephemeralProxies.get(time)!
      ephemeralProxies.delete(time)
      ephemeralProxies.set(time, bitmap)
    }
    return { time, bitmap, distance: Math.abs(targetTime - time) }
  }

  // 找到还欠一张图的最近采样点。两点间隔很短的视频也只让一张图占一个位置，进度不会重复累加。
  function matchingSlot(time: number) {
    let match: number | undefined
    let distance = baselineInterval * BASELINE_MATCH_RATIO
    for (let i = 0; i < slots.length; i++) {
      const gap = Math.abs(slots[i] - time)
      if (!completedSlots.has(i) && gap <= distance) {
        match = i
        distance = gap
      }
    }
    return match
  }

  // 每张图只归一个缓存所有。接近全片采样点的图常驻，其余图按使用顺序淘汰，替换时立即归还显存。
  function storeBitmap(time: number, bitmap: ImageBitmap) {
    if (signal.aborted) { bitmap.close(); return }
    const existingBaseline = baselineProxies.get(time)
    const existingExtra = ephemeralProxies.get(time)
    existingBaseline?.close()
    existingExtra?.close()
    ephemeralProxies.delete(time)
    const slot = existingBaseline ? undefined : matchingSlot(time)
    if (existingBaseline || slot !== undefined) {
      if (slot !== undefined) {
        completedSlots.add(slot)
        unavailableSlots.delete(slot) // 主视频此时恰好解出了之前失败的采样点，可恢复其进度。
      }
      baselineProxies.set(time, bitmap)
    } else {
      ephemeralProxies.set(time, bitmap)
      if (ephemeralProxies.size > MAX_EPHEMERAL_PROXY_FRAMES) {
        const oldest = ephemeralProxies.keys().next().value!
        ephemeralProxies.get(oldest)!.close()
        ephemeralProxies.delete(oldest)
      }
    }
    indexDirty = true
    proxyListeners.forEach(listener => listener())
  }

  // drawImage 先同步留住当前帧，再让浏览器异步生成可快速贴到预览画布的图像（ImageBitmap）。
  // 如果异步返回前用户已换片，storeBitmap 会立刻关闭图像；复制失败时仍可使用原生视频。
  async function copyProxy(source: HTMLVideoElement, canvas: HTMLCanvasElement, time: number) {
    if (!canCopyFrames) return false
    try {
      if (!drawScaled(source, canvas, PROXY_LONG_EDGE)) return false
      storeBitmap(time, await createImageBitmap(canvas))
      return true
    } catch {
      // 浏览器可能暂时无法分配显存，当前帧留给原清视频显示，后续帧仍可继续采集。
      return false
    }
  }

  // 时间轴得到一张精确小图后直接替换占位图。旧图从最久未使用的一端逐张移除。
  function trimFilmstrip() {
    while (filmstripCache.size > filmstripLimit) filmstripCache.delete(filmstripCache.keys().next().value!)
  }

  // 文件打开失败或播放器报告无法继续解码时，结束本文件的预热。主视频已采集的图仍能继续预览。
  function stopBackground() {
    backgroundUnavailable = true
    for (let i = 0; i < slots.length; i++) if (!completedSlots.has(i)) unavailableSlots.add(i)
    baselineQueue.length = visibleFilmstripQueue.length = 0
    requestedStripTimes.clear()
    if (video) releaseVideo(video)
    video = null
    proxyListeners.forEach(listener => listener())
  }

  // 暂停时保留当前帧和播放器。即使恢复后用户立刻又开始拖动，循环也会重新等待，不会抢走解码资源。
  async function waitWhilePaused() {
    while (paused && !signal.aborted) await new Promise<void>(resolve => { resume = resolve })
  }

  // 同时只运行这一条读取循环。每次定位前先看用户是否正在操作，再优先取当前可见的小图。
  async function readFrames() {
    if (running || backgroundUnavailable || signal.aborted || !(visibleFilmstripQueue.length || baselineQueue.length)) return
    running = true
    let retriedOpen = false
    try {
      while (!signal.aborted) {
        if (paused) await waitWhilePaused()
        if (signal.aborted) return
        if (!video) {
          try {
            const opened = await openVideo(url, false, signal)
            if (signal.aborted) { releaseVideo(opened); return }
            video = opened
          } catch {
            if (signal.aborted) return
            // 浏览器暂时借不出解码器时再试一次。文件持续打不开，就停止后台任务，主视频仍可顺手采集。
            if (retriedOpen) { stopBackground(); return }
            retriedOpen = true
            await new Promise<void>(resolve => window.setTimeout(resolve, 0))
          }
          continue // 打开文件期间用户可能开始播放，也可能已经平移到了另一屏。
        }
        if (video.error) { stopBackground(); return }
        activeStripTime = visibleFilmstripQueue.pop()
        let time = activeStripTime
        let slot: number | undefined
        if (time === undefined) {
          slot = baselineQueue.pop()
          while (slot !== undefined && completedSlots.has(slot)) slot = baselineQueue.pop()
          if (slot === undefined) return
          time = slots[slot]
        }
        let copied = false
        try {
          await seekFrame(video, time, signal)
          // 跳转发出后可能刚好开始播放或拖动。让这一帧停在后台播放器里，等空闲后再做 JPEG 和代理图。
          if (paused) await waitWhilePaused()
          if (signal.aborted) return
          if (activeStripTime !== undefined && drawScaled(video, stripCanvas, FILMSTRIP_LONG_EDGE)) {
            filmstripCache.set(activeStripTime, stripCanvas.toDataURL('image/jpeg', 0.74))
            trimFilmstrip()
            filmstripListeners.forEach(listener => listener())
          }
          if (!signal.aborted) copied = await copyProxy(video, proxyCanvas, time)
        } catch {
          // 损坏的一帧也可能无法跳转或生成 JPEG；下面只重试这一张，其他时间点仍继续读取。
        }
        if (signal.aborted) return
        if (slot !== undefined && !copied && !completedSlots.has(slot)) {
          if (retriedSlots.has(slot)) {
            unavailableSlots.add(slot)
            proxyListeners.forEach(listener => listener())
          } else {
            retriedSlots.add(slot)
            baselineQueue.push(slot)
          }
        }
        if (activeStripTime !== undefined && !filmstripCache.has(activeStripTime) && requestedStripTimes.has(activeStripTime)) {
          if (retryStripTime !== activeStripTime) {
            retryStripTime = activeStripTime
            visibleFilmstripQueue.push(activeStripTime)
          } else {
            retryStripTime = undefined
          }
        }
        activeStripTime = undefined
        // 两张之间还给浏览器一次处理滚动、拖动和绘制的机会，长片不会一直占着主线程。
        await new Promise<void>(resolve => window.setTimeout(resolve, 0))
      }
    } finally {
      activeStripTime = undefined
      running = false
    }
  }

  // 等调用者设好初始暂停状态再启动。没有位图支持时，小图请求仍能单独唤起这一个播放器。
  queueMicrotask(() => { void readFrames() })

  function subscribe(listeners: Set<() => void>, listener: () => void) {
    if (!signal.aborted) listeners.add(listener)
    return () => { listeners.delete(listener) }
  }

  return {
    baselineInterval, filmstripCache, findNearestProxy,
    // 缩放、平移时只替换还没开始的任务。已命中的小图无需传入，第二项是全屏总格数，用来预留空间。
    setVisibleFilmstripTimes(times: number[], visibleCount = times.length) {
      if (signal.aborted || backgroundUnavailable) return
      filmstripLimit = Math.max(FILMSTRIP_CACHE_LIMIT, visibleCount + 1)
      trimFilmstrip()
      requestedStripTimes = new Set(times)
      visibleFilmstripQueue = [...requestedStripTimes].filter(time => time !== activeStripTime && !filmstripCache.has(time)).reverse()
      void readFrames()
    },
    // 播放、快拖或导出时暂停领取下一张；结束后唤醒原来的循环，继续使用同一个已打开的文件。
    setPaused(value: boolean) {
      if (signal.aborted) return
      paused = value
      if (!paused) { resume?.(); resume = undefined }
    },
    // 主视频刚出现一帧时顺手保存。已有或正在复制的相近图足够用时，跳过这次绘制和显存分配。
    captureFromVideo(time: number, source: HTMLVideoElement) {
      if (signal.aborted || !canCopyFrames || source.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || !source.videoWidth) return
      if ((findNearestProxy(time)?.distance ?? Infinity) < CAPTURE_MIN_GAP_SECONDS) return
      for (const pending of harvestInProgress) if (Math.abs(pending - time) < CAPTURE_MIN_GAP_SECONDS) return
      harvestInProgress.add(time)
      void copyProxy(source, harvestCanvas, time).finally(() => { harvestInProgress.delete(time) })
    },
    // 精确命中或目标两侧的小图足够密，才允许快拖暂缓原片解码。片尾最后 0.05 秒共用最后的采样点。
    hasDenseProxyNear(targetTime: number, maxGapSeconds = Math.max(1.5, baselineInterval * 1.15)) {
      const times = sortedTimes()
      const target = Math.max(0, Math.min(targetTime, end))
      const right = lowerBound(times, target)
      if (times[right] === target) return true
      if (times.length < 2) return false
      // 首尾的采样点可能借用一张稍向片内偏移的现成图。相邻两张已足够密时，这小段边界也能快拖。
      const edgeTolerance = baselineInterval * BASELINE_MATCH_RATIO
      if (right === 0) return times[0] <= edgeTolerance && times[1] - times[0] <= maxGapSeconds
      if (right === times.length) {
        return end - times[right - 1] <= edgeTolerance && times[right - 1] - times[right - 2] <= maxGapSeconds
      }
      return times[right] - times[right - 1] <= maxGapSeconds
    },
    // 进度只统计可用的固定采样点。无位图支持或同一帧连续失败时，将无法完成的点排除，避免进度线永远挂着。
    getWarmProgress() {
      const total = slots.length - unavailableSlots.size
      const completed = completedSlots.size
      return { completed, total, ratio: total ? completed / total : 1, done: completed === total }
    },
    subscribeFilmstrip: (listener: () => void) => subscribe(filmstripListeners, listener),
    subscribeProxy: (listener: () => void) => subscribe(proxyListeners, listener),
    // 换片或卸载时先中断等待，再释放所有现有图片；晚到的异步图片会在入库时自行关闭。
    dispose() {
      if (signal.aborted) return
      controller.abort()
      resume?.()
      resume = undefined
      if (video) releaseVideo(video)
      video = null
      baselineProxies.forEach(bitmap => bitmap.close())
      ephemeralProxies.forEach(bitmap => bitmap.close())
      baselineProxies.clear()
      ephemeralProxies.clear()
      completedSlots.clear()
      retriedSlots.clear()
      unavailableSlots.clear()
      requestedStripTimes.clear()
      filmstripCache.clear()
      harvestInProgress.clear()
      filmstripListeners.clear()
      proxyListeners.clear()
      visibleFilmstripQueue.length = baselineQueue.length = slots.length = orderedTimes.length = 0
      stripCanvas.width = proxyCanvas.width = harvestCanvas.width = 0
    },
  }
}

export type MediaProxy = ReturnType<typeof createMediaProxy>
