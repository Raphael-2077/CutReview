// 刻度、批注块、缩略图和播放头共用这里的坐标换算与磁吸距离。屏幕横坐标用像素，视频时间用秒。
export const SNAP_PIXELS = 8 // 双向磁吸半径，单位是屏幕像素。调大后，游标和区间隔得更远也能吸附。

export interface TimelineView {
  width: number
  pixelsPerSecond: number
  scrollLeftPx: number
}

// 时间越晚，位置越靠右；平移视口后要减去已经滚过的像素数。
export function timeToX(time: number, view: TimelineView) {
  return time * view.pixelsPerSecond - view.scrollLeftPx
}

// 把鼠标所在位置换成视频秒数；在视口外继续拖动时，保证结果仍在片长以内。
export function xToTime(x: number, view: TimelineView, duration: number) {
  return Math.max(0, Math.min(duration, (x + view.scrollLeftPx) / view.pixelsPerSecond))
}

// 找到吸附半径内最近的目标，返回目标时刻和需要移动的秒数。移动整个区间时两端都可命中，
// 但位移必须落在允许范围内，保证区间不会被推到片外。单独移动游标时只传游标这一个位置。
export function snapEdge(edges: number[], targets: number[], radius: number, minShift: number, maxShift: number) {
  let distance = Infinity
  let shift = 0
  let time: number | null = null
  for (const edge of edges) {
    for (const target of targets) {
      const delta = target - edge
      const gap = Math.abs(delta)
      if (gap <= radius && gap < distance && delta >= minShift && delta <= maxShift) {
        shift = delta
        time = target
        distance = gap
      }
    }
  }
  return { shift, time }
}

// 主刻度尽量每秒显示。长视频缩到全片时按 2、5、10 等整秒间隔放置标签，避免文字挤在一起。
export function majorStep(pixelsPerSecond: number) {
  const minimum = Math.max(1, 56 / pixelsPerSecond)
  const magnitude = 10 ** Math.floor(Math.log10(minimum))
  return ([1, 2, 5, 10].find(step => step * magnitude >= minimum) ?? 10) * magnitude
}

// 画布在页面上按显示尺寸摆放，在内部按设备像素密度绘图，放大后仍能看清浅灰细线。
export function prepareCanvas(canvas: HTMLCanvasElement, width: number, height: number) {
  const ratio = window.devicePixelRatio || 1
  canvas.width = Math.max(1, Math.round(width * ratio))
  canvas.height = Math.max(1, Math.round(height * ratio))
  const ctx = canvas.getContext('2d')
  ctx?.setTransform(ratio, 0, 0, ratio, 0, 0)
  return ctx
}
