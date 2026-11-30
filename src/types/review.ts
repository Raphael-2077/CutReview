// review.json 使用这些字段记录一轮修改。时间统一保存为秒，切换帧率后仍指向同一画面。
export type AccentColorKey = 'blue' | 'orange' | 'red' | 'mint' | 'purple'
export type BrushColorHex = '#FF3B30' | '#FFFFFF' | '#FFD60A'
export type DrawTool = 'select' | 'box' | 'arrow'

// 位置用画面宽高的比例表示。左上角是 (0, 0)，右下角是 (1, 1)，窗口缩放不会移位。
type ShapeBadge = { id: string; index: number; color: BrushColorHex }
export type CanvasShape =
  | ShapeBadge & { type: 'box'; x: number; y: number; w: number; h: number }
  | ShapeBadge & { type: 'arrow'; x1: number; y1: number; x2: number; y2: number }

export interface ReferenceFrame {
  id: string
  time: number
  frameIndex: number
  note: string
  shapes: CanvasShape[]
  exportedFileName?: string
  thumbnailDataUrl?: string
}

export interface ReviewItem {
  id: string
  color: AccentColorKey
  startTime: number
  endTime: number
  tags: string[]
  requirement: string
  frames: ReferenceFrame[]
  createdAt: number
}

// 每一轮对应一个视频。轮次文件内保存相对路径，项目整体搬家后仍能找到视频。
export interface ReviewRoundData {
  schemaVersion: 1
  roundNumber: number
  videoFile: string
  videoWidth: number
  videoHeight: number
  fps: number
  fpsSource: 'parsed' | 'manual' | 'fallback'
  duration: number
  templateName: string
  updatedAt: string
  items: ReviewItem[]
}
