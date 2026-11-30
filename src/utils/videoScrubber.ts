// 负责让主预览视频跟随游标。每次只解码一个位置，鼠标移得再快也只记住最新目标。
// 需要调整停手后多久看清准确画面、多久检查一次丢失的完成通知，可以改下面两个毫秒数。
const SETTLE_MS = 70       // 调小会更早切回精确画面，调大会给连续快拖留出更多时间。
const SEEK_WATCHDOG_MS = 220 // 调小会更早检查浏览器漏掉的通知，正常解码完成时无需等待。
const FAST_TOLERANCE_SECONDS = 0.001
const EXACT_TOLERANCE_SECONDS = 0.000001

export type SeekOptions = { scrubbing?: boolean; fast?: boolean }

// 每次打开一段真实视频时创建一个控制器；切换视频时由调用方销毁，计时器只服务当前视频。
export function createVideoScrubber(video: HTMLVideoElement) {
  let inFlight = false
  let pendingTime: number | null = null
  let pendingFast = false
  let lastSeekWasFast = false
  let settleTimer: number | undefined
  let watchdog: number | undefined

  // 浏览器一般会用 seeked 通知画面已定位。如果漏掉通知，再检查一次播放器是否真的空闲。
  function watchCompletion() {
    if (watchdog === undefined) watchdog = window.setTimeout(checkCompletion, SEEK_WATCHDOG_MS)
  }

  // 解码器空闲时才取走最新目标。快拖优先跳到附近可直接显示的关键帧，其他操作精确定位。
  function decodeLatest() {
    if (pendingTime === null || video.readyState === 0 || video.error) return
    if (inFlight || video.seeking) {
      watchCompletion()
      return
    }
    const target = pendingTime
    const fast = pendingFast && typeof video.fastSeek === 'function'
    pendingTime = null
    // 快拖可合并相差一毫秒的目标；精确定位只忽略数值微差，因为不足一毫秒也可能跨入下一帧。
    // 从关键帧快跳切回精确定位时，即使浏览器读回的秒数相同，也要让它重新解码目标帧。
    const tolerance = pendingFast ? FAST_TOLERANCE_SECONDS : EXACT_TOLERANCE_SECONDS
    if ((fast || !lastSeekWasFast) && Math.abs(video.currentTime - target) <= tolerance) return
    inFlight = true
    lastSeekWasFast = fast
    if (fast) {
      try {
        video.fastSeek(target)
      } catch {
        // 有些视频格式不支持关键帧快跳，仍可用同一个解码器精确定位。
        lastSeekWasFast = false
        video.currentTime = target
      }
    } else {
      video.currentTime = target
    }
    watchCompletion()
  }

  // 当前帧完成后立即追到最新位置。即使已经超时，只要浏览器仍在解码就继续等，不打断画面。
  function checkCompletion() {
    window.clearTimeout(watchdog)
    watchdog = undefined
    if (video.error) return
    if (video.seeking) {
      watchCompletion()
      return
    }
    inFlight = false
    decodeLatest()
  }

  // 每次拖动都覆盖旧目标；快拖后短暂停手会自动精确定位。松手、逐帧或播放会取消该延时。
  function seek(time: number, options?: SeekOptions) {
    window.clearTimeout(settleTimer)
    const fast = !!(options?.scrubbing && options.fast)
    pendingTime = time
    pendingFast = fast
    decodeLatest()
    if (fast) settleTimer = window.setTimeout(() => seek(time), SETTLE_MS)
  }

  video.addEventListener('seeked', checkCompletion)
  video.addEventListener('loadedmetadata', decodeLatest)
  return {
    seek,
    // 开始播放前可用它检查目标帧是否已就绪，防止旧画面的时间反过来拉走游标。
    isSeeking: () => !video.error && (inFlight || pendingTime !== null || video.seeking),
    dispose() {
      window.clearTimeout(settleTimer)
      window.clearTimeout(watchdog)
      video.removeEventListener('seeked', checkCompletion)
      video.removeEventListener('loadedmetadata', decodeLatest)
    }
  }
}
