// 这个组件把修改区间放到批注轨上。拖中段能移动，拖两端能改长度，在空白处拖动会新建。
// 下方可调轨道高度和边缘滚动速度；吸附距离与游标共用，在 geometry.ts 中按屏幕像素调整。
import { useEffect, useMemo, useRef, type PointerEvent, type RefObject } from 'react'
import { Camera } from 'lucide-react'
import { PALETTE } from '../../constants/palette'
import type { ReviewItem } from '../../types/review'
import { layoutLanes } from '../../utils/laneLayout'
import { majorStep, SNAP_PIXELS, snapEdge, timeToX, xToTime, type TimelineView } from './geometry'

export const LANE_HEIGHT = 36 // 每行占用的像素数，调大后区间之间更疏，时间轴也需要更高才能显示完整的一行。
const EDGE_ZONE = 0.1        // 画面左右各有 10% 的位置可以触发自动滚动。
const EDGE_SPEED = 650       // 把鼠标放到最边缘时，每秒最多横移的像素数。
const DRAG_THRESHOLD = 3     // 忽略单击时手指轻微的抖动。

export interface IntervalDraft {
  id: string | null
  startTime: number
  endTime: number
  snapTime: number | null
}

type Gesture = {
  pointerId: number
  kind: 'create' | 'move' | 'start' | 'end'
  item?: ReviewItem
  originTime: number
  originX: number
  clientX: number
  moved: boolean
}

interface Props {
  view: TimelineView
  duration: number
  fps: number
  items: ReviewItem[]
  currentTime: number
  selectedItemId: string | null
  snap: boolean
  draft: IntervalDraft | null
  scrollRef: RefObject<HTMLDivElement>
  collapsed?: boolean
  scrollable?: boolean
  bottomBorder?: boolean
  getView: () => TimelineView
  panBy: (pixels: number) => void
  setDraft: (draft: IntervalDraft | null) => void
  selectItem: (id: string | null) => void
  createItem: (startTime: number, endTime: number, focus?: boolean) => void
  updateItem: (id: string, patch: Partial<ReviewItem>) => void
}

// 每次鼠标移动或画布横滚，都用同一个起点重新算区间，避免连续四舍五入后越拖越偏。
function calculateDraft(gesture: Gesture, time: number, view: TimelineView, props: Props): IntervalDraft {
  const { fps, duration, items, snap, currentTime } = props
  const { item, originTime, kind } = gesture
  const targets = snap ? [0, duration, currentTime, ...items.filter(other => other.id !== item?.id).flatMap(other => [other.startTime, other.endTime])] : []
  const radius = SNAP_PIXELS / view.pixelsPerSecond
  const step = Math.min(duration, 1 / fps)
  const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n))
  const rounded = clamp(Math.round(time * fps) / fps, 0, duration)
  let startTime = item?.startTime ?? originTime
  let endTime = item?.endTime ?? originTime
  let snapTime: number | null

  if (kind === 'move') {
    const raw = clamp(time - originTime, -startTime, duration - endTime)
    const left = startTime + raw
    const right = endTime + raw
    // 先按屏幕上的真实距离判断 8 像素磁吸，再决定是否对齐到帧。
    // 如果先四舍五入，放大到每帧 26 像素时会出现鼠标离目标十几像素也显示吸附线的情况。
    const match = snapEdge([left, right], targets, radius, -left, duration - right)
    const delta = match.time !== null ? raw + match.shift : clamp(Math.round(raw * fps) / fps, -startTime, duration - endTime)
    startTime += delta
    endTime += delta
    snapTime = match.time
  } else if (kind === 'start' || kind === 'end') {
    const left = kind === 'start'
    const minimum = left ? 0 : Math.min(duration, startTime + step)
    const maximum = left ? Math.max(0, endTime - step) : duration
    // 热区有 6 像素宽，抓住其内侧也应保持原来的握住位置，避免刚动鼠标时边界突然跳几像素。
    const boundary = left ? startTime : endTime
    const raw = clamp(boundary + time - originTime, minimum, maximum)
    const match = snapEdge([raw], targets, radius, minimum - raw, maximum - raw)
    const edge = match.time ?? clamp(Math.round(raw * fps) / fps, minimum, maximum)
    if (left) startTime = edge
    else endTime = edge
    snapTime = match.time
  } else {
    const anchor = clamp(Math.round(originTime * fps) / fps, 0, duration)
    const start = snapEdge([originTime], targets, radius, -originTime, duration - originTime).time ?? anchor
    const match = snapEdge([time], targets, radius, -time, duration - time)
    const end = match.time ?? rounded
    startTime = Math.min(start, end)
    endTime = Math.max(start, end)
    if (endTime - startTime < step) {
      endTime = Math.min(duration, startTime + step)
      startTime = Math.max(0, endTime - step)
    }
    snapTime = match.time === startTime || match.time === endTime ? match.time : null
  }
  return { id: item?.id ?? null, startTime, endTime, snapTime }
}

