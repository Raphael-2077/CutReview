// 这个组件画时间刻度，鼠标和触摸拖动由刻度尺与原视频轨共用。下方两个阈值控制放大到什么程度才显示逐帧刻度和帧号。
import { useLayoutEffect, useRef } from 'react'
import { formatTime } from '../../utils/timecode'
import { majorStep, prepareCanvas, timeToX, xToTime, type TimelineView } from './geometry'
import type { PlayheadScrubHandlers } from './usePlayheadScrub'

const FRAME_TICKS_PX = 4
const FRAME_LABELS_PX = 12

interface Props {
  view: TimelineView
  duration: number
  fps: number
  pendingIn: number | null
  scrubHandlers: PlayheadScrubHandlers
}

// 缩放或平移后重画当前可见范围。长视频也只计算屏幕这一段的刻度。
export default function FrameRuler({ view, duration, fps, pendingIn, scrubHandlers }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !view.width) return
    const height = canvas.clientHeight
    const ctx = prepareCanvas(canvas, view.width, height)
    if (!ctx) return
    const { pixelsPerSecond, scrollLeftPx, width } = view
    const firstTime = scrollLeftPx / pixelsPerSecond
    const lastTime = xToTime(width, view, duration)
    const pxPerFrame = pixelsPerSecond / fps
    const major = majorStep(pixelsPerSecond)
    ctx.font = '10px "JetBrains Mono", Consolas, monospace'

    // 所有线条贴着底边向上生长。把线放在整数像素上，避免出现两条发虚的边缘。
    function tick(x: number, length: number, color: string) {
      if (!ctx) return
      ctx.fillStyle = color
      ctx.fillRect(Math.round(x), height - length, 1, length)
    }
    if (pxPerFrame >= FRAME_TICKS_PX) {
      for (let frame = Math.ceil(firstTime * fps); frame <= Math.floor(lastTime * fps); frame++) {
        const seconds = frame / fps
        const x = timeToX(seconds, view)
        // 小数帧率的整秒可能落在两帧之间，整秒附近只画后面那条较长的秒线。
        if (Math.abs(Math.round(seconds) - seconds) * pixelsPerSecond < 1) continue
        if (frame % 10 === 0 || frame % 15 === 0) tick(x, 12, '#B0B0B0')
        else if (frame % 5 === 0) tick(x, 9, '#C6C6C6')
        else tick(x, 5, '#DEDEDE')
        if (pxPerFrame >= FRAME_LABELS_PX && frame % 5 === 0 && Math.abs(Math.round(seconds) - seconds) * pixelsPerSecond > 30) {
          ctx.fillStyle = '#B0B0B0'
          ctx.fillText(String(frame) + 'f', x + 3, height - 13)
        }
      }
    } else {
      // 每个小刻度至少隔 5 像素。放到几小时的全景时，微刻度随主刻度一起变稀。
      const choices = [5 / fps, 10 / fps, 0.5, 1, 2, 5, major / 5].sort((a, b) => a - b)
      const minor = choices.find(step => step * pixelsPerSecond >= 5) ?? major
      for (let index = Math.ceil(firstTime / minor); index <= Math.floor(lastTime / minor); index++) {
        tick(timeToX(index * minor, view), 5, '#DEDEDE')
      }
      for (let index = Math.ceil(firstTime * 2 / major); index <= Math.floor(lastTime * 2 / major); index++) {
        tick(timeToX(index * major / 2, view), 9, '#C6C6C6')
      }
    }
    for (let index = Math.ceil(firstTime / major); index <= Math.floor(lastTime / major); index++) {
      const seconds = index * major
      const x = timeToX(seconds, view)
      tick(Math.min(width - 1, x), 16, '#969696')
      ctx.fillStyle = '#8C8C8C'
      if (x < width - 32) ctx.fillText(formatTime(seconds).split('.')[0], x + 4, 12)
    }
  }, [view, duration, fps])

  return <div {...scrubHandlers} aria-label="时间刻度尺" className="relative h-9 shrink-0 cursor-ew-resize touch-none overflow-hidden border-y border-[#E5E5E5] bg-white">
    <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" />
    {pendingIn !== null && <span className="pointer-events-none absolute inset-y-0 border-l border-dashed border-black/30 pl-1 pt-0.5 font-mono text-[9px] text-[#8C8C8C]"
      style={{ left: timeToX(pendingIn, view) }}>IN</span>}
  </div>
}
