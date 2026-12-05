// 这个文件把刻度、批注轨和原视频轨放在同一张时间轴卡片里。默认和最小卡片高度在 useTimelineResize.ts 调整。
// 下方 MAX_FRAME_WIDTH 控制放大到极限时每帧占多少像素，数值越大，每一帧在屏幕上越宽。
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Magnet, Minus, Plus } from 'lucide-react'
import { useReview } from '../../store/useReviewStore'
import { PALETTE } from '../../constants/palette'
import { TIMELINE_MIN_HEIGHT } from '../../hooks/useTimelineResize'
import { formatTime, frameAt } from '../../utils/timecode'
import FrameRuler from './FrameRuler'
import AnnotationLanes, { LANE_HEIGHT, type IntervalDraft } from './AnnotationLanes'
import MediaTrack, { MEDIA_TRACK_FULL_HEIGHT } from './MediaTrack'
import { timeToX, type TimelineView } from './geometry'
import { usePlayheadScrub } from './usePlayheadScrub'
import './timeline.css'

const MAX_FRAME_WIDTH = 26
// 收起原视频轨后，再留出一条完整批注轨需要 82 + 36 = 118 像素。
const MIN_ONE_LANE_HEIGHT = TIMELINE_MIN_HEIGHT + LANE_HEIGHT
const zoomButton = 'flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[#525252] transition-colors hover:bg-[#F5F5F5] hover:text-black'

// 切换视频或审片轮次时回到全片视图，同时终止上一条视频可能还在进行的鼠标拖动和缩略图读取。
export default function TimelineCard({ height }: { height: number }) {
  const review = useReview()
  return <Timeline key={JSON.stringify([review.mediaUrl, review.round.videoFile, review.round.roundNumber])} review={review} height={height} />
}

