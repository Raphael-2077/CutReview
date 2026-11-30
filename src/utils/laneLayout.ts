// 这个文件为时间轴上的修改区间安排上下位置。每条轨能放多少个区间，由它们的起止时间决定。
import type { ReviewItem } from '../types/review'

// 从最早开始的区间排起。只要前一块已结束，下一块就能复用它的位置；
// 找不到空位才另开一行，因此同一时间需要处理的区间都能看见。
export function layoutLanes(items: ReviewItem[]) {
  const ordered = [...items].sort((a, b) => a.startTime - b.startTime || a.createdAt - b.createdAt)
  const laneEnds: number[] = []
  return ordered.map((item, index) => {
    let lane = laneEnds.findIndex(end => end <= item.startTime)
    if (lane === -1) lane = laneEnds.length
    laneEnds[lane] = item.endTime
    return { item, lane, number: index + 1 }
  })
}
