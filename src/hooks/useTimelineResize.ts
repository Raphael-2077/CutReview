// 这里负责记住时间轴的高度，让拖动、双击和键盘调节共用相同的尺寸限制。
// 想改变默认布局、给预览留更多空间或调整键盘步长，可改下面的参数。高度和步长均按屏幕上的 CSS 像素计算。
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type RefObject } from 'react'

export const TIMELINE_DEFAULT_HEIGHT = 260 // 首次进入和恢复默认时的高度。调大可多显示几条批注轨。
export const TIMELINE_MIN_HEIGHT = 82 // 工具条和刻度尺各 36px，加上外框 2px、底部留白 8px。
export const MIN_UPPER_HEIGHT = 260 // 尽量给预览、播控和右侧工单留下的最小高度。调大会限制时间轴向上扩展。
export const MAX_TIMELINE_RATIO = 0.62 // 大窗口中最多让时间轴占可用高度的 62%。调大可让时间轴占用更多空间。
export const SPLITTER_HEIGHT = 14 // 预览和时间轴之间的间距。调整时需同步 App.tsx 中分割槽的高度。
export const STORAGE_KEY = 'cutreview.timelineHeight' // 当前浏览器保存高度的位置，所有视频和轮次共用。
export const KEYBOARD_STEP = 24 // 按一次方向键改变的高度。调小可以更细致地调整。
export const KEYBOARD_LARGE_STEP = 64 // 按住 Shift 时每次改变的高度。调大可以更快展开或收折。

interface ResizeDrag {
  target: HTMLDivElement
  pointerId: number
  startY: number
  startHeight: number
  lastHeight: number
  moved: boolean
}

// 第一次进入工作台时读回上次的设置。浏览器限制存储或保存值无效时，采用默认高度。
function readPreferredHeight() {
  try {
    const value = Number(window.localStorage.getItem(STORAGE_KEY))
    if (Number.isFinite(value) && value >= TIMELINE_MIN_HEIGHT) return value
  } catch {
    // 隐私设置可能禁止读取本地存储。
  }
  return TIMELINE_DEFAULT_HEIGHT
}

// 只在一次调整结束时记住高度。写入受限时，用户在当前工作台选好的高度仍然生效。
function savePreferredHeight(height: number) {
  try {
    window.localStorage.setItem(STORAGE_KEY, String(height))
  } catch {
    // 浏览器禁用存储或配额用尽时，内存中的高度仍可继续使用。
  }
}

// 时间轴最小要容得下刻度尺，最大要给上方预览留下空间。拖动与键盘调节都使用这两个边界。
function clampHeight(requested: number, maxHeight: number) {
  return Math.max(TIMELINE_MIN_HEIGHT, Math.min(maxHeight, requested))
}

