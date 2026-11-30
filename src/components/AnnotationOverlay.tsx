// 这张透明画板随视频内容一起缩放。拖动时只显示草图，松手才把框或箭头挂到当前帧。
// 这里的画笔宽度、角标大小是屏幕像素；保存到文件的坐标始终是画面宽高的比例。
import { useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { BrushColorHex, CanvasShape } from '../types/review';
import { useReview } from '../store/useReviewStore';
import { arrowHead, badgePosition, haloColor } from '../utils/canvasExport';

type Point = { x: number; y: number };
type Drag = { start: Point; end: Point; type: 'box' | 'arrow'; color: BrushColorHex; pointer: number; time: number };
const BADGE = 20;

// 所有方向都能拖框。从右下往左上拖时先取较小坐标作为左上角；箭头则保留拖动方向。
function toShape(drag: Drag, index: number): CanvasShape {
  const { start, end, color } = drag;
  const common = { id: 'draft', index, color };
  if (drag.type === 'arrow') return { ...common, type: 'arrow', x1: start.x, y1: start.y, x2: end.x, y2: end.y };
  return { ...common, type: 'box', x: Math.min(start.x, end.x), y: Math.min(start.y, end.y),
    w: Math.abs(start.x - end.x), h: Math.abs(start.y - end.y) };
}

// 用两层描边制造反差光晕。选择工具可点击框内部，绘图工具仍可从内部起笔来添加第二个标注。
function ShapeView({ shape, width, height, selected, selecting }: {
  shape: CanvasShape; width: number; height: number; selected: boolean; selecting: boolean;
}) {
  const mark = badgePosition(shape, width, height, BADGE);
  const halo = haloColor(shape.color);
  let drawing;
  if (shape.type === 'box') {
    const rect = { x: shape.x * width, y: shape.y * height, width: shape.w * width, height: shape.h * height };
    drawing = <>
      <rect {...rect} fill="none" stroke={halo} strokeWidth={5.5} />
      <rect {...rect} fill="none" stroke={shape.color} strokeWidth={2.5} />
      {selected && <rect {...rect} fill="none" stroke="black" strokeWidth={1} strokeDasharray="3 4" />}
      <rect {...rect} fill="transparent" stroke="transparent" strokeWidth={10} pointerEvents={selecting ? 'all' : 'stroke'} />
    </>;
  } else {
    const x1 = shape.x1 * width, y1 = shape.y1 * height, x2 = shape.x2 * width, y2 = shape.y2 * height;
    const p = arrowHead(x1, y1, x2, y2, 16);
    const triangle = [x2, y2, p.leftX, p.leftY, p.rightX, p.rightY].join(' ');
    drawing = <>
      <line x1={x1} y1={y1} x2={p.backX} y2={p.backY} stroke={halo} strokeWidth={5.5} />
      <polygon points={triangle} fill={halo} stroke={halo} strokeWidth={3} />
      <line x1={x1} y1={y1} x2={p.backX} y2={p.backY} stroke={shape.color} strokeWidth={2.5} />
      <polygon points={triangle} fill={shape.color} />
      {selected && <line x1={x1} y1={y1} x2={p.backX} y2={p.backY} stroke="black" strokeWidth={1} strokeDasharray="3 4" />}
      <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="transparent" strokeWidth={12} pointerEvents="stroke" />
    </>;
  }
  return <g data-shape={shape.id} strokeLinecap="round" strokeLinejoin="round">
    {drawing}
    <rect x={mark.x} y={mark.y} width={BADGE} height={BADGE} rx={5} fill={shape.color} stroke={halo} />
    <text x={mark.x + BADGE / 2} y={mark.y + BADGE / 2 + 0.5} textAnchor="middle" dominantBaseline="central"
      fill={shape.color === '#FF3B30' ? '#fff' : '#000'} fontFamily="Consolas, monospace" fontSize={13} fontWeight="bold">{shape.index}</text>
  </g>;
}

export default function AnnotationOverlay({ width, height }: { width: number; height: number }) {
  const { activeFrame, brush, tool, playing, pauseAtPlayhead, currentTime, capture, selectedShapeId, selectShape, removeShape } = useReview();
  const [draft, setDraft] = useState<Drag | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const shapes = !playing ? activeFrame?.shapes ?? [] : [];
  const selected = shapes.find(s => s.id === selectedShapeId);
  const badge = selected && badgePosition(selected, width, height, BADGE);
  const pending = draft && toShape(draft, Math.max(0, ...shapes.map(s => s.index)) + 1);

  // 用画板自身的屏幕边界换算，四周灰色留白不会计入坐标。拖出视频时钳在最靠近的画面边缘。
  function point(event: ReactPointerEvent<SVGSVGElement>): Point {
    const bounds = event.currentTarget.getBoundingClientRect();
    const clamp = (n: number) => Math.max(0, Math.min(1, n));
    return { x: clamp((event.clientX - bounds.left) / bounds.width), y: clamp((event.clientY - bounds.top) / bounds.height) };
  }
  function begin(event: ReactPointerEvent<SVGSVGElement>) {
    if (event.button !== 0 || !event.isPrimary) return;
    const existing = (event.target as Element).closest('[data-shape]')?.getAttribute('data-shape');
    if (existing) { selectShape(existing); return; }
    selectShape(null);
    if (tool === 'select') return;
    event.preventDefault();
    // 用视频真正停下的秒数锁住起笔帧，尤其在高帧率素材上避免把框挂到前一帧。
    const time = pauseAtPlayhead();
    const start = point(event);
    dragRef.current = { start, end: start, color: brush, type: tool, pointer: event.pointerId, time };
    setDraft(dragRef.current);
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function move(event: ReactPointerEvent<SVGSVGElement>) {
    if (dragRef.current?.pointer !== event.pointerId) return;
    dragRef.current = { ...dragRef.current, end: point(event) };
    setDraft(dragRef.current);
  }
  // 将微小的点按与真正拖动区分开。切换标签页、被系统取消手势或中途跳到另一帧时，放弃未完成的草图。
  function finish(event: ReactPointerEvent<SVGSVGElement>, cancelled = false) {
    const drag = dragRef.current;
    if (!drag || drag.pointer !== event.pointerId) return;
    dragRef.current = null; setDraft(null);
    if (cancelled || playing || Math.abs(currentTime - drag.time) > 0.0001) return;
    const end = point(event);
    if (Math.hypot((drag.start.x - end.x) * width, (drag.start.y - end.y) * height) < 3) return;
    const shape = toShape({ ...drag, end }, Math.max(0, ...shapes.map(s => s.index)) + 1);
    if (shape.type === 'box' && (shape.w * width < 2 || shape.h * height < 2)) return;
    capture({ ...shape, id: crypto.randomUUID() });
  }

  return <div className="absolute inset-0">
    <svg aria-label="视频标注画板" className={'absolute inset-0 h-full w-full touch-none ' + (tool === 'select' ? 'cursor-default' : 'cursor-crosshair')}
      viewBox={'0 0 ' + width + ' ' + height} onPointerDown={begin} onPointerMove={move}
      onPointerUp={event => finish(event)} onPointerCancel={event => finish(event, true)} onLostPointerCapture={event => finish(event, true)}>
      {shapes.map(s => <ShapeView key={s.id} shape={s} width={width} height={height} selected={s.id === selectedShapeId} selecting={tool === 'select'} />)}
      {pending && <g pointerEvents="none"><ShapeView shape={pending} width={width} height={height} selected={false} selecting={false} /></g>}
    </svg>
    {selected && badge && <button aria-label="删除选中图形" title="删除选中图形" onClick={() => removeShape(selected.id)}
      className="absolute grid h-5 w-5 place-items-center rounded-full border border-white bg-black text-xs text-white shadow"
      style={{ left: Math.max(0, Math.min(width - 20, badge.x + BADGE + 2)), top: badge.y }}>×</button>}
    {draft && <div className="pointer-events-none absolute bottom-3 right-3 rounded-full bg-black/80 px-2.5 py-1 font-mono text-[11px] tabular-nums text-white backdrop-blur-sm">
      x: {Math.min(draft.start.x, draft.end.x).toFixed(2)}~{Math.max(draft.start.x, draft.end.x).toFixed(2)}, y: {Math.min(draft.start.y, draft.end.y).toFixed(2)}~{Math.max(draft.start.y, draft.end.y).toFixed(2)}
    </div>}
  </div>;
}
