// 这里负责首次打开工具时的目录授权页。三个步骤和按钮文字都在本文件里调整。
import { ArrowRight, Clapperboard, FolderOpen, History, Loader2, Play } from 'lucide-react'
import { useEffect } from 'react'
import { prepareDemoPoster } from '../utils/demoGenerator'

interface Props {
  lastName: string | null
  supported: boolean
  busy: boolean
  onPick: () => void
  onRestore: () => void
  onDemo: () => void
}

const secondaryButton = 'flex h-10 w-full items-center justify-center gap-2 rounded-xl border border-[#E5E5E5] bg-white text-[13px] font-medium text-black transition-all hover:border-[#D4D4D4] hover:bg-[#F5F5F5] active:scale-[0.98] disabled:opacity-35'

// 只有浏览器记住目录时才显示恢复入口。用户点击后才会申请本地文件的读写权限。
export default function EmptyWorkspaceState({ lastName, supported, busy, onPick, onRestore, onDemo }: Props) {
  // 引导页显示后，利用空闲时间把演示首帧预绘好；用户先打开本地项目时取消尚未执行的任务。
  useEffect(() => {
    if (typeof requestIdleCallback === 'function') {
      const task = requestIdleCallback(prepareDemoPoster, { timeout: 300 })
      return () => cancelIdleCallback(task)
    }
    const task = window.setTimeout(prepareDemoPoster, 0)
    return () => window.clearTimeout(task)
  }, [])
  const restore = Boolean(lastName && supported)
  const PrimaryIcon = busy ? Loader2 : restore ? History : FolderOpen
  return (
    <main className="flex h-screen w-full items-center justify-center bg-[#F5F5F5]">
      <section aria-labelledby="welcome-title" className="w-[460px] max-w-[92vw] rounded-2xl border border-black/[0.08] bg-white p-8 text-center shadow-[0_16px_40px_-8px_rgba(0,0,0,0.08)]">
        <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-black text-white">
          <Clapperboard aria-hidden="true" size={26} strokeWidth={1.75} />
        </div>
        <h1 id="welcome-title" className="text-[20px] font-bold tracking-[-0.02em] text-black">CUTREVIEW</h1>
        <p className="mt-1.5 text-[13px] text-[#8C8C8C]">面向 Codex 视频剪辑工作流的本地轻量级审片台</p>
        <ol aria-label="审片步骤" className="mt-5 flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-[11px] text-[#8C8C8C]">
          <li>1. 授权目录</li>
          <li className="flex items-center gap-2"><ArrowRight size={11} aria-hidden="true" />2. 区间与画框标注</li>
          <li className="flex items-center gap-2"><ArrowRight size={11} aria-hidden="true" />3. 落盘并复制 Prompt</li>
        </ol>
        <div className="mt-7 space-y-2.5">
          {supported ? (
            <button type="button" disabled={busy} onClick={restore ? onRestore : onPick} className="flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-black px-3 text-[13px] font-medium text-white transition-all hover:bg-[#1F1F1F] active:scale-[0.98] disabled:opacity-35">
              <PrimaryIcon className={busy ? 'shrink-0 animate-spin' : 'shrink-0'} size={16} />
              <span className="truncate">{busy ? '正在打开项目…' : restore ? `恢复上次项目：${lastName}` : '授权本地项目目录'}</span>
            </button>
          ) : (
            <p className="rounded-xl bg-[#F5F5F5] px-4 py-3 text-[12px] leading-relaxed text-[#525252]">当前浏览器无法直接写入本地目录。请使用 Chrome 或 Edge 打开项目，也可以在下方体验演示模式。</p>
          )}
          {restore && <button type="button" disabled={busy} onClick={onPick} className={secondaryButton}><FolderOpen size={15} />选择其他项目目录</button>}
          <button type="button" disabled={busy} onClick={onDemo} className={secondaryButton}><Play size={14} />进入演示模式（无需授权目录）</button>
        </div>
      </section>
    </main>
  )
}
