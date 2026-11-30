// 右侧工单负责编辑区间、参考帧及其备注，也能查看将要复制的完整 Prompt。
// 常用意图在 constants/presets.ts 调整，五种区间颜色在 constants/palette.ts 调整。
import { useEffect, useMemo, useRef, useState } from 'react'
import { Camera, Check, Copy, ImageOff, ListVideo, Loader2, Plus, Repeat2, Trash2, X } from 'lucide-react'
import { COLOR_KEYS, PALETTE } from '../constants/palette'
import { TAGS } from '../constants/presets'
import { useReview } from '../store/useReviewStore'
import type { CanvasShape, ReferenceFrame, ReviewItem } from '../types/review'
import { createFrameRenderer } from '../utils/canvasExport'
import { compilePrompt, sortedItems } from '../utils/promptCompiler'
import { formatTime, frameAt } from '../utils/timecode'

const sectionLabel = 'block text-[11px] font-medium tracking-[0.02em] text-[#8C8C8C]'
const iconButton = 'flex h-7 w-7 items-center justify-center rounded-lg text-[#8C8C8C] transition-colors hover:bg-[#F5F5F5] hover:text-black'

// 同一视频的缩略图共用一个后台播放器。按顺序取图，防止两张图同时定位时截到彼此的画面。
function thumbnailQueue(mediaUrl: string | null) {
  let renderer: ReturnType<typeof createFrameRenderer> | undefined
  let tail = Promise.resolve()
  return {
    render(time: number, shapes: CanvasShape[], current: () => boolean) {
      const job = tail.then(async () => {
        if (!current()) return
        const source = await (renderer ??= createFrameRenderer(mediaUrl))
        if (!current()) return
        // 预览宽 72 个屏幕像素，按两倍绘制使高分屏仍清楚。保存 PNG 会另外按原分辨率绘制。
        const image = await source.render(time, shapes, 144)
        if (current()) return image.toDataURL('image/png')
      })
      // 某一张解码失败仍然继续处理后面的帧。
      tail = job.then(() => {}, () => {})
      return job
    },
    dispose() {
      void renderer?.then(source => source.dispose()).catch(() => {})
      renderer = undefined
    },
  }
}

// 只在视频、截图时间或标注实际改变时重新取图；逐字填写备注和播放视频不会反复解码。
function FrameThumbnail({ frame, queue }: { frame: ReferenceFrame; queue: ReturnType<typeof thumbnailQueue> }) {
  const [image, setImage] = useState(frame.thumbnailDataUrl)
  const [failed, setFailed] = useState(false)
  const { time, shapes } = frame
  useEffect(() => {
    let current = true
    setFailed(false)
    queue.render(time, shapes, () => current).then(url => {
      if (current && url) setImage(url)
    }).catch(() => {
      if (current) { setFailed(true); setImage(undefined) }
    })
    return () => { current = false }
  }, [time, shapes, queue])
  if (image) return <img src={image} alt="" draggable={false} className="h-full w-full object-contain" />
  return failed ? <ImageOff size={15} className="text-white/60" aria-label="缩略图读取失败" /> : <Loader2 size={14} className="animate-spin text-white/60" aria-label="正在读取缩略图" />
}

