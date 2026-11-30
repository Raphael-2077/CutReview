// 时间条、截图文件名和工单共用这套换算。先四舍五入到百分秒，再拆分，保证分钟正确进位。
export function formatTime(seconds: number) {
  const total = Math.round(Math.max(0, seconds) * 100)
  const two = (n: number) => String(n).padStart(2, '0')
  return two(Math.floor(total / 6000)) + ':' + two(Math.floor(total / 100) % 60) + '.' + two(total % 100)
}

// 从第 0 帧开始计数，帧号取与当前播放时间最接近的整数。
export const frameAt = (seconds: number, fps: number) => Math.round(seconds * fps)

export function frameFileName(sequence: number, seconds: number) {
  return String(sequence).padStart(2, '0') + '_' + formatTime(seconds).replace(':', 'm').replace('.', 's') + '.png'
}
