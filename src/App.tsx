// 整个工作台分为预览、工单和时间轴。首次打开显示授权页，点击演示可直接体验相同的编辑功能。
import { useEffect } from 'react'
import { ReviewContext, useWorkbench, useReview } from './store/useReviewStore'
import { blockKeyboardZoom, useKeyboardShortcuts } from './hooks/useKeyboardShortcuts'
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
  return (
    <main aria-label="视频审片工作台" aria-busy={busy} ref={node => { if (node) node.inert = busy }}
      className="flex h-screen w-screen select-none flex-col gap-3.5 overflow-hidden bg-[#F5F5F5] p-4">
      <div className="flex min-h-0 flex-1 gap-4">
        <section aria-label="视频预览与标注" className="flex min-w-0 flex-1 flex-col">
          <TopBar />
          <VideoViewport key={mediaUrl ?? 'demo'} />
          <TransportPill />
        </section>
        <WorkOrderPanel />
      </div>
      <TimelineCard key={(mediaUrl ?? 'demo') + round.roundNumber} />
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