const previewId = '__timeline_new_item__'

// 拖动过程中的区间仅在画面中预览；松手时才写回工单，使一次拖拽只占一个撤销步骤。
export default function AnnotationLanes(props: Props) {
  const { view, items, selectedItemId, draft, scrollRef, collapsed = false, scrollable = true, bottomBorder = false } = props
  const gestureRef = useRef<Gesture | null>(null)
  const rafRef = useRef(0)
  const propsRef = useRef(props)
  propsRef.current = props
  useEffect(() => () => { cancelAnimationFrame(rafRef.current) }, [])

  // 收到纯刻度尺高度时，把整片批注区移出键盘操作范围，按 Tab 会跳过藏起来的按钮。拉回后恢复。
  useEffect(() => {
    if (scrollRef.current) scrollRef.current.inert = collapsed
  }, [scrollRef, collapsed])

  const layout = useMemo(() => {
    if (!draft) return layoutLanes(items)
    if (draft.id) return layoutLanes(items.map(item => item.id === draft.id
      ? { ...item, startTime: draft.startTime, endTime: draft.endTime } : item))
    const preview: ReviewItem = {
      id: previewId, color: 'blue', startTime: draft.startTime, endTime: draft.endTime,
      createdAt: Number.MAX_SAFE_INTEGER, frames: [], tags: [], requirement: '新建修改区间'
    }
    return layoutLanes([...items, preview])
  }, [items, draft])
  const laneCount = layout.reduce((count, entry) => Math.max(count, entry.lane + 1), 3)
  const gridWidth = majorStep(view.pixelsPerSecond) * view.pixelsPerSecond

  // 读取最新的视口偏移，而不是只认鼠标移动量；按住鼠标同时滚轮横移也会延长区间。
  function readDrag() {
    const current = propsRef.current
    const gesture = gestureRef.current
    const element = current.scrollRef.current
    if (!gesture || !element) return null
    const visible = current.getView()
    const localX = gesture.clientX - element.getBoundingClientRect().left
    const time = xToTime(localX, visible, current.duration)
    if (Math.abs(gesture.clientX - gesture.originX) >= DRAG_THRESHOLD || Math.abs(time - gesture.originTime) * visible.pixelsPerSecond >= DRAG_THRESHOLD) {
      gesture.moved = true
    }
    return gesture.moved ? calculateDraft(gesture, time, visible, current) : null
  }

  // 捕获鼠标后在每次刷新画面时检查边缘。用两次刷新的时间差计算滚动量，快慢屏的滚动速度一致。
  function startDrag(event: PointerEvent<HTMLDivElement>) {
    if (gestureRef.current || event.button !== 0 || !view.width) return
    const target = event.target as HTMLElement
    const id = target.closest<HTMLElement>('[data-interval]')?.dataset.interval
    const item = items.find(entry => entry.id === id)
    const edge = target.closest<HTMLElement>('[data-edge]')?.dataset.edge
    const kind = !item ? 'create' : edge === 'start' || edge === 'end' ? edge : 'move'
    if (item) props.selectItem(item.id)
    event.preventDefault()
    // 点击时间轴意味着回到审片操作，退出之前正在编辑的右侧输入框。
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    event.currentTarget.setPointerCapture(event.pointerId)
    gestureRef.current = {
      pointerId: event.pointerId, kind, item, moved: false,
      originX: event.clientX, clientX: event.clientX,
      originTime: xToTime(event.clientX - event.currentTarget.getBoundingClientRect().left, view, props.duration)
    }
    let previous = performance.now()
    function followPointer(now: number) {
      const current = propsRef.current
      const mouse = gestureRef.current
      const element = current.scrollRef.current
      if (!mouse || !element) return
      if (mouse.moved) {
        const bounds = element.getBoundingClientRect()
        const zone = bounds.width * EDGE_ZONE
        const left = Math.min(1, Math.max(0, (bounds.left + zone - mouse.clientX) / zone))
        const right = Math.min(1, Math.max(0, (mouse.clientX - bounds.right + zone) / zone))
        if (left || right) current.panBy((right - left) * EDGE_SPEED * Math.min(50, now - previous) / 1000)
      }
      previous = now
      current.setDraft(readDrag())
      rafRef.current = requestAnimationFrame(followPointer)
    }
    rafRef.current = requestAnimationFrame(followPointer)
  }

  // 只有正常松开才写入修改。切到其他窗口、触控被系统中断时，丢弃未完成的预览。
  function endDrag(event: PointerEvent<HTMLDivElement>, commit: boolean) {
    const gesture = gestureRef.current
    if (!gesture || gesture.pointerId !== event.pointerId) return
    cancelAnimationFrame(rafRef.current)
    gesture.clientX = event.clientX
    const result = commit ? readDrag() : null
    gestureRef.current = null
    props.setDraft(null)
    if (result && gesture.item) {
      if (gesture.item.startTime !== result.startTime || gesture.item.endTime !== result.endTime) {
        props.updateItem(gesture.item.id, { startTime: result.startTime, endTime: result.endTime })
      }
    } else if (result) props.createItem(result.startTime, result.endTime, true)
    else if (commit && !gesture.item) props.selectItem(null)
  }

  // 放得下一整行时才显示滚动条。原视频轨完全收起后，仍可见的批注区自己补上底边。
  return <div ref={scrollRef} aria-label="批注轨" aria-hidden={collapsed || undefined}
    className={'relative min-h-0 flex-1 touch-none overflow-x-hidden bg-white ' +
      (scrollable && !collapsed ? 'overflow-y-auto' : 'overflow-y-hidden') +
      (collapsed ? ' pointer-events-none' : '') +
      (bottomBorder ? ' border-b border-[#E5E5E5]' : '')}
    onPointerDown={startDrag}
    onPointerMove={event => {
      const gesture = gestureRef.current
      if (!gesture || gesture.pointerId !== event.pointerId) return
      gesture.clientX = event.clientX
      props.setDraft(readDrag())
    }}
    onPointerUp={event => endDrag(event, true)}
    onLostPointerCapture={event => endDrag(event, false)}>
    <div className="relative min-h-full" style={{
      height: laneCount * LANE_HEIGHT,
      backgroundImage: `linear-gradient(to bottom, transparent ${LANE_HEIGHT - 1}px, #F2F2F2 ${LANE_HEIGHT - 1}px), linear-gradient(to right, rgba(0,0,0,0.03) 1px, transparent 1px)`,
      backgroundSize: `100% ${LANE_HEIGHT}px, ${gridWidth}px 100%`,
      backgroundPosition: '0 0, ' + (-view.scrollLeftPx % gridWidth) + 'px 0'
    }}>
      {layout.map(({ item, lane, number }) => {
        const left = timeToX(item.startTime, view)
        const right = timeToX(item.endTime, view)
        if (right < 0 || left > view.width) return null
        const preview = item.id === previewId
        const selected = item.id === selectedItemId
        const palette = PALETTE[item.color]
        // 只摆放能看到的部分。即使放大数小时的区间，浏览器也无需绘制数百万像素宽的块。
        const visibleLeft = Math.max(-8, left)
        const visibleRight = Math.min(view.width + 8, right)
        const summary = item.requirement || item.tags.join(' · ') || '未填写修改说明'
        return <button type="button" key={item.id} data-interval={item.id}
          aria-label={'修改项 #' + number + ' ' + summary}
          onClick={event => { if (event.detail === 0 && !preview) props.selectItem(item.id) }}
          className={'group absolute z-10 h-[26px] cursor-grab overflow-hidden rounded-lg border text-left transition-shadow active:cursor-grabbing ' + (selected ? 'shadow-[0_2px_8px_rgba(0,0,0,0.12)]' : '')}
          style={{
            left: visibleLeft, top: lane * LANE_HEIGHT + 5, width: Math.max(1, visibleRight - visibleLeft),
            backgroundColor: selected ? palette.hex : palette.fill, color: selected ? palette.text : '#000',
            borderColor: selected ? palette.border : palette.idleBorder, opacity: preview ? 0.75 : 1
          }}>
          <span className="flex h-full w-full items-center gap-1.5 overflow-hidden px-2">
            <span className="shrink-0 font-mono text-[10px] font-bold">#{number}</span>
            <span className="truncate text-[11px] font-medium">{summary}</span>
            {item.frames.length > 0 && <span className="ml-auto flex shrink-0 items-center gap-0.5 font-mono text-[10px] opacity-80">
              <Camera size={11} />{item.frames.length}</span>}
          </span>
          {item.frames.filter(frame => frame.time >= item.startTime && frame.time <= item.endTime).map(frame =>
            <span key={frame.id} className="pointer-events-none absolute bottom-px h-1 w-1 -translate-x-1/2 rounded-full bg-current"
              style={{ left: timeToX(frame.time, view) - visibleLeft }} />)}
          {(['start', 'end'] as const).map(edge => (edge === 'start' ? left >= -1 : right <= view.width + 1) &&
            <span key={edge} data-edge={edge} className={'absolute inset-y-0 flex w-[6px] cursor-ew-resize items-center justify-center ' + (edge === 'start' ? 'left-0' : 'right-0')}>
              <span className={'pointer-events-none h-3 w-0.5 rounded-full bg-current transition-opacity ' + (selected ? 'opacity-40' : 'opacity-0 group-hover:opacity-40')} />
            </span>)}
        </button>
      })}
    </div>
  </div>
}