// 每张参考帧都保留实际拍摄时间。拖短区间后，越界的帧带有提示，用户仍可跳回去编辑。
function FrameCards({ item }: { item: ReviewItem }) {
  const { round, activeFrame, playing, mediaUrl, capture, seek, updateFrame, removeFrame } = useReview()
  const queue = useMemo(() => thumbnailQueue(mediaUrl), [mediaUrl])
  useEffect(() => () => queue.dispose(), [queue])
  const ordered = useMemo(() => [...item.frames].sort((a, b) => a.time - b.time), [item.frames])
  return (
    <section aria-label="参考帧">
      <div className="mb-2 flex items-center justify-between">
        <h2 className={sectionLabel}>参考帧 ({ordered.length})</h2>
        <button type="button" onClick={() => capture()} className="flex items-center gap-1 text-[11px] font-medium hover:underline"><Plus size={12} />截取当前帧</button>
      </div>
      {ordered.length === 0 ? (
        <p className="rounded-xl border border-dashed border-[#E5E5E5] px-3 py-5 text-center text-[11px] leading-relaxed text-[#8C8C8C]">在区间内任意帧画面上画框/箭头，或按 C 键截取参考帧</p>
      ) : (
        <div className="space-y-2">
          {ordered.map(frame => {
            const boxes = frame.shapes.filter(shape => shape.type === 'box').length
            const arrows = frame.shapes.length - boxes
            const summary = [boxes && `框 ×${boxes}`, arrows && `箭头 ×${arrows}`].filter(Boolean).join(' · ') || '纯参考帧'
            const outside = frame.time < item.startTime || frame.time > item.endTime
            const here = !playing && frame.id === activeFrame?.id
            return (
              <article key={frame.id} className={`space-y-2 rounded-xl border bg-white p-2.5 transition-colors ${here ? 'border-black ring-1 ring-black/10' : 'border-[#EAEAEA] hover:border-black/25'}`}>
                <div className="flex items-center gap-2.5">
                  <button type="button" aria-label={`跳到参考帧 ${formatTime(frame.time)}`} title="跳回此帧继续标注" onClick={() => seek(frame.time)}
                    className="relative flex h-[42px] w-[72px] shrink-0 items-center justify-center overflow-hidden rounded-lg bg-black ring-1 ring-black/10">
                    <FrameThumbnail frame={frame} queue={queue} />
                  </button>
                  <div className="min-w-0 flex-1">
                    <div className="font-mono tabular-nums"><span className="text-[12px] font-semibold">{formatTime(frame.time)}</span><span className="ml-1.5 text-[11px] text-[#8C8C8C]">F {frameAt(frame.time, round.fps)}</span></div>
                    <p className="mt-0.5 text-[11px] text-[#8C8C8C]">{summary}{outside && <span title="该帧时间已在当前区间之外，截图和标注仍然保留。" className="ml-2 text-[#B72818]">区间外</span>}</p>
                  </div>
                  <button type="button" aria-label={`删除参考帧 ${formatTime(frame.time)}`} title="删除此参考帧" onClick={() => removeFrame(frame.id)}
                    className="flex h-6 w-6 items-center justify-center rounded-md text-[#B5B5B5] transition-colors hover:bg-[#B72818]/[0.08] hover:text-[#B72818]"><X size={14} /></button>
                </div>
                <input aria-label={`${formatTime(frame.time)} 画面说明`} value={frame.note} onChange={event => updateFrame(frame.id, { note: event.target.value })}
                  placeholder="补充该帧画面说明（如：框#1花字挡脸，按箭头#2上移）..."
                  className="w-full rounded-lg border border-[#EFEFEF] bg-[#FAFAFA] px-2.5 py-1.5 text-[12px] outline-none transition-colors placeholder:text-[#B5B5B5] focus:border-black focus:bg-white" />
              </article>
            )
          })}
        </div>
      )}
    </section>
  )
}