// 拖分割条时只改变各轨的可见高度，让当前的时间位置、放大倍数和解码好的波形继续保留。
function Timeline({ review, height }: { review: ReturnType<typeof useReview>; height: number }) {
  const { round, currentTime, pendingIn, selectedItemId, mediaFile, mediaProxy, isDemo, playing } = review
  const { fps, duration, items } = round
  const cardRef = useRef<HTMLElement>(null)
  const viewportRef = useRef<HTMLDivElement>(null)
  const lanesRef = useRef<HTMLDivElement>(null)
  const [view, setView] = useState<TimelineView>({ width: 0, pixelsPerSecond: 1, scrollLeftPx: 0 })
  const viewRef = useRef(view)
  const [snap, setSnap] = useState(true)
  const [draft, storeDraft] = useState<IntervalDraft | null>(null)

  // 缩小时先减少可见批注行数。只剩一行后，开始从下向上裁掉波形和缩略图。
  // 原视频轨上下各有 1 像素描边，放不下这两条边时整轨收起。最后才把剩下的一行批注收进刻度尺下方。
  const rawMediaHeight = Math.max(0, Math.min(MEDIA_TRACK_FULL_HEIGHT, height - MIN_ONE_LANE_HEIGHT))
  const mediaTrackHeight = rawMediaHeight >= 2 ? rawMediaHeight : 0
  const lanesHeight = Math.max(0, height - TIMELINE_MIN_HEIGHT - mediaTrackHeight)
  const lanesCollapsed = lanesHeight === 0
  const lanesScrollable = lanesHeight >= LANE_HEIGHT
  const showLanesBottomBorder = mediaTrackHeight === 0 && !lanesCollapsed

  // 鼠标与滚轮有时在同一次屏幕刷新内连续触发。先记住新视口，再通知 React 重画，避免后一个动作读到旧偏移。
  const changeView = useCallback((width: number, scale: number, scroll: number) => {
    if (duration <= 0 || width <= 0) return
    const fit = width / duration
    const pixelsPerSecond = Math.max(fit, Math.min(Math.max(fit, fps * MAX_FRAME_WIDTH), scale))
    const scrollLeftPx = Math.max(0, Math.min(Math.max(0, duration * pixelsPerSecond - width), scroll))
    const prev = viewRef.current
    if (width === prev.width && pixelsPerSecond === prev.pixelsPerSecond && scrollLeftPx === prev.scrollLeftPx) return
    const next = { width, pixelsPerSecond, scrollLeftPx }
    viewRef.current = next
    setView(next)
  }, [duration, fps])

  useLayoutEffect(() => {
    const element = viewportRef.current
    if (!element) return
    function measure() {
      if (!element) return
      const width = element.clientWidth
      const current = viewRef.current
      // 首次打开或原本就是全片视图时，新宽度仍完整容纳全片。已经放大时尽量保留原来的视点。
      const wasFit = !current.width || current.pixelsPerSecond * duration <= current.width + 1
      changeView(width, wasFit ? width / duration : current.pixelsPerSecond, current.scrollLeftPx)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [duration, changeView])

  const getView = useCallback(() => viewRef.current, [])
  const { scrubHandlers, scrubbing, snapTime } = usePlayheadScrub({
    getView, duration, items, pendingIn, snap, seek: review.seek, endScrub: review.endScrub
  })
  const panBy = useCallback((pixels: number) => {
    const current = viewRef.current
    changeView(current.width, current.pixelsPerSecond, current.scrollLeftPx + pixels)
  }, [changeView])
  const zoomAt = useCallback((scale: number, anchorX: number) => {
    const current = viewRef.current
    if (!current.width || !duration) return
    const fit = current.width / duration
    const nextScale = Math.max(fit, Math.min(Math.max(fit, fps * MAX_FRAME_WIDTH), scale))
    const anchorTime = (anchorX + current.scrollLeftPx) / current.pixelsPerSecond
    // 缩放后，同一时间点仍应在鼠标底下，所以倒推出新的滚动像素数。
    changeView(current.width, nextScale, anchorTime * nextScale - anchorX)
  }, [duration, fps, changeView])

  // 时间轴接管原生滚轮，Ctrl/Cmd 组合只拦截页面缩放，Shift 仅滚动堆叠的批注行。
  useEffect(() => {
    const card = cardRef.current
    if (!card) return
    function wheel(event: WheelEvent) {
      const element = viewportRef.current
      if (!element) return
      event.preventDefault()
      if (event.ctrlKey || event.metaKey) return
      const current = viewRef.current
      const deltaUnit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? current.width : 1
      const delta = (Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY) * deltaUnit
      if (event.altKey) {
        const x = Math.max(0, Math.min(current.width, event.clientX - element.getBoundingClientRect().left))
        zoomAt(current.pixelsPerSecond * Math.exp(-delta * 0.002), x)
      } else if (event.shiftKey) {
        if (lanesScrollable && lanesRef.current) lanesRef.current.scrollTop += delta
      } else panBy(delta)
    }
    card.addEventListener('wheel', wheel, { passive: false })
    return () => card.removeEventListener('wheel', wheel)
  }, [lanesScrollable, panBy, zoomAt])

  // 跳回参考帧或播放越过屏幕边缘时，让目标重新可见。用户手动平移去看别处时，保留他选的视口。
  const lastTime = useRef(currentTime)
  useEffect(() => {
    const old = lastTime.current
    lastTime.current = currentTime
    if (old === currentTime || draft || scrubbing) return
    const visible = viewRef.current
    const x = timeToX(currentTime, visible)
    if (x >= 0 && x <= visible.width) return
    const oldX = timeToX(old, visible)
    if (!playing || (oldX >= 0 && oldX <= visible.width)) panBy(x - visible.width * (playing ? 0.12 : 0.5))
  }, [currentTime, playing, draft, scrubbing, panBy])

  const setDraft = useCallback((next: IntervalDraft | null) => {
    storeDraft(old => old?.id === next?.id && old?.startTime === next?.startTime && old?.endTime === next?.endTime &&
      old?.snapTime === next?.snapTime ? old : next)
  }, [])
  const fit = duration > 0 && view.width > 0 ? view.width / duration : 1
  const maxZoom = Math.max(1, fps * MAX_FRAME_WIDTH / fit)
  const ratio = Math.max(1, view.pixelsPerSecond / fit)
  const position = maxZoom > 1 ? Math.log(ratio) / Math.log(maxZoom) : 0
  const playX = timeToX(currentTime, view)
  const focusX = playX >= 0 && playX <= view.width ? playX : view.width / 2
  const selected = items.find(item => item.id === selectedItemId)
  const bounds = draft?.id && draft.id === selectedItemId ? draft : selected
  const bandLeft = bounds ? timeToX(bounds.startTime, view) : 0
  const bandRight = bounds ? timeToX(bounds.endTime, view) : 0
  // 吸附线与播放头重合时，保留顶端黑色针帽，让虚线暂时代替实线。松手后自动恢复实线。
  const guideTime = snapTime ?? draft?.snapTime
  const guideX = guideTime == null ? null : timeToX(guideTime, view)
  const showGuide = guideX !== null && guideX >= 0 && guideX <= view.width
  const guideOnPlayhead = showGuide && Math.abs(guideX - playX) < 1

  return <section ref={cardRef} aria-label="时间轴" style={{ height }} className="flex shrink-0 flex-col overflow-hidden rounded-2xl border border-black/[0.08] bg-white shadow-[0_12px_32px_-4px_rgba(0,0,0,0.06),0_2px_6px_-1px_rgba(0,0,0,0.04)]">
    <div className="flex h-9 shrink-0 items-center justify-between gap-2 bg-white px-4">
      <div className="flex min-w-0 items-center whitespace-nowrap">
        <h2 className="text-[12px] font-semibold text-black">时间轴</h2>
        <span className="ml-3 truncate font-mono text-[11px] tabular-nums text-[#8C8C8C]">
          {formatTime(currentTime)} / {formatTime(duration)} · F {frameAt(currentTime, fps)} / {frameAt(duration, fps)} · {Number(ratio.toFixed(2))}×
        </span>
        <span className="ml-4 hidden text-[11px] text-[#B5B5B5] xl:inline">滚轮平移 · Shift+滚轮纵滚 · Alt+滚轮缩放</span>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <button type="button" onClick={() => setSnap(!snap)} aria-pressed={snap} title="吸附到播放头、区间边缘、参考帧或临时入点"
          className={'flex h-6 items-center gap-1 rounded-md px-2 text-[11px] font-medium transition-colors ' + (snap ? 'bg-black text-white' : 'bg-[#F5F5F5] text-[#8C8C8C]')}>
          <Magnet size={12} />磁吸
        </button>
        <button type="button" title="缩小时间轴" aria-label="缩小时间轴" className={zoomButton}
          onClick={() => zoomAt(view.pixelsPerSecond / 1.5, focusX)}><Minus size={14} /></button>
        <input type="range" min="0" max="1" step="0.001" value={position} aria-label="时间轴缩放" aria-valuetext={ratio.toFixed(1) + ' 倍'}
          className="timeline-zoom" title={'时间轴缩放 ' + ratio.toFixed(1) + '×'}
          onChange={event => zoomAt(fit * maxZoom ** Number(event.target.value), focusX)} />
        <button type="button" title="放大时间轴" aria-label="放大时间轴" className={zoomButton}
          onClick={() => zoomAt(view.pixelsPerSecond * 1.5, focusX)}><Plus size={14} /></button>
        <button type="button" className="h-6 rounded-md border border-[#E5E5E5] px-2 text-[11px] text-[#525252] transition-colors hover:bg-[#F5F5F5] hover:text-black"
          onClick={() => changeView(view.width, fit, 0)}>适应全片</button>
      </div>
    </div>
    {/* 8 像素底部留白与下方投影带、吸附线和播放头的 bottom-2 一致，三者都止于最后一轨的下沿。 */}
    <div ref={viewportRef} className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-white pb-2">
      <FrameRuler view={view} duration={duration} fps={fps} pendingIn={pendingIn} scrubHandlers={scrubHandlers} />
      <AnnotationLanes view={view} duration={duration} fps={fps} items={items} selectedItemId={selectedItemId} currentTime={currentTime}
        collapsed={lanesCollapsed} scrollable={lanesScrollable} bottomBorder={showLanesBottomBorder}
        snap={snap} draft={draft} scrollRef={lanesRef} getView={getView} panBy={panBy} setDraft={setDraft}
        selectItem={review.selectItem} createItem={review.createItem} updateItem={review.updateItem} />
      <MediaTrack height={mediaTrackHeight} view={view} fps={fps} duration={duration} aspect={round.videoWidth / round.videoHeight}
        mediaProxy={mediaProxy} mediaFile={mediaFile} isDemo={isDemo} scrubHandlers={scrubHandlers} />
      {selected && bounds && bandRight >= 0 && bandLeft <= view.width &&
        <div aria-hidden="true" className="pointer-events-none absolute bottom-2 top-0 z-[5]"
          style={{
            left: Math.max(0, bandLeft), width: Math.max(0, Math.min(view.width, bandRight) - Math.max(0, bandLeft)),
            backgroundColor: PALETTE[selected.color].overlay,
            borderLeft: bandLeft >= 0 ? '1.5px solid ' + PALETTE[selected.color].lineColor : undefined,
            borderRight: bandRight <= view.width ? '1.5px solid ' + PALETTE[selected.color].lineColor : undefined
          }} />}
      {showGuide && <div aria-hidden="true" className="pointer-events-none absolute bottom-2 top-0 z-20 border-l border-dashed border-black/60"
        style={{ left: Math.min(view.width - 1, guideX) }} />}
      {playX >= -0.5 && playX <= view.width + 0.5 && <div aria-hidden="true" className={'pointer-events-none absolute bottom-2 top-0 z-30 w-[1.5px] ' + (guideOnPlayhead ? '' : 'bg-black')}
        style={{ left: Math.max(0, Math.min(view.width - 1.5, playX)) }}>
        <div className="absolute left-1/2 top-0 h-[10px] w-[11px] -translate-x-1/2 bg-black"
          style={{ clipPath: 'polygon(0 0,100% 0,100% 50%,50% 100%,0 50%)' }} />
      </div>}
    </div>
  </section>
}
