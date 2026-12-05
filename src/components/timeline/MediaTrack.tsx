// 原视频轨显示缩略图和声音波形。上下拖动时间轴时，外框会逐渐裁去底部内容，展开后可直接看到原来的图。
// 下方可调整完整轨高、缩略图密度和占位范围，缓存数量在 mediaProxy.ts 顶部调整。
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react'
import { decodeWaveform } from '../../utils/mediaDecoder'
import { FILMSTRIP_CACHE_LIMIT, type MediaProxy } from '../../utils/mediaProxy'
import { demoWaveform, drawDemoFrame } from '../../utils/demoGenerator'
import { prepareCanvas, timeToX, type TimelineView } from './geometry'
import type { PlayheadScrubHandlers } from './usePlayheadScrub'

export const MEDIA_TRACK_FULL_HEIGHT = 76 // 像素。完整轨高由 46 像素缩略图、28 像素波形及上下各 1 像素边线组成。
const IMAGE_HEIGHT = 46
const FRAME_STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 240, 480, 960] // 相邻两张图间隔的帧数，档位越密，缩放时越容易重新抽图。
const NEARBY_TILES = 2 // 可借用相隔几格以内的旧图；调大可更早填满画面，但临时占位与实际时刻会相差更远。

interface Props {
  view: TimelineView
  duration: number
  fps: number
  aspect: number
  mediaProxy: MediaProxy | null
  mediaFile: File | null
  isDemo: boolean
  scrubHandlers: PlayheadScrubHandlers
  height?: number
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

// 内层只接收“是否完全收起”。逐像素拖高或压低外框时，沿用同一排画面和波形，省去重复计算取帧时间和绘图。
const MediaTrackContent = memo(function MediaTrackContent({ view, duration, fps, aspect, mediaProxy, mediaFile, isDemo, collapsed }:
  Omit<Props, 'height' | 'scrubHandlers'> & { collapsed: boolean }) {
  const [demoCache] = useState(() => new Map<number, string>())
  const cache = mediaProxy?.filmstripCache ?? demoCache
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

  // 同一屏幕刷新前完成的缩略图和预热进度一起显示，避免几张图同时完成时反复重画整条轨道。
  const schedulePaint = useCallback(() => {
    if (nextPaint.current === null) {
      nextPaint.current = requestAnimationFrame(() => {
        nextPaint.current = null
        refresh()
      })
    }
  }, [])

  // 收起时暂停画面更新。展开后先显示已有缓存，再接收后台播放器送来的小图和预热进度。
  useEffect(() => {
    if (collapsed) return
    const stopStrip = mediaProxy?.subscribeFilmstrip(schedulePaint)
    let previous = mediaProxy?.getWarmProgress()
    const stopProxy = mediaProxy?.subscribeProxy(() => {
      // 快拖中从主画面顺手取得的图，只在它补齐全片进度时才影响这条细线。
      const progress = mediaProxy.getWarmProgress()
      if (progress.ratio !== previous?.ratio || progress.done !== previous?.done) schedulePaint()
      previous = progress
    })
    if (mediaProxy) schedulePaint()
    return () => {
      stopStrip?.()
      stopProxy?.()
      if (nextPaint.current !== null) cancelAnimationFrame(nextPaint.current)
      nextPaint.current = null
    }
  }, [collapsed, mediaProxy, schedulePaint])

  // 换片或离开本轮审片时，撤销旧轨道尚未开始的小图请求，由工作台管理后台播放器的寿命。
  useEffect(() => () => mediaProxy?.setVisibleFilmstripTimes([], 0), [mediaProxy])

  // 重新计算可见区后，把命中的图排到缓存末尾。长片全景中至少留出当前一屏和一张正在读取的旧图的位置。
  useEffect(() => {
    // 轨道收起后，真片让出后台解码队列，演示片暂停分批绘图。已有图片留在缓存中，展开时只补缺图。
    if (collapsed) {
      if (!isDemo) mediaProxy?.setVisibleFilmstripTimes([], 0)
      return
    }
    const missing = times.filter(time => !cache.has(time))
    for (const time of times) {
      const existing = cache.get(time)
      if (existing) {
        cache.delete(time)
        cache.set(time, existing)
      }
    }
    if (!isDemo) {
      mediaProxy?.setVisibleFilmstripTimes(missing, times.length)
    } else if (missing.length) {
      const cacheLimit = Math.max(FILMSTRIP_CACHE_LIMIT, times.length + 1)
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
          cache.set(time, canvas.toDataURL('image/jpeg', 0.75))
          while (cache.size > cacheLimit) {
            const oldest = cache.keys().next().value
            if (oldest === undefined) break
            cache.delete(oldest)
          }
        }
        schedulePaint()
        if (index < missing.length) timer = window.setTimeout(batch, 0)
      }
      timer = window.setTimeout(batch, 0)
      return () => window.clearTimeout(timer)
    }
  }, [collapsed, times, isDemo, mediaProxy, cache, idealWidth, schedulePaint])

  // 打开本地视频时读取一次声音。调节轨高期间保留声音采样，展开后同一张画布会随外框重新露出。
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

  const images = visibleThumbnails(times, cache, NEARBY_TILES * tileSeconds)
  const warm = mediaProxy?.getWarmProgress()
  return <>
    <div className="relative h-[46px] overflow-hidden bg-white">
      {!isDemo && <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 z-10 h-[1.5px] overflow-hidden">
        <div className="h-full w-full origin-left bg-black/25 transition-[transform,opacity] duration-200 ease-out"
          style={{ transform: `scaleX(${warm?.ratio ?? 0})`, opacity: warm?.done ? 0 : 1 }} />
      </div>}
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
  </>
})

// 外框从底部裁切固定大小的缩略图和波形。高度降到零时同时收起边线和鼠标热区，内层继续保存解码结果。
function MediaTrack({ height = MEDIA_TRACK_FULL_HEIGHT, scrubHandlers, ...content }: Props) {
  const collapsed = height === 0
  return <div aria-label="原视频与音频波形轨" aria-hidden={collapsed || undefined} {...scrubHandlers} style={{ height }}
    className={collapsed ? 'pointer-events-none relative shrink-0 overflow-hidden border-0 bg-white'
      : 'relative shrink-0 touch-none cursor-ew-resize overflow-hidden border-y border-[#E5E5E5] bg-white'}>
    <MediaTrackContent {...content} collapsed={collapsed} />
  </div>
}

export default memo(MediaTrack)
