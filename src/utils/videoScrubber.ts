// 负责让主预览视频跟随游标。每次只解码一个位置，鼠标移得再快也只记住最新目标。
// 需要调整停手后多久看清准确画面、多久检查一次丢失的完成通知，可以改下面两个毫秒数。
const SETTLE_MS = 90       // 停止移动多少毫秒后精确落帧；调小会更早切回原清，调大可减少连续快拖时的解码。
const SEEK_WATCHDOG_MS = 220 // 调小会更早检查浏览器漏掉的通知，正常解码完成时无需等待。
const FAST_TOLERANCE_SECONDS = 0.001
const EXACT_TOLERANCE_SECONDS = 0.000001

export type SeekOptions = { scrubbing?: boolean; fast?: boolean; deferSeek?: boolean }
export type ScrubberCallbacks = {
  onFrameDecoded?: (renderedTime: number, video: HTMLVideoElement) => void
  onIdle?: (renderedTime: number) => void
  onSeekingChange?: (seeking: boolean) => void
}

// 每次打开一段真实视频时创建一个控制器；切换视频时由调用方销毁，计时器只服务当前视频。
export function createVideoScrubber(video: HTMLVideoElement, callbacks?: ScrubberCallbacks) {
  let player: HTMLVideoElement | null = video
  let inFlight = false
  let pendingTime: number | null = null
  let pendingFast = false
  let pendingDeferred = false
  let lastSeekWasFast = false
  let settleTimer: number | undefined
  let watchdog: number | undefined

  // 浏览器一般会用 seeked 通知画面已定位。如果漏掉通知，再检查一次播放器是否真的空闲。
  function watchCompletion() {
    if (watchdog === undefined) watchdog = window.setTimeout(checkCompletion, SEEK_WATCHDOG_MS)
  }

  // 主画面已经在目标位置时通知预览层收起代理图。这也涵盖拖出后又回到原处、浏览器不会发出定位事件的情况。
  function notifyIdle(time: number) {
    callbacks?.onIdle?.(time)
    callbacks?.onSeekingChange?.(false)
  }

  // 解码器空闲时才取走最新目标。快拖优先跳到附近可直接显示的关键帧，其他操作精确定位。
  function decodeLatest() {
    const video = player
    if (!video || pendingTime === null || pendingDeferred || video.error) return
    if (inFlight || video.seeking || video.readyState === 0) {
      callbacks?.onSeekingChange?.(true)
      if (inFlight || video.seeking) watchCompletion()
      return
    }
    const target = pendingTime
    const fast = pendingFast && typeof video.fastSeek === 'function'
    pendingTime = null
    // 快拖可合并相差一毫秒的目标；精确定位只忽略数值微差，因为不足一毫秒也可能跨入下一帧。
    // 从关键帧快跳切回精确定位时，即使浏览器读回的秒数相同，也要让它重新解码目标帧。
    const tolerance = pendingFast ? FAST_TOLERANCE_SECONDS : EXACT_TOLERANCE_SECONDS
    if ((fast || !lastSeekWasFast) && Math.abs(video.currentTime - target) <= tolerance) {
      // 若刚好在真帧解出、屏幕还没刷新时松手，重复定位只报告就绪，保留视口等这帧显示的机会。
      notifyIdle(video.currentTime)
      return
    }
    inFlight = true
    lastSeekWasFast = fast
    callbacks?.onSeekingChange?.(true)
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
    const video = player
    window.clearTimeout(watchdog)
    watchdog = undefined
    if (!video || video.error) return
    if (video.seeking) {
      watchCompletion()
      return
    }
    inFlight = false
    // 先记录刚落下的真实画面，再决定是否跳下一帧；给播放器赋新秒数后，currentTime 就不再代表这张画面。
    callbacks?.onFrameDecoded?.(video.currentTime, video)
    if (!inFlight && pendingTime === null && !video.seeking) notifyIdle(video.currentTime)
    else if (!pendingDeferred) decodeLatest()
  }

  // 每次拖动都覆盖旧目标；快拖后短暂停手会自动精确定位。松手、逐帧或播放会取消该延时。
  function seek(time: number, options?: SeekOptions) {
    if (!player || player.error) return
    window.clearTimeout(settleTimer)
    const fast = !!(options?.scrubbing && options.fast)
    pendingTime = time
    // 有代理覆盖时，拖动只更新最后的目标。即使上一个真帧正好落下，也要等停手再启动精确解码。
    pendingDeferred = !!(options?.scrubbing && options.deferSeek)
    pendingFast = fast && !pendingDeferred
    if (fast || pendingDeferred) settleTimer = window.setTimeout(() => seek(time), SETTLE_MS)
    if (pendingDeferred) callbacks?.onSeekingChange?.(true)
    else decodeLatest()
  }

  video.addEventListener('seeked', checkCompletion)
  video.addEventListener('loadedmetadata', decodeLatest)
  return {
    seek,
    // 开始播放前可用它检查目标帧是否已就绪，防止旧画面的时间反过来拉走游标。
    isSeeking: () => !!player && !player.error && (inFlight || pendingTime !== null || player.seeking),
    dispose() {
      window.clearTimeout(settleTimer)
      window.clearTimeout(watchdog)
      player?.removeEventListener('seeked', checkCompletion)
      player?.removeEventListener('loadedmetadata', decodeLatest)
      pendingTime = null
      player = null
      callbacks = undefined
    }
  }
}
