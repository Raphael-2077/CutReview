// 负责用户授权目录后的全部本地读写。视频扫描深度、忽略目录和自动保存间隔在这里调整。
import { BRUSH_COLORS, COLOR_KEYS } from '../constants/palette'
import type { CanvasShape, ReferenceFrame, ReviewItem, ReviewRoundData } from '../types/review'
import { createFrameRenderer } from './canvasExport'
import { withFrameNames } from './promptCompiler'

export const AUTOSAVE_MS = 800
const SCAN_DEPTH = 3
const ignored = new Set(['.review', '.git', 'node_modules', 'dist', 'build'])
export interface WorkspaceVideo { path: string; handle: FileSystemFileHandle; modified: number }

// 浏览器只记住目录句柄（再次申请访问的凭据）。重新打开页面仍由用户点击按钮恢复授权。
async function openHandleDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('cutreview_db', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('handles')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

export async function lastWorkspace(): Promise<FileSystemDirectoryHandle | null> {
  const db = await openHandleDatabase()
  try {
    return await new Promise<FileSystemDirectoryHandle | null>((resolve, reject) => {
      const request = db.transaction('handles').objectStore('handles').get('lastWorkspace')
      request.onsuccess = () => resolve(request.result ?? null)
      request.onerror = () => reject(request.error)
    })
  } finally { db.close() }
}

export async function rememberWorkspace(root: FileSystemDirectoryHandle) {
  const db = await openHandleDatabase()
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('handles', 'readwrite')
      tx.objectStore('handles').put(root, 'lastWorkspace')
      tx.oncomplete = () => resolve()
      tx.onabort = tx.onerror = () => reject(tx.error)
    })
  } finally { db.close() }
}

// 只读目录中的文件信息，将最近导出的视频排在最前，跳过构建缓存和审片输出目录。
export async function scanVideos(root: FileSystemDirectoryHandle) {
  const videos: WorkspaceVideo[] = []
  async function visit(dir: FileSystemDirectoryHandle, prefix: string, depth: number) {
    for await (const entry of dir.values()) {
      const path = prefix + entry.name
      if (entry.kind === 'directory') {
        if (depth < SCAN_DEPTH && !ignored.has(entry.name)) await visit(entry, path + '/', depth + 1)
      } else if (/\.(mp4|mov|webm)$/i.test(entry.name)) {
        videos.push({ path, handle: entry, modified: (await entry.getFile()).lastModified })
      }
    }
  }
  await visit(root, '', 0)
  return videos.sort((a, b) => b.modified - a.modified || a.path.localeCompare(b.path))
}

// 新项目还没有 .review 目录属于正常情况；权限、磁盘错误则交给界面提示。
export async function listRounds(root: FileSystemDirectoryHandle) {
  let review: FileSystemDirectoryHandle
  try { review = await root.getDirectoryHandle('.review') }
  catch (error) {
    if (error instanceof DOMException && error.name === 'NotFoundError') return []
    throw error
  }
  const numbers: number[] = []
  for await (const entry of review.values()) {
    const match = /^round-([1-9]\d*)$/.exec(entry.name)
    if (entry.kind === 'directory' && match) numbers.push(Number(match[1]))
  }
  return numbers.sort((a, b) => a - b)
}

async function roundDirectory(root: FileSystemDirectoryHandle, n: number, create = false) {
  const review = await root.getDirectoryHandle('.review', { create })
  return review.getDirectoryHandle('round-' + n, { create })
}

// 把磁盘里的工单恢复到界面前先核对字段。文件损坏时提示具体轮次，避免把旧内容覆写成空工单。
const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
function validShape(shape: CanvasShape) {
  if (!shape || typeof shape.id !== 'string' || !Number.isInteger(shape.index) || !BRUSH_COLORS.includes(shape.color)) return false
  if (shape.type === 'box') return [shape.x, shape.y, shape.w, shape.h].every(isNumber)
  return shape.type === 'arrow' && [shape.x1, shape.y1, shape.x2, shape.y2].every(isNumber)
}

