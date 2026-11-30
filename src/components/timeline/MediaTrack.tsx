// 这两行显示原视频的小图和声音强弱。按住任一行都可以拖动预览；下方常量可调小图密度和缓存数量。
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react'
import { createFilmstripDecoder, decodeWaveform } from '../../utils/mediaDecoder'
import { demoWaveform, drawDemoFrame } from '../../utils/demoGenerator'
import { prepareCanvas, timeToX, type TimelineView } from './geometry'
import type { PlayheadScrubHandlers } from './usePlayheadScrub'

const IMAGE_HEIGHT = 46
const CACHE_LIMIT = 240 // 通常保留最近的 240 张小图；调大可减少来回平移时重新取图的次数。
const FRAME_STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 240, 480, 960] // 相邻两张图间隔的帧数，档位越密，缩放时越容易重新抽图。
const NEARBY_TILES = 2 // 可借用相隔几格以内的旧图；调大可更早填满画面，但临时占位与实际时刻会相差更远。

interface Props {
  view: TimelineView
  duration: number
  fps: number
  aspect: number
  mediaUrl: string | null
  mediaFile: File | null
  isDemo: boolean
  scrubHandlers: PlayheadScrubHandlers
}

// 先给每一格填上准确画面。有缺图时才把缓存按时间排一次序，从左向右比较前后两张，不用为每一格重查整段长片。
function visibleThumbnails(times: number[], cache: Map<number, string>, maxDistance: number) {
  const images = times.map(time => cache.get(time))
  if (!cache.size || images.every(Boolean)) return images
  const cachedTimes = [...cache.keys()].sort((a, b) => a - b)
  let right = 0
  for (let i = 0; i < times.length; i++) {
    if (images[i]) continue
    const time = times[i]
    while (right < cachedTimes.length && cachedTimes[right] < time) right++
    const before = cachedTimes[right - 1] ?? -Infinity
    const after = cachedTimes[right] ?? Infinity
    const nearest = time - before <= after - time ? before : after
    if (Math.abs(nearest - time) <= maxDistance) images[i] = cache.get(nearest)
  }
  return images
}