// 编辑中的区间与时间轴使用同一份数据。换色、选标签或改字后，时间轴和总览跟着更新。
function ItemEditor({ item, number, requestFocus }: { item: ReviewItem; number: number; requestFocus: boolean }) {
  const { round, updateItem, removeItem, looping, toggleLoop, seek, setPlaying, focusRequest } = useReview()
  const requirement = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (requestFocus) requirement.current?.focus()
  }, [focusRequest, requestFocus])

  function playInterval() {
    if (!looping) {
      seek(item.startTime)
      setPlaying(true)
    }
    toggleLoop()
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-3">
          <h2 className="flex items-center gap-1.5 text-[13px] font-medium">
            <span className="h-2 w-2 rounded-full" style={{ backgroundColor: PALETTE[item.color].hex }} />
            修改项 #{number}
          </h2>
          <div role="group" aria-label="区间颜色" className="flex items-center gap-1">
            {COLOR_KEYS.map(color => (
              <button type="button" key={color} aria-label={PALETTE[color].name} title={PALETTE[color].name} aria-pressed={color === item.color}
                className="group flex h-7 w-[18px] items-center justify-center rounded-full" onClick={() => updateItem(item.id, { color })}>
                <span className={`h-3.5 w-3.5 rounded-full transition-transform group-hover:scale-110 ${color === item.color ? 'ring-2 ring-black ring-offset-1' : ''}`} style={{ backgroundColor: PALETTE[color].hex }} />
              </button>
            ))}
          </div>
        </div>
        <div className="flex gap-1">
          <button type="button" aria-label="循环播放此段" aria-pressed={looping} title="循环播放此段" onClick={playInterval} className={`${iconButton} ${looping ? 'bg-[#F5F5F5] !text-black' : ''}`}><Repeat2 size={15} /></button>
          <button type="button" aria-label="删除此项" title="删除此项" onClick={() => removeItem(item.id)} className={`${iconButton} hover:!text-[#B72818]`}><Trash2 size={14} /></button>
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-1 gap-y-1 rounded-xl border border-[#EFEFEF] bg-[#FAFAFA] px-3.5 py-2.5 font-mono tabular-nums">
        <div className="text-[13px] font-semibold">
          <button type="button" onClick={() => seek(item.startTime)} title="跳到区间起点" className="hover:underline">{formatTime(item.startTime)}</button>
          <span> — {formatTime(item.endTime)}</span>
        </div>
        <span className="text-[11px] text-[#8C8C8C]">F {frameAt(item.startTime, round.fps)}–{frameAt(item.endTime, round.fps)} · {(item.endTime - item.startTime).toFixed(1)}s</span>
      </div>
      <section aria-label="意图标签">
        <h2 className={`${sectionLabel} mb-2`}>意图标签</h2>
        <div className="flex flex-wrap gap-1.5">
          {TAGS.map(tag => {
            const chosen = item.tags.includes(tag)
            return (
              <button type="button" key={tag} aria-pressed={chosen}
                className={`h-7 rounded-full border px-2.5 text-[12px] transition-all ${chosen ? 'border-black bg-black font-medium text-white' : 'border-[#E5E5E5] bg-white text-[#737373] hover:border-black/30 hover:text-black'}`}
                onClick={() => updateItem(item.id, { tags: chosen ? item.tags.filter(value => value !== tag) : [...item.tags, tag] })}>{tag}</button>
            )
          })}
        </div>
      </section>
      <div>
        <label htmlFor="item-requirement" className={`${sectionLabel} mb-1.5`}>修改要求</label>
        <textarea id="item-requirement" ref={requirement} value={item.requirement} placeholder="描述这段画面需要怎样修改…" onChange={event => updateItem(item.id, { requirement: event.target.value })}
          className="block min-h-[92px] w-full resize-y rounded-xl border border-[#E5E5E5] bg-white px-3 py-2.5 text-[13px] leading-[1.55] text-black outline-none transition-colors placeholder:text-[#B5B5B5] focus:border-black focus:ring-1 focus:ring-black" />
      </div>
      <FrameCards item={item} />
    </div>
  )
}

// 总览把最早生效的修改排在上面；预览文本由保存按钮使用的同一个编译函数生成。
function Overview({ items }: { items: ReviewItem[] }) {
  const { round, selectItem, setPanelTab, seek } = useReview()
  const prompt = useMemo(() => compilePrompt(round), [round])
  return (
    <div>
      <div className="space-y-2">
        {items.map((item, index) => (
          <button type="button" key={item.id} className="flex w-full gap-2.5 rounded-xl border border-[#EAEAEA] p-3 text-left transition-colors hover:border-black/30"
            onClick={() => { selectItem(item.id); seek(item.startTime); setPanelTab('current') }}>
            <span className="w-[3px] shrink-0 self-stretch rounded-full" style={{ backgroundColor: PALETTE[item.color].hex }} />
            <span className="flex min-w-0 flex-1 flex-col gap-1.5">
              <span className="flex items-center gap-2 font-mono text-[11px] tabular-nums">
                <strong>#{index + 1}</strong><span className="text-[#525252]">{formatTime(item.startTime)} — {formatTime(item.endTime)}</span>
                <span className="ml-auto flex items-center gap-1 text-[#8C8C8C]" title={`${item.frames.length} 张参考帧`}><Camera size={12} />{item.frames.length}</span>
              </span>
              <span className="truncate text-[12px]">{item.requirement.split('\n')[0] || '未填写修改说明'}</span>
              {!!item.tags.length && <span className="flex flex-wrap gap-1">{item.tags.map(tag => <span key={tag} className="rounded-full bg-[#F5F5F5] px-2 py-0.5 text-[10px] text-[#737373]">{tag}</span>)}</span>}
            </span>
          </button>
        ))}
      </div>
      <h2 className={`${sectionLabel} mb-2 mt-5`}>Prompt 实时预览</h2>
      <pre className="select-text whitespace-pre-wrap break-words rounded-xl border border-[#EBEBEB] bg-[#FAFAFA] p-3 font-mono text-[11px] leading-[1.6] tabular-nums text-[#262626]">{prompt}</pre>
    </div>
  )
}