// 工作台持有这份高度，切换视频或轮次时也能沿用。分割条接收返回的事件，时间轴卡片使用实际高度 height。
export function useTimelineResize(containerRef: RefObject<HTMLElement>, disabled: boolean) {
  const [preferredHeight, setPreferredHeight] = useState(readPreferredHeight)
  const [innerHeight, setInnerHeight] = useState(() => Math.max(400, window.innerHeight - 32))
  const [resizing, setResizing] = useState(false)
  const drag = useRef<ResizeDrag | null>(null)

  // 先量一次工作台，之后每当尺寸变化就扣除上下内边距。窗口变矮只压缩显示高度，拉大便能还原用户偏好。
  useLayoutEffect(() => {
    const element = containerRef.current
    if (!element) return
    const measure = () => {
      const style = getComputedStyle(element)
      setInnerHeight(Math.max(0, element.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [containerRef])

  const maxHeight = Math.max(TIMELINE_MIN_HEIGHT, Math.min(
    innerHeight - SPLITTER_HEIGHT - MIN_UPPER_HEIGHT,
    Math.round(innerHeight * MAX_TIMELINE_RATIO)
  ))
  const height = clampHeight(preferredHeight, maxHeight)

  // 松手、系统取消、失去捕获或工作台进入忙碌状态时统一收尾。先清空记录，避免释放指针后重复保存。
  const finishDrag = useCallback(() => {
    const active = drag.current
    if (!active) return
    drag.current = null
    setResizing(false)
    if (active.target.hasPointerCapture(active.pointerId)) active.target.releasePointerCapture(active.pointerId)
    if (active.moved) savePreferredHeight(active.lastHeight)
  }, [])

  // 开始保存或加载会锁定界面，此时立即结束当前拖动；离开工作台时也释放仍被分割条捕获的指针。
  useLayoutEffect(() => {
    if (!disabled) return finishDrag
  }, [disabled, finishDrag])

  // 拖动期间把整页光标锁成上下箭头。结束或退出时把原来的光标及其样式优先级一起还原。
  useEffect(() => {
    if (!resizing) return
    const style = document.documentElement.style
    const previous = style.cursor
    const priority = style.getPropertyPriority('cursor')
    style.cursor = 'row-resize'
    return () => style.setProperty('cursor', previous, priority)
  }, [resizing])

  // 从眼前显示的高度起拖，即使窗口刚刚变矮，鼠标移动一像素也能立即看到变化。
  // 让输入框失焦并捕获当前指针，拖出分割槽仍可调节，松手后空格可以继续控制视频播放。
  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (disabled || event.button !== 0 || !event.isPrimary || drag.current) return
    event.preventDefault()
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = {
      target: event.currentTarget, pointerId: event.pointerId,
      startY: event.clientY, startHeight: height, lastHeight: height, moved: false
    }
    setResizing(true)
  }

  // 屏幕上的纵坐标向下增加。向下拖时从起始高度减去移动距离，所以上方预览会得到同样多的空间。
  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    const active = drag.current
    if (disabled || active?.pointerId !== event.pointerId) return
    const deltaY = event.clientY - active.startY
    if (!active.moved && Math.abs(deltaY) < 1) return
    active.moved = true
    active.lastHeight = clampHeight(Math.round(active.startHeight - deltaY), maxHeight)
    setPreferredHeight(active.lastHeight)
  }

  // 只响应发起这次拖动的鼠标或手指；第二根手指松开时，第一根手指仍可继续拖动。
  function onPointerEnd(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.pointerId === event.pointerId) finishDrag()
  }

  // 双击和键盘每操作一次就得到一个确定高度，因此可以立即记住结果。
  function applyHeight(requested: number) {
    const next = clampHeight(requested, maxHeight)
    setPreferredHeight(next)
    savePreferredHeight(next)
  }

  // 已接近默认高度时收折至刻度尺，留出 4px 容差，方便刚用鼠标拖回默认位置的用户切换。
  function toggleHeight() {
    if (disabled) return
    applyHeight(Math.abs(height - TIMELINE_DEFAULT_HEIGHT) <= 4 ? TIMELINE_MIN_HEIGHT : TIMELINE_DEFAULT_HEIGHT)
  }

  // Tab 选中分割条后，方向键微调，Home 恢复默认，End 收折，Enter 切换。其余按键继续交给审片快捷键。
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (disabled) return
    const step = event.shiftKey ? KEYBOARD_LARGE_STEP : KEYBOARD_STEP
    switch (event.key) {
      case 'ArrowUp': applyHeight(height + step); break
      case 'ArrowDown': applyHeight(height - step); break
      case 'Home': applyHeight(TIMELINE_DEFAULT_HEIGHT); break
      case 'End': applyHeight(TIMELINE_MIN_HEIGHT); break
      case 'Enter': toggleHeight(); break
      default: return
    }
    event.preventDefault()
    event.stopPropagation()
  }

  return {
    height, minHeight: TIMELINE_MIN_HEIGHT, maxHeight, resizing,
    separatorProps: {
      onPointerDown, onPointerMove, onPointerUp: onPointerEnd, onPointerCancel: onPointerEnd,
      onLostPointerCapture: onPointerEnd, onDoubleClick: toggleHeight, onKeyDown
    }
  }
}
