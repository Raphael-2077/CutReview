// 刻度尺和原视频轨共用这里的拖动手势。慢移时帮助对齐，快移时直接预览鼠标指向的时间。
// 下方可调拖动速度与停顿时间，双向磁吸的像素距离统一在 geometry.ts 调整。
import { useMemo, useRef, useState, type PointerEvent } from 'react'
import type { ReviewItem } from '../../types/review'
import { SNAP_PIXELS, snapEdge, xToTime, type TimelineView } from './geometry'

const PLAYHEAD_SNAP_MAX_SPEED = 280 // 单位是像素/秒。调高后，移动得更快也能吸附；调低则更容易滑过目标。
const PAUSE_MS = 80 // 两次移动相隔超过这个毫秒数，就逐渐忘掉停顿前的速度。调小后更快恢复精细定位。

interface Options {
  getView: () => TimelineView
  duration: number
  items: ReviewItem[]
  pendingIn: number | null
  snap: boolean
  seek: (time: number, options: { scrubbing: boolean, fast: boolean }) => void
  endScrub: (time: number) => void
}

interface Gesture {
  pointerId: number
  lastX: number
  lastStamp: number
  speed: number
  finalTime: number
}

// 只认本次按下的鼠标或手指。播放头更新时复用同一组事件回调，底部缩略图不用跟着每次移动重画。
export function usePlayheadScrub({ getView, duration, items, pendingIn, snap, seek, endScrub }: Options) {
  const active = useRef<Gesture | null>(null)
  const [scrubbing, setScrubbing] = useState(false)
  const [snapTime, setSnapTime] = useState<number | null>(null)
  const targets = useMemo(() => {
    const times = [0, duration]
    for (const item of items) {
      times.push(item.startTime, item.endTime)
      for (const frame of item.frames) times.push(frame.time)
    }
    if (pendingIn !== null) times.push(pendingIn)
    return times
  }, [duration, items, pendingIn])

  const scrubHandlers = useMemo(() => {
    // 使用最新的缩放和平移位置把鼠标横坐标换成秒。快速移动时跳过吸附，低速时只选择最近的一个目标。
    function locate(event: PointerEvent<HTMLDivElement>, gesture: Gesture) {
      const view = getView()
      const localX = event.clientX - event.currentTarget.getBoundingClientRect().left
      const raw = xToTime(Math.min(view.width, Math.max(0, localX)), view, duration)
      const fast = gesture.speed > PLAYHEAD_SNAP_MAX_SPEED
      const hit = snap && !fast
        ? snapEdge([raw], targets, SNAP_PIXELS / view.pixelsPerSecond, -raw, duration - raw).time
        : null
      gesture.finalTime = hit ?? raw
      return { hit, fast }
    }

    // 取过去速度的 65% 和本次速度的 35%，滤掉手指轻微的抖动。停顿越久，过去的快拖对下一次移动影响越小。
    function measureSpeed(event: PointerEvent<HTMLDivElement>, gesture: Gesture) {
      const dtMs = Math.max(1, event.timeStamp - gesture.lastStamp)
      const instant = Math.abs(event.clientX - gesture.lastX) / (dtMs / 1000)
      if (dtMs > PAUSE_MS) gesture.speed *= Math.exp(-dtMs / PAUSE_MS)
      gesture.speed = gesture.speed * 0.65 + instant * 0.35
      gesture.lastStamp = event.timeStamp
      gesture.lastX = event.clientX
    }

    // 正常松手时检查鼠标最后的位置。系统取消或失去指针捕获时，事件坐标可能无效，直接锁定上次显示的目标帧。
    function finish(event: PointerEvent<HTMLDivElement>) {
      const gesture = active.current
      if (gesture?.pointerId !== event.pointerId) return
      if (event.type === 'pointerup' && event.clientX !== gesture.lastX) {
        measureSpeed(event, gesture)
        locate(event, gesture)
      }
      active.current = null
      setScrubbing(false)
      setSnapTime(null)
      endScrub(gesture.finalTime)
    }

    return {
      onPointerDown(event: PointerEvent<HTMLDivElement>) {
        if (event.button !== 0 || active.current || !getView().width) return
        event.currentTarget.setPointerCapture(event.pointerId)
        const gesture = { pointerId: event.pointerId, lastX: event.clientX, lastStamp: event.timeStamp, speed: 0, finalTime: 0 }
        active.current = gesture
        setScrubbing(true)
        const { hit, fast } = locate(event, gesture)
        setSnapTime(hit)
        seek(gesture.finalTime, { scrubbing: true, fast })
      },
      onPointerMove(event: PointerEvent<HTMLDivElement>) {
        const gesture = active.current
        if (gesture?.pointerId !== event.pointerId) return
        measureSpeed(event, gesture)
        const { hit, fast } = locate(event, gesture)
        setSnapTime(hit)
        seek(gesture.finalTime, { scrubbing: true, fast })
      },
      onPointerUp: finish,
      onPointerCancel: finish,
      onLostPointerCapture: finish
    }
  }, [getView, duration, targets, snap, seek, endScrub])

  return { scrubHandlers, scrubbing, snapTime }
}

export type PlayheadScrubHandlers = ReturnType<typeof usePlayheadScrub>['scrubHandlers']
