// 视频下方的胶囊控制条。用于播放、逐帧检查、切换画笔和截图；键盘快捷键调用相同的操作。
// 倍速档位在 constants/presets.ts 调整，画笔颜色在 constants/palette.ts 调整。
import { ArrowUpRight, Camera, Eraser, MousePointer2, Pause, Play, Repeat2, Square, StepBack, StepForward, Undo2, Volume2, VolumeX, type LucideIcon } from 'lucide-react';
import { BRUSH_COLORS } from '../constants/palette';
import { SPEEDS } from '../constants/presets';
import { useReview } from '../store/useReviewStore';
import { formatTime, frameAt } from '../utils/timecode';

// 有开关状态的按钮会向屏幕阅读器说明是否已开启；悬停可看到实际操作和对应快捷键。
function Control({ icon: Icon, label, onClick, active, primary, disabled, small }: {
  icon: LucideIcon; label: string; onClick: () => void; active?: boolean; primary?: boolean; disabled?: boolean; small?: boolean;
}) {
  const color = primary || active ? 'bg-black text-white hover:bg-[#262626]' : 'text-[#525252] hover:bg-[#F5F5F5] hover:text-black';
  return <button type="button" aria-label={label} title={label} aria-pressed={active} disabled={disabled} onClick={onClick}
    className={'flex shrink-0 items-center justify-center rounded-full transition-all active:scale-95 disabled:opacity-35 ' +
      (small ? 'h-6 w-6 ' : 'h-8 w-8 max-[1150px]:w-7 ') + color}>
    <Icon size={small ? 13 : 16} fill={primary ? 'currentColor' : 'none'} strokeWidth={1.75} />
  </button>;
}

function Divider() {
  return <span aria-hidden="true" className="mx-1 h-5 w-px shrink-0 bg-[#EAEAEA] max-[1150px]:mx-0.5" />;
}

export default function TransportPill() {
  const { round, currentTime, playing, selectedItem, activeFrame, looping, tool, brush, speed, muted,
    togglePlay, step, toggleLoop, setTool, setBrush, capture, removeShape, clearShapes, setSpeed, setMuted } = useReview();
  const lastShape = activeFrame?.shapes.at(-1);
  const brushNames = ['朱红', '纯白', '警戒黄'];

  return <div className="mt-2.5 flex shrink-0 justify-center">
    <div role="group" aria-label="播控与画笔" className="flex h-11 max-w-full items-center gap-1 overflow-x-auto rounded-full border border-black/[0.08] bg-white px-2.5 shadow-[0_6px_20px_-2px_rgba(0,0,0,0.07),0_1px_3px_rgba(0,0,0,0.04)] max-[1150px]:gap-0.5">
      <Control icon={StepBack} label="逐帧后退（←）" onClick={() => step(-1)} />
      <Control icon={playing ? Pause : Play} primary label={playing ? '暂停（Space）' : '播放（Space）'} onClick={togglePlay} />
      <Control icon={StepForward} label="逐帧前进（→）" onClick={() => step(1)} />
      <Control icon={Repeat2} label="区间循环（L）" active={looping} disabled={!selectedItem} onClick={toggleLoop} />
      <Divider />
      <div className="flex shrink-0 items-baseline gap-1.5 whitespace-nowrap px-2 font-mono tabular-nums max-[1150px]:px-1">
        <span className="text-[13px] font-semibold">{formatTime(currentTime)}</span>
        <span className="text-[11px] text-[#8C8C8C]">F {frameAt(currentTime, round.fps)}</span>
      </div>
      <Divider />
      <Control icon={MousePointer2} label="选择图形（V）" active={tool === 'select'} onClick={() => setTool('select')} />
      <Control icon={Square} label="画矩形框（R）" active={tool === 'box'} onClick={() => setTool('box')} />
      <Control icon={ArrowUpRight} label="画方向箭头（A）" active={tool === 'arrow'} onClick={() => setTool('arrow')} />
      <Control icon={Camera} label="截取当前帧（C）" onClick={() => capture()} />
      <div className="mx-1 flex shrink-0 items-center gap-1.5">
        {BRUSH_COLORS.map((color, i) => <button type="button" key={color} title={brushNames[i] + '画笔'}
          aria-label={brushNames[i] + '画笔'} aria-pressed={brush === color} onClick={() => setBrush(color)}
          className={'h-3 w-3 rounded-full border border-black/15 transition-transform hover:scale-110 ' + (brush === color ? 'ring-2 ring-black ring-offset-1' : '')}
          style={{ backgroundColor: color }} />)}
      </div>
      {lastShape && <>
        <Control icon={Undo2} small label="撤销本帧最后一笔" onClick={() => removeShape(lastShape.id)} />
        <Control icon={Eraser} small label="清空本帧图形" onClick={clearShapes} />
      </>}
      <Divider />
      <button type="button" aria-label="切换播放倍速" title="切换播放倍速" onClick={() => setSpeed(SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length])}
        className={'h-7 shrink-0 rounded-full px-2 font-mono text-[11px] hover:bg-[#F5F5F5] hover:text-black ' + (speed === 1 ? 'font-medium text-[#525252]' : 'font-bold text-black')}>{speed}x</button>
      <Control icon={muted ? VolumeX : Volume2} label={muted ? '取消静音' : '静音'} active={muted} onClick={() => setMuted(!muted)} />
    </div>
  </div>;
}
