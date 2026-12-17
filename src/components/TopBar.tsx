// 视频上方的项目栏在这里切换目录、视频、轮次和帧率，也能填写或清空下次打开时使用的模板名。
// 可选帧率在 constants/presets.ts 中调整。
import { useEffect, useId, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Check, ChevronDown, FolderOpen, Plus } from 'lucide-react'
import { FPS_PRESETS } from '../constants/presets'
import { useReview } from '../store/useReviewStore'

interface MenuOption {
  key: string
  label: string
  active?: boolean
  extra?: boolean
  run: () => void
}

interface MenuProps {
  label: string
  title: string
  trigger: ReactNode
  triggerClass: string
  options: MenuOption[]
  disabled: boolean
  alignLeft?: boolean
}

// 三种菜单共用相同的操作。打开时光标落在当前值上，可用上下键选项、回车确认、Esc 收起。
function ProjectMenu({ label, title, trigger, triggerClass, options, disabled, alignLeft }: MenuProps) {
  const [open, setOpen] = useState(false)
  const menuId = useId()
  const container = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const menu = list.current
    const first = menu?.querySelector<HTMLButtonElement>('[aria-checked="true"]') ?? menu?.querySelector('button')
    first?.focus()
    function closeOutside(event: Event) {
      if (event.target instanceof Node && !container.current?.contains(event.target)) setOpen(false)
    }
    document.addEventListener('pointerdown', closeOutside)
    document.addEventListener('focusin', closeOutside)
    return () => {
      document.removeEventListener('pointerdown', closeOutside)
      document.removeEventListener('focusin', closeOutside)
    }
  }, [open])

  function close() {
    setOpen(false)
    button.current?.focus()
  }

  return (
    <div ref={container} className={`relative min-w-0 ${alignLeft ? 'shrink' : 'shrink-0'}`}>
      <button type="button" ref={button} disabled={disabled} title={title} aria-label={label} aria-expanded={open} aria-haspopup="menu" aria-controls={open ? menuId : undefined}
        className={triggerClass} onClick={() => setOpen(!open)}
        onKeyDown={event => {
          if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
            event.preventDefault()
            event.stopPropagation()
            setOpen(true)
          }
        }}>
        {trigger}
        <ChevronDown size={12} className="shrink-0 text-[#8C8C8C]" aria-hidden="true" />
      </button>
      {open && (
        <div ref={list} id={menuId} role="menu" aria-label={label}
          className={`absolute top-full z-50 mt-1 max-h-64 max-w-[min(380px,80vw)] overflow-y-auto rounded-xl border border-black/[0.08] bg-white py-1 shadow-[0_6px_20px_-2px_rgba(0,0,0,0.07),0_1px_3px_rgba(0,0,0,0.04)] ${alignLeft ? 'left-0 min-w-[200px]' : 'right-0 min-w-[115px]'}`}
          onKeyDown={event => {
            // 菜单里的空格是选取操作；避免它传到工作台并开始播放视频。
            event.stopPropagation()
            if (event.key === 'Escape') { event.preventDefault(); close(); return }
            const buttons = Array.from(list.current?.querySelectorAll('button') ?? [])
            const current = buttons.indexOf(document.activeElement as HTMLButtonElement)
            const next = { ArrowDown: current + 1, ArrowUp: current - 1, Home: 0, End: buttons.length - 1 }[event.key]
            if (next !== undefined && buttons.length) {
              event.preventDefault()
              buttons[(next + buttons.length) % buttons.length].focus()
            }
          }}>
          {options.map(option => (
            <button type="button" key={option.key} role={option.extra ? 'menuitem' : 'menuitemradio'} aria-checked={option.extra ? undefined : !!option.active}
              className={`flex w-full items-center gap-2 px-3 py-2 text-left text-[12px] hover:bg-[#F5F5F5] focus-visible:bg-[#F5F5F5] ${option.extra ? 'border-t border-[#EFEFEF]' : ''}`}
              onClick={() => { close(); option.run() }}>
              {option.extra && <Plus size={13} className="shrink-0" />}
              <span className="flex-1 truncate" title={option.label}>{option.label}</span>
              {option.active && <Check size={13} className="shrink-0" />}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

// 点击名称或“设置模板名”后可直接输入。回车或移开焦点会记住当前内容，包括空白，按 Esc 则取消。
function TemplateName({ name, disabled, save }: { name: string; disabled: boolean; save: (name: string) => void }) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(name)
  const cancelled = useRef(false)
  if (!editing) {
    return (
      <button type="button" disabled={disabled} aria-label="编辑模板名" title={`编辑模板名：${name || '未设置'}`}
        className="h-7 max-w-[125px] truncate rounded-full px-2.5 text-[11px] text-[#8C8C8C] transition-colors hover:bg-black/[0.04] hover:text-black"
        onClick={() => { setDraft(name); cancelled.current = false; setEditing(true) }}>{name || '设置模板名'}</button>
    )
  }
  return (
    <input autoFocus aria-label="模板名" value={draft} disabled={disabled} onFocus={event => event.target.select()}
      className="h-7 w-[105px] rounded-full border border-black bg-white px-2.5 text-[11px] outline-none"
      onChange={event => setDraft(event.target.value)}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) return
        if (event.key === 'Enter' || event.key === 'Escape') {
          event.stopPropagation()
          event.preventDefault()
          cancelled.current = event.key === 'Escape'
          event.currentTarget.blur()
        }
      }}
      onBlur={() => { setEditing(false); if (!cancelled.current) save(draft) }} />
  )
}

// 显示当前工作台绑定的实际文件与轮次。轮次菜单底部可以保留旧工单，再新开一轮审片。
export default function TopBar() {
  const { round, workspaceName, videos, rounds, pickWorkspace, switchVideo, switchRound, newRound, changeFps, changeTemplate, busy, isDemo, saveState } = useReview()
  const locked = busy || saveState === 'saving'
  const project = isDemo ? '演示项目' : workspaceName
  const roundOptions: MenuOption[] = [...rounds].sort((a, b) => b - a).map(number => ({
    key: String(number), label: `Round ${number}`, active: number === round.roundNumber, run: () => switchRound(number),
  }))
  roundOptions.push({
    key: 'new', extra: true, label: `开启新一轮 (Round ${Math.max(round.roundNumber, ...rounds) + 1})`, run: newRound,
  })
  const fileOptions = (videos.length ? videos : [{ path: round.videoFile }]).map(({ path }) => ({
    key: path, label: path, active: path === round.videoFile, run: () => { if (path !== round.videoFile) switchVideo(path) },
  }))
  const fpsTitle = round.fpsSource === 'parsed' ? '从 MP4 文件头自动识别' : round.fpsSource === 'manual' ? '已手动设置帧率' : '使用默认帧率，可手动校正'
  const pill = 'flex h-7 items-center justify-center gap-1.5 rounded-full border border-black/[0.08] bg-white px-2.5 transition-colors hover:border-black/25'
  return (
    <header className="relative z-40 mb-1.5 flex h-9 shrink-0 items-center justify-between gap-2 px-1">
      <div className="flex min-w-0 items-center">
        <span className="shrink-0 text-[12px] font-bold tracking-[0.08em]">CUTREVIEW</span>
        <span aria-hidden="true" className="mx-1.5 text-[#CCCCCC]">/</span>
        <button type="button" disabled={locked} onClick={pickWorkspace} title={`选择项目目录（当前：${project}）`}
          className="flex min-w-0 max-w-[150px] items-center gap-1.5 rounded-lg px-2 py-1 text-[12px] font-medium transition-colors hover:bg-black/[0.05]">
          <FolderOpen size={14} className="shrink-0" /><span className="truncate">{project}</span>
        </button>
        <ProjectMenu label="选择视频文件" title={round.videoFile} alignLeft disabled={locked} options={fileOptions}
          triggerClass="flex max-w-full items-center gap-1 rounded-lg px-2 py-1 text-[12px] text-[#525252] hover:bg-black/[0.05]"
          trigger={<span className="truncate">{round.videoFile}</span>} />
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <ProjectMenu label="选择轮次" title="选择轮次" trigger={`Round ${round.roundNumber}`} triggerClass={`${pill} text-[12px] font-medium`} options={roundOptions} disabled={locked} />
        <ProjectMenu label="选择帧率" title={fpsTitle} trigger={`${round.fps} fps`} triggerClass={`${pill} font-mono text-[11px] tabular-nums text-[#8C8C8C] hover:text-black`} disabled={locked}
          options={FPS_PRESETS.map(fps => ({ key: String(fps), label: `${fps} fps`, active: fps === round.fps, run: () => changeFps(fps) }))} />
        <TemplateName key={`${round.videoFile}/${round.roundNumber}`} name={round.templateName} save={changeTemplate} disabled={locked} />
      </div>
    </header>
  )
}
