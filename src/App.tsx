// 这个文件安排预览、工单和时间轴的位置。要调整时间轴的默认高度或拖动范围，改 useTimelineResize.ts 顶部的常量。
import { useEffect, useRef } from 'react'
import { ReviewContext, useWorkbench, useReview } from './store/useReviewStore'
import { blockKeyboardZoom, useKeyboardShortcuts } from './hooks/useKeyboardShortcuts'
import { useTimelineResize } from './hooks/useTimelineResize'
import EmptyWorkspaceState from './components/EmptyWorkspaceState'
import TopBar from './components/TopBar'
import VideoViewport from './components/VideoViewport'
import TransportPill from './components/TransportPill'
import WorkOrderPanel from './components/WorkOrderPanel'
import ToastContainer from './components/ToastContainer'
import TimelineCard from './components/timeline/TimelineCard'

// 打开视频或进入演示后启用审片快捷键，载入和保存期间暂时锁住编辑区。
function Workbench() {
  useKeyboardShortcuts()
  const { busy, round, mediaUrl } = useReview()
  // 高度由工作台保存。换片或切换轮次时，下方轨道会重新加载，分割条仍停在原位。
  const mainRef = useRef<HTMLElement>(null)
  const { height, minHeight, maxHeight, resizing, separatorProps } = useTimelineResize(mainRef, busy)
  useEffect(() => {
    if (mainRef.current) mainRef.current.inert = busy
  }, [busy])

  return (
    <main aria-label="视频审片工作台" aria-busy={busy} ref={mainRef}
      className="flex h-screen w-screen select-none flex-col overflow-hidden bg-[#F5F5F5] p-4">
      <div className="flex min-h-0 flex-1 gap-4">
        <section aria-label="视频预览与标注" className="flex min-w-0 flex-1 flex-col">
          <TopBar />
          <VideoViewport key={mediaUrl ?? 'demo'} />
          <TransportPill />
        </section>
        <WorkOrderPanel />
      </div>
      {/* 槽位占原来的 14 像素间距。可拖区域向下盖住卡片顶边 4 像素，抓手和细线仍在槽位正中。 */}
      <div className="relative z-20 h-3.5 shrink-0">
        <div {...separatorProps} role="separator" aria-orientation="horizontal" aria-label="调节时间轴高度"
          aria-valuemin={minHeight} aria-valuemax={maxHeight} aria-valuenow={Math.round(height)} tabIndex={0}
          title="上下拖动调节时间轴高度 · 双击切换极简/默认"
          className="group absolute inset-x-0 -bottom-[4px] top-[2px] flex cursor-row-resize touch-none items-center justify-center focus-visible:outline-none">
          <span aria-hidden="true" className={'pointer-events-none absolute inset-x-4 top-[5px] h-px transition-opacity duration-150 ' +
            (resizing ? 'bg-black/25 opacity-100' : 'bg-black/[0.12] opacity-0 group-hover:opacity-100 group-focus-visible:bg-black/20 group-focus-visible:opacity-100')} />
          <span aria-hidden="true" className={'pointer-events-none relative h-[3px] -translate-y-[3px] rounded-full transition-all duration-150 group-focus-visible:w-16 group-focus-visible:bg-black group-focus-visible:ring-2 group-focus-visible:ring-black/25 group-focus-visible:ring-offset-2 ' +
            (resizing ? 'w-16 bg-black' : 'w-10 bg-black/[0.14] group-hover:w-14 group-hover:bg-black/45')} />
        </div>
      </div>
      <TimelineCard height={height} key={(mediaUrl ?? 'demo') + round.roundNumber} />
    </main>
  )
}

export default function App() {
  const state = useWorkbench()
  // 从引导页起就拦截整页缩放。先在窗口捕获事件，即使菜单或输入框接管按键，也能保持页面比例。
  useEffect(() => {
    function blockWheelZoom(event: WheelEvent) {
      if (event.ctrlKey || event.metaKey) event.preventDefault()
    }
    window.addEventListener('wheel', blockWheelZoom, { passive: false, capture: true })
    window.addEventListener('keydown', blockKeyboardZoom, true)
    return () => {
      window.removeEventListener('wheel', blockWheelZoom, true)
      window.removeEventListener('keydown', blockKeyboardZoom, true)
    }
  }, [])
  return <>
    {state.round ? <ReviewContext.Provider value={{ ...state, round: state.round }}><Workbench /></ReviewContext.Provider> :
      <EmptyWorkspaceState lastName={state.lastName} supported={typeof window.showDirectoryPicker === 'function'}
        busy={state.busy} onPick={state.pickWorkspace} onRestore={state.restoreWorkspace} onDemo={state.startDemo} />}
    <ToastContainer message={state.message} />
  </>
}
