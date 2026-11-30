// 把工单转换为可复制的 Markdown。面板预览和保存共用这套编号，确保路径与实际 PNG 一致。
import type { CanvasShape, ReviewRoundData } from '../types/review'
import { formatTime, frameAt, frameFileName } from './timecode'

export const sortedItems = (round: ReviewRoundData) =>
  [...round.items].sort((a, b) => a.startTime - b.startTime || a.createdAt - b.createdAt)

// 所有区间共用一串截图序号。即使区间重叠、不同工单在同一时刻截图，也会得到独立文件。
export function withFrameNames(round: ReviewRoundData): ReviewRoundData {
  const frames = sortedItems(round).flatMap(item => item.frames).sort((a, b) => a.time - b.time)
  const names = new Map(frames.map((frame, i) => [frame.id, frameFileName(i + 1, frame.time)]))
  return { ...round, items: round.items.map(item => ({
    ...item, frames: item.frames.map(frame => ({ ...frame, exportedFileName: names.get(frame.id) }))
  })) }
}

const code = (value: string | number) => '`' + value + '`'
const decimal = (v: number) => v.toFixed(2)

// 将框的两个边界按从左到右、从上到下排列；箭头保留用户实际拖动的方向。
function describeShape(s: CanvasShape) {
  if (s.type === 'arrow') {
    const start = code('x: ' + decimal(s.x1) + ', y: ' + decimal(s.y1))
    const end = code('x: ' + decimal(s.x2) + ', y: ' + decimal(s.y2))
    return '箭头 #' + s.index + '（起点 ' + start + ' -> 终点 ' + end + '）'
  }
  const range = (start: number, size: number) =>
    decimal(Math.min(start, start + size)) + '~' + decimal(Math.max(start, start + size))
  return '框 #' + s.index + '（归一化坐标 ' + code('x: ' + range(s.x, s.w) + ', y: ' + range(s.y, s.h)) + '）'
}

export function compilePrompt(data: ReviewRoundData) {
  const round = withFrameNames(data)
  const lines = [
    '**【视频后期修改工单 - Round ' + round.roundNumber + '】**',
    '* **目标视频**：' + code(round.videoFile) + '（分辨率 ' + code(round.videoWidth + 'x' + round.videoHeight) + '，帧率 ' + code(round.fps + 'fps') + '）'
  ]
  if (round.templateName) lines.push('* **使用模板**：' + code(round.templateName))
  for (const [i, item] of sortedItems(round).entries()) {
    const tags = item.tags.length ? ' [' + item.tags.join(', ') + ']' : ''
    const times = code(formatTime(item.startTime) + ' - ' + formatTime(item.endTime))
    const frames = code('Frame ' + frameAt(item.startTime, round.fps) + ' - ' + frameAt(item.endTime, round.fps))
    lines.push('', '**修改项 #' + (i + 1) + tags + '**', '* **生效时间段**：' + times + '（' + frames + '）', '* **修改要求**：' + item.requirement)
    if (item.frames.length) lines.push('* **参考帧与画面标注**：')
    for (const frame of [...item.frames].sort((a, b) => a.time - b.time)) {
      const path = './.review/round-' + round.roundNumber + '/frames/' + frame.exportedFileName
      let line = '  * ' + code(formatTime(frame.time)) + '（' + code('Frame ' + frameAt(frame.time, round.fps)) + '）：请先查看本地截图 ' + code(path) + '。'
      if (frame.shapes.length) line += '标注坐标：' + frame.shapes.map(describeShape).join('；') + '。'
      if (frame.note) line += '画面说明：' + frame.note
      lines.push(line)
    }
  }
  lines.push('', '**修改约束（请严格遵守）**：',
    '1. 请先读取上述路径中的参考截图，结合时间段与归一化坐标定位对应代码。',
    '2. 仅修改上述提及的时间段与对应元素，严禁改动未提及时间段的素材排列与全局风格参数。',
    '3. 修改完成后，请列出改动的文件路径与具体参数变化。')
  return lines.join('\n')
}
