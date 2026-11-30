// 这里管理页面缩放与审片快捷键。调整按键时，页面缩放看下面的键名，播放和标注看 onKey 中的按键对应关系。
import { useEffect, useRef } from 'react'
import { useReview } from '../store/useReviewStore'

// 按 Ctrl 或 Command 加这些键时阻止整页缩放。兼顾不同键盘布局产生的字符，以及主键盘和数字键盘的实际键位。
const zoomKeys = new Set(['=', '+', '-', '0'])
const zoomCodes = new Set(['Equal', 'Minus', 'Digit0', 'NumpadAdd', 'NumpadSubtract'])
export function blockKeyboardZoom(event: KeyboardEvent) {
  if ((event.ctrlKey || event.metaKey) && (zoomKeys.has(event.key) || zoomCodes.has(event.code))) {
    event.preventDefault()
  }
}

// 进入工作台后监听审片操作。输入文字时把编辑键交给输入框，其余时候按下快捷键会操作当前视频或工单。
export function useKeyboardShortcuts() {
  const review = useReview()
  const current = useRef(review)
  current.current = review
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const state = current.current
      if (event.defaultPrevented || event.isComposing || state.busy) return
      const focus = document.activeElement
      if (focus instanceof HTMLElement && (focus.matches('input,textarea,select') || focus.isContentEditable)) {
        if (event.key === 'Escape') { event.preventDefault(); focus.blur() }
        return
      }
      if (focus?.closest('[role="menu"]') || event.altKey) return
      const key = event.key.toLowerCase()
      // 系统组合键先单独处理，避免 Ctrl+C 截图、Ctrl+R 切换画笔等误触。
      if (event.metaKey || event.ctrlKey) {
        if (key === 'z') { event.preventDefault(); if (event.shiftKey) state.redo(); else state.undo() }
        else if (key === 'y' && event.ctrlKey) { event.preventDefault(); state.redo() }
        return
      }
      if (event.repeat && !key.startsWith('arrow')) return
      switch (key) {
        case ' ': state.togglePlay(); break
        case 'arrowleft': state.step(-1); break
        case 'arrowright': state.step(1); break
        case 'i': state.markBoundary(true); break
        case 'o': state.markBoundary(false); break
        case 'l': state.toggleLoop(); break
        case 'c': state.capture(); break
        case 'v': state.setTool('select'); break
        case 'r': state.setTool('box'); break
        case 'a': state.setTool('arrow'); break
        case 'backspace':
        case 'delete':
          if (state.activeFrame?.shapes.some(s => s.id === state.selectedShapeId)) state.removeShape(state.selectedShapeId!)
          else if (state.selectedItemId) state.removeItem(state.selectedItemId)
          break
        default: return
      }
      event.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
}