// 把全片的声音强弱数据换算到当前可见时间段，只画能看到的波形柱；视口变化不用重新解码音频。
function Waveform({ view, duration, samples, label }: {
  view: TimelineView, duration: number, samples: Float32Array | null, label: string
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !view.width) return
    const height = canvas.clientHeight
    const ctx = prepareCanvas(canvas, view.width, height)
    if (!ctx) return
    const center = height / 2
    if (!samples?.length || duration <= 0) {
      ctx.fillStyle = '#E5E5E5'
      ctx.fillRect(0, Math.floor(center), view.width, 1)
      return
    }
    const binsPerPixel = samples.length / (duration * view.pixelsPerSecond)
    ctx.fillStyle = '#C8C8C8'
    // 每 2.5 像素画 1.5 像素的柱子，并取该柱覆盖时间内的最大振幅；短促的鼓点也能保留下来。
    const first = Math.floor(view.scrollLeftPx / 2.5) * 2.5
    for (let offset = first; offset < view.scrollLeftPx + view.width; offset += 2.5) {
      const begin = Math.floor(offset * binsPerPixel)
      if (begin >= samples.length) break
      const end = Math.min(samples.length, Math.max(begin + 1, Math.ceil((offset + 2.5) * binsPerPixel)))
      let peak = 0
      for (let i = begin; i < end; i++) peak = Math.max(peak, samples[i])
      const amplitude = Math.min(1, peak) * (center - 2)
      ctx.fillRect(offset - view.scrollLeftPx, center - amplitude, 1.5, Math.max(0.75, amplitude * 2))
    }
  }, [samples, view, duration])
  return <div className="relative h-7 overflow-hidden border-t border-[#F0F0F0] bg-white">
    <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" />
    {label && <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 rounded bg-white/90 px-1 text-[10px] text-[#8C8C8C]">{label}</span>}
  </div>
}

// 只为屏幕上缺图的时间点安排抽帧；轻微缩放时继续用原有的图，播放头的拖动方式与上方刻度一致。
function MediaTrack({ view, duration, fps, aspect, mediaUrl, mediaFile, isDemo, scrubHandlers }: Props) {
  const cache = useRef(new Map<number, string>())
  const cacheLimit = useRef(CACHE_LIMIT)
  const decoder = useRef<ReturnType<typeof createFilmstripDecoder> | null>(null)
  const nextPaint = useRef<number | null>(null)
  const [, refresh] = useReducer(value => value + 1, 0)
  const [sound, setSound] = useState<{ samples: Float32Array | null, label?: string }>({ samples: null })
  const idealWidth = Math.max(24, Math.min(160, IMAGE_HEIGHT * aspect))
  // 先把期望的屏幕宽度换算为帧数，再选最接近的固定档。窗口微调几个像素时，各格的取帧时刻仍然相同。
  const idealFrames = idealWidth * fps / view.pixelsPerSecond
  const stepFrames = FRAME_STEPS.reduce((best, step) =>
    Math.abs(step - idealFrames) < Math.abs(best - idealFrames) ? step : best)
  const tileSeconds = stepFrames / fps
  const tileWidth = tileSeconds * view.pixelsPerSecond
  const firstTile = Math.floor(view.scrollLeftPx / tileWidth)
  const lastTile = Math.min(Math.ceil(duration / tileSeconds) - 1, Math.ceil((view.scrollLeftPx + view.width) / tileWidth) - 1)
  const times = useMemo(() => Array.from({ length: Math.max(0, lastTile - firstTile + 1) }, (_, index) =>
    (firstTile + index) * stepFrames / fps), [firstTile, lastTile, stepFrames, fps])

  // 每张精确小图完成就按原始秒数保存，刷新时会自动替换同一格之前借用的占位图。
  const accept = useCallback((time: number, url: string) => {
    cache.current.set(time, url)
    while (cache.current.size > cacheLimit.current) {
      const oldest = cache.current.keys().next().value
      if (oldest === undefined) break
      cache.current.delete(oldest)
    }
    // 如果几张小图赶在同一次屏幕刷新前完成，就一起显示，长片全景也只用重画一次。
    if (nextPaint.current === null) {
      nextPaint.current = requestAnimationFrame(() => {
        nextPaint.current = null
        refresh()
      })
    }
  }, [])

  // 只在换片或离开轨道时释放后台播放器。缩放和平移只换待取的时间点，无需重新打开同一文件。
  useEffect(() => {
    const images = cache.current
    const reader = mediaUrl && !isDemo ? createFilmstripDecoder(mediaUrl, accept) : null
    decoder.current = reader
    return () => {
      reader?.dispose()
      decoder.current = null
      if (nextPaint.current !== null) cancelAnimationFrame(nextPaint.current)
      nextPaint.current = null
      images.clear()
    }
  }, [isDemo, mediaUrl, accept])

  // 重新计算可见区后，把命中的图排到缓存末尾。长片全景中至少留出当前一屏和一张正在读取的旧图的位置。
  useEffect(() => {
    cacheLimit.current = Math.max(CACHE_LIMIT, times.length + 1)
    const missing = times.filter(time => !cache.current.has(time))
    for (const time of times) {
      const existing = cache.current.get(time)
      if (existing) {
        cache.current.delete(time)
        cache.current.set(time, existing)
      }
    }
    if (!isDemo) {
      decoder.current?.setVisibleTimes(missing)
    } else if (missing.length) {
      let timer: number
      const canvas = document.createElement('canvas')
      canvas.width = Math.round(idealWidth * 2)
      canvas.height = IMAGE_HEIGHT * 2
      const ctx = canvas.getContext('2d')
      // 让工作台先出现，再分小批绘制演示缩略图；两张图之间仍可响应用户操作。
      let index = 0
      function batch() {
        if (!ctx) return
        const stop = Math.min(index + 3, missing.length)
        while (index < stop) {
          const time = missing[index++]
          drawDemoFrame(ctx, time, canvas.width, canvas.height)
          accept(time, canvas.toDataURL('image/jpeg', 0.75))
        }
        if (index < missing.length) timer = window.setTimeout(batch, 0)
      }
      timer = window.setTimeout(batch, 0)
      return () => window.clearTimeout(timer)
    }
  }, [times, isDemo, mediaUrl, idealWidth, accept])

  useEffect(() => {
    if (isDemo || !mediaFile) return
    const controller = new AbortController()
    void decodeWaveform(mediaFile, controller.signal).then(result => {
      if (!controller.signal.aborted) setSound(result)
    }).catch(() => {
      if (!controller.signal.aborted) setSound({ samples: null, label: '无音轨' })
    })
    return () => controller.abort()
  }, [mediaFile, isDemo])

  const images = visibleThumbnails(times, cache.current, NEARBY_TILES * tileSeconds)
  return <div aria-label="原视频与音频波形轨" {...scrubHandlers}
    className="relative mb-2 h-[76px] shrink-0 touch-none cursor-ew-resize overflow-hidden border-y border-[#E5E5E5] bg-white">
    <div className="relative h-[46px] overflow-hidden bg-white">
      {times.map((time, i) => {
        const url = images[i]
        return <div key={time} className="absolute inset-y-0 overflow-hidden border-r border-white"
          style={{ left: timeToX(time, view), width: Math.min(tileWidth, (duration - time) * view.pixelsPerSecond) }}>
          {url ? <img src={url} alt="" draggable={false} className="h-full max-w-none object-cover" style={{ width: tileWidth }} />
            : <div className="h-full animate-pulse bg-[#F5F5F5]" />}
        </div>
      })}
    </div>
    <Waveform view={view} duration={duration} samples={isDemo ? demoWaveform : sound.samples} label={isDemo ? '' : sound.label ?? ''} />
  </div>
}

export default memo(MediaTrack)