function validFrame(frame: ReferenceFrame) {
  return frame && typeof frame.id === 'string' && isNumber(frame.time) && isNumber(frame.frameIndex) &&
    typeof frame.note === 'string' && Array.isArray(frame.shapes) && frame.shapes.every(validShape)
}

function validItem(item: ReviewItem) {
  return item && typeof item.id === 'string' && COLOR_KEYS.includes(item.color) &&
    isNumber(item.startTime) && isNumber(item.endTime) && isNumber(item.createdAt) &&
    typeof item.requirement === 'string' && Array.isArray(item.tags) && item.tags.every(t => typeof t === 'string') &&
    Array.isArray(item.frames) && item.frames.every(validFrame)
}

export async function loadRound(root: FileSystemDirectoryHandle, n: number): Promise<ReviewRoundData> {
  const dir = await roundDirectory(root, n)
  const handle = await dir.getFileHandle('review.json')
  const json = await (await handle.getFile()).text()
  const unreadable = new Error('Round ' + n + ' 的 review.json 格式无法读取，请检查该轮文件。')
  let data: ReviewRoundData
  try { data = JSON.parse(json) } catch { throw unreadable }
  if (!data || data.schemaVersion !== 1 || data.roundNumber !== n || !Array.isArray(data.items) ||
      !data.items.every(validItem) || typeof data.videoFile !== 'string' || typeof data.templateName !== 'string' ||
      ![data.duration, data.videoWidth, data.videoHeight, data.fps].every(v => isNumber(v) && v > 0)) throw unreadable
  return data
}

// 浏览器先写临时内容，close 成功后才替换原文件。磁盘写入失败时放弃这次写入。
async function writeFile(dir: FileSystemDirectoryHandle, name: string, body: string | Blob) {
  const file = await dir.getFileHandle(name, { create: true })
  const writer = await file.createWritable()
  try {
    await writer.write(body)
    await writer.close()
  } catch (error) {
    await writer.abort().catch(() => {})
    throw error
  }
}

export async function writeRound(root: FileSystemDirectoryHandle, round: ReviewRoundData) {
  const dir = await roundDirectory(root, round.roundNumber, true)
  // 缩略图只给界面预览，保存坐标和时间即可重建，避免 JSON 里堆积大量图片。
  const json = JSON.stringify(round, (key, value) => key === 'thumbnailDataUrl' ? undefined : value, 2)
  await writeFile(dir, 'review.json', json)
}

// 显式保存时用单个独立播放器依次取原图，避免打断预览或同时在内存中堆积多张大图。
// 新图和 JSON 都写好后，才清理本轮 frames 子目录里已经不再引用的旧 PNG。
export async function exportRound(root: FileSystemDirectoryHandle, round: ReviewRoundData, url: string) {
  const named = withFrameNames(round)
  const dir = await roundDirectory(root, named.roundNumber, true)
  const framesDir = await dir.getDirectoryHandle('frames', { create: true })
  const frames = named.items.flatMap(item => item.frames).sort((a, b) => a.time - b.time)
  const referenced = new Set(frames.map(frame => frame.exportedFileName))
  if (frames.length) {
    const renderer = await createFrameRenderer(url)
    try {
      for (const frame of frames) {
        const canvas = await renderer.render(frame.time, frame.shapes)
        const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(
          result => result ? resolve(result) : reject(new Error('截图编码失败，请重试。')), 'image/png'
        ))
        await writeFile(framesDir, frame.exportedFileName!, blob)
      }
    } finally { renderer.dispose() }
  }
  await writeRound(root, named)
  for await (const entry of framesDir.values()) {
    if (entry.kind === 'file' && /\.png$/i.test(entry.name) && !referenced.has(entry.name)) {
      await framesDir.removeEntry(entry.name)
    }
  }
  return named
}