// 切换分页只替换内容区，顶部保存按钮始终可见。新建区间时按时间轴的请求将光标移入修改要求。
export default function WorkOrderPanel() {
  const { round, selectedItem, focusRequest, createAtPlayhead, panelTab, setPanelTab, saveAndCopy, saveState, busy, isDemo } = useReview()
  const items = useMemo(() => sortedItems(round), [round])
  const lastFocus = useRef(focusRequest)
  const requestFocus = lastFocus.current !== focusRequest
  useEffect(() => { lastFocus.current = focusRequest }, [focusRequest])
  const Icon = saveState === 'saving' ? Loader2 : saveState === 'success' ? Check : Copy
  return (
    <aside aria-label="修改工单" className="flex w-[340px] shrink-0 flex-col overflow-hidden rounded-2xl border border-black/[0.08] bg-white shadow-[0_12px_32px_-4px_rgba(0,0,0,0.06),0_2px_6px_-1px_rgba(0,0,0,0.04)] min-[1200px]:w-[380px] xl:w-[408px]">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[#EFEFEF] px-4 py-3">
        <div role="group" aria-label="工单视图" className="flex items-center gap-0.5 rounded-xl bg-[#F5F5F5] p-0.5">
          {(['current', 'overview'] as const).map(tab => (
            <button type="button" key={tab} aria-pressed={panelTab === tab} onClick={() => setPanelTab(tab)}
              className={`rounded-[10px] px-2.5 py-1 text-[12px] transition-colors ${panelTab === tab ? 'bg-white font-medium text-black shadow-[0_1px_2px_rgba(0,0,0,0.08)]' : 'text-[#8C8C8C] hover:text-black'}`}>
              {tab === 'current' ? '当前项' : `总览 (${items.length})`}
            </button>
          ))}
        </div>
        <button type="button" disabled={busy || saveState === 'saving'} onClick={saveAndCopy}
          className="flex h-8 shrink-0 items-center gap-1.5 rounded-xl bg-black px-3 text-[12px] font-medium text-white transition-all duration-150 hover:bg-[#1F1F1F] active:scale-[0.98] disabled:pointer-events-none disabled:opacity-[0.35]">
          <Icon size={13} className={saveState === 'saving' ? 'animate-spin' : ''} />
          {saveState === 'saving' ? '正在保存…' : saveState === 'success' ? (isDemo ? '已复制 Prompt' : '已落盘并复制') : '保存并复制 Prompt'}
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        {panelTab === 'overview' ? <Overview items={items} /> : selectedItem ? (
          <ItemEditor item={selectedItem} number={items.findIndex(item => item.id === selectedItem.id) + 1} requestFocus={requestFocus} />
        ) : (
          <div className="py-12 text-center">
            <ListVideo size={24} className="mx-auto mb-3 text-[#B5B5B5]" />
            <p className="text-[12px] text-[#8C8C8C]">在下方时间轴空白处拖动以创建修改区间</p>
            <button type="button" onClick={createAtPlayhead} className="mx-auto mt-4 flex h-8 items-center gap-1 rounded-xl border border-[#E5E5E5] px-3.5 text-[12px] font-medium hover:bg-[#F5F5F5]"><Plus size={13} />在当前位置新建区间</button>
          </div>
        )}
      </div>
    </aside>
  )
}
