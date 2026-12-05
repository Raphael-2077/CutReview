// 画面舞台按原片比例居中。快拖时用缓存画面跟随游标，播放器追上后切回原片，标注始终在最上层。
// 可在下面调整切换画面的时间阈值。舞台留白在容器的 px-2、py-1 上调整，不会进入导出图片。
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useReview } from '../store/useReviewStore';
import { drawDemoFrame } from '../utils/demoGenerator';
import AnnotationOverlay from './AnnotationOverlay';

// 代理至少要比原片更接近游标 80 毫秒或两帧才切入。增大阈值会保留更多原清画面。
const MIN_PROXY_ADVANTAGE_SECONDS = 0.08;
const MIN_PROXY_ADVANTAGE_FRAMES = 2;
// 最近的代理离游标超过两秒或两个预抽间隔时放弃使用。调小会减少远处画面的出现。
const MIN_DISTANCE_LIMIT_SECONDS = 2;
const DISTANCE_LIMIT_INTERVALS = 2;
// 浏览器有时不会为暂停的视频报告画面已显示，最多等约两次 60Hz 刷新就撤下代理。
const PRESENTATION_TIMEOUT_MS = 34;

export default function VideoViewport() {
  const review = useReview();
  const { round, mediaUrl, isDemo, playing, speed, muted, currentTime, videoRef, previewScrubber,
    mediaProxy, scrubMode, previewCallbacks } = review;
  const latest = useRef(review);
  latest.current = review;
  const stage = useRef<HTMLDivElement>(null);
  const demo = useRef<HTMLCanvasElement>(null);
  const proxyCanvasRef = useRef<HTMLCanvasElement>(null);
  const lastRenderedVideoTimeRef = useRef<number | null>(null);
  const lastDrawnBitmapRef = useRef<ImageBitmap | null>(null);
  const refreshProxyRef = useRef<(() => void) | null>(null);
  const [area, setArea] = useState({ w: 0, h: 0 });
  const [message, setMessage] = useState('');
  // 横屏通常受宽度限制，竖屏通常受高度限制。取两种缩放比例的小值，画面四边都能看见。
  const ratio = Math.min(area.w / round.videoWidth, area.h / round.videoHeight);
  const width = round.videoWidth * ratio, height = round.videoHeight * ratio;
  useLayoutEffect(() => {
    const box = stage.current!;
    const measure = () => {
      const css = getComputedStyle(box);
      setArea({ w: Math.max(0, box.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight)),
        h: Math.max(0, box.clientHeight - parseFloat(css.paddingTop) - parseFloat(css.paddingBottom)) });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, []);

  // 每次打开原片只安装一次监听。游标移动、解码完成和缓存增加都能在下一次屏幕绘制前更新同一张画布。
  useLayoutEffect(() => {
    lastRenderedVideoTimeRef.current = null;
    lastDrawnBitmapRef.current = null;
    const video = videoRef.current;
    const canvas = proxyCanvasRef.current;
    if (isDemo || !video || !canvas) return;
    const ctx = canvas.getContext('2d');
    let cancelPresentationWait: (() => void) | undefined;

    // 解码完成通知可能早于屏幕合成。保持当前代理，等浏览器报告新视频帧、下一次屏幕刷新或超时。
    // 三种通知只用最早的一个。重新拖动或换片会撤销旧通知，避免它把新代理意外隐藏。
    const waitForPresentation = () => {
      cancelPresentationWait?.();
      const finish = () => {
        if (cancelPresentationWait !== cancel) return;
        cancel();
        refresh();
      };
      const frame = video.requestVideoFrameCallback?.(finish);
      const animation = requestAnimationFrame(finish);
      const timer = window.setTimeout(finish, PRESENTATION_TIMEOUT_MS);
      const cancel = () => {
        if (frame !== undefined) video.cancelVideoFrameCallback(frame);
        cancelAnimationFrame(animation);
        window.clearTimeout(timer);
        cancelPresentationWait = undefined;
      };
      cancelPresentationWait = cancel;
    };

    // 已经显示代理时，只要它仍比原片更接近游标就继续用。刚要显示时留出两帧余量，避免慢拖反复切换。
    const refresh = () => {
      const state = latest.current;
      const proxy = state.mediaProxy;
      const seeking = previewScrubber.current?.isSeeking();
      if (!proxy || video.error || (state.playing && !video.paused && !seeking)) {
        cancelPresentationWait?.();
        canvas.style.opacity = '0';
        return;
      }
      if (state.scrubMode === 'idle' || !seeking) {
        if (!cancelPresentationWait) canvas.style.opacity = '0';
        return;
      }
      const target = state.currentTime;
      const nearest = proxy.findNearestProxy(target);
      const rendered = lastRenderedVideoTimeRef.current;
      const videoErr = rendered === null ? Infinity : Math.abs(target - rendered);
      const advantage = Math.max(MIN_PROXY_ADVANTAGE_SECONDS, MIN_PROXY_ADVANTAGE_FRAMES / state.round.fps);
      const maxDistance = Math.max(MIN_DISTANCE_LIMIT_SECONDS, proxy.baselineInterval * DISTANCE_LIMIT_INTERVALS);
      const visible = canvas.style.opacity === '1';
      if (!nearest || nearest.distance > maxDistance || nearest.distance + (visible ? 0 : advantage) >= videoErr) {
        if (!cancelPresentationWait) canvas.style.opacity = '0';
        return;
      }
      cancelPresentationWait?.();
      if (!ctx) return;
      // 仅在换到另一张缓存图时复制像素。显示大小由外层原片矩形决定，竖屏、横屏和调整窗口都能对齐。
      const { bitmap } = nearest;
      if (lastDrawnBitmapRef.current !== bitmap) {
        if (canvas.width !== bitmap.width) canvas.width = bitmap.width;
        if (canvas.height !== bitmap.height) canvas.height = bitmap.height;
        ctx.drawImage(bitmap, 0, 0);
        lastDrawnBitmapRef.current = bitmap;
      }
      canvas.style.opacity = '1';
    };

    // 设置 currentTime 的瞬间，屏幕可能还停在上一帧。只在浏览器确认已有画面时记录并顺手缓存。
    const rememberFrame = (time: number) => {
      lastRenderedVideoTimeRef.current = time;
      if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && video.videoWidth > 0) {
        latest.current.mediaProxy?.captureFromVideo(time, video);
      }
    };
    const loaded = () => { rememberFrame(video.currentTime); refresh(); };
    const timeUpdated = () => {
      if (video.seeking) return;
      // 有些浏览器先报告时间变化，随后才报告定位完成。这两个通知之间也要保留正在显示的代理。
      if (canvas.style.opacity === '1' && previewScrubber.current?.isSeeking() && video.currentTime !== lastRenderedVideoTimeRef.current) {
        waitForPresentation();
      }
      lastRenderedVideoTimeRef.current = video.currentTime;
    };
    video.addEventListener('loadeddata', loaded);
    video.addEventListener('timeupdate', timeUpdated);
    refreshProxyRef.current = refresh;
    previewCallbacks.current = {
      onFrameDecoded(time) {
        if (canvas.style.opacity === '1') waitForPresentation();
        rememberFrame(time);
        refresh();
      },
      // 拖回原地时不会产生新的解码通知，也没有等待任务，可以在此立即露出原画面。
      onIdle: refresh,
      onSeekingChange(seeking) {
        if (seeking) cancelPresentationWait?.();
        else refresh();
      },
    };
    return () => {
      cancelPresentationWait?.();
      canvas.style.opacity = '0';
      lastDrawnBitmapRef.current = null;
      previewCallbacks.current = {};
      refreshProxyRef.current = null;
      video.removeEventListener('loadeddata', loaded);
      video.removeEventListener('timeupdate', timeUpdated);
    };
  }, [mediaUrl, isDemo, videoRef, previewScrubber, previewCallbacks]);

  // 拖动期间游标和画布在同一次绘制中更新。若后台刚好补上一张更接近的帧，直接刷新画布即可。
  useLayoutEffect(() => {
    if (!mediaProxy) return;
    const unsubscribe = mediaProxy.subscribeProxy(() => refreshProxyRef.current?.());
    // 小视频可能先报首帧就绪，缓存才创建完成。若播放器仍在这张已确认的画面上，现在补采一次。
    const video = videoRef.current;
    if (video?.paused && !video.seeking && video.currentTime === lastRenderedVideoTimeRef.current &&
        video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && video.videoWidth > 0) {
      mediaProxy.captureFromVideo(video.currentTime, video);
    }
    return unsubscribe;
  }, [mediaProxy, videoRef]);
  useLayoutEffect(() => { refreshProxyRef.current?.(); }, [mediaProxy, currentTime, scrubMode, playing, round.fps]);

  // 演示片按真实的 30 帧素材生成。拖动、逐帧、播放和返回参考帧均只需改变同一秒数。
  useLayoutEffect(() => {
    const canvas = demo.current;
    const ctx = canvas?.getContext('2d');
    if (isDemo && ctx && canvas) drawDemoFrame(ctx, currentTime, canvas.width, canvas.height);
  }, [isDemo, currentTime, round.roundNumber]);

  useEffect(() => { setMessage(''); }, [mediaUrl, isDemo]);
  useEffect(() => {
    if (videoRef.current) { videoRef.current.playbackRate = speed; videoRef.current.muted = muted; }
  }, [speed, muted, mediaUrl, videoRef]);

  // 真片以播放器自己的时间为准，演示片按实际经过的毫秒计算。每到一帧才通知工单和时间轴刷新。
  useEffect(() => {
    const video = videoRef.current;
    const controller = previewScrubber.current;
    if (!playing) { video?.pause(); return; }
    let active = true, animation = 0;
    let needsPlay = !!video;
    let started = performance.now(), baseTime = latest.current.currentTime, lastFrame = -1;
    if (baseTime >= round.duration - 0.000001) {
      baseTime = latest.current.looping && latest.current.selectedItem ? latest.current.selectedItem.startTime : 0;
      controller?.seek(baseTime);
      latest.current.updatePlayback(baseTime);
    }
    if (video) setMessage('');
    const tick = (now: number) => {
      if (!active || !latest.current.playing) return;
      const state = latest.current;
      // 快拖后马上点播放，或循环刚跳回起点时，要等准确画面就绪再播放、读时间。
      if (controller?.isSeeking()) {
        animation = requestAnimationFrame(tick);
        return;
      }
      if (video && needsPlay) {
        needsPlay = false;
        void video.play().catch(error => {
          if (!active || error?.name === 'AbortError') return;
          setMessage('播放失败，请重新播放或检查视频编码。');
          state.setPlaying(false);
          state.resetScrubMode();
        });
      }
      let seconds = video ? video.currentTime : baseTime + (now - started) * state.speed / 1000;
      const loop = state.looping && state.selectedItem;
      if (loop && (seconds >= loop.endTime || seconds < loop.startTime - 0.0001)) {
        seconds = loop.startTime; baseTime = seconds; started = now;
        if (video) {
          controller?.seek(seconds);
          needsPlay = video.paused;
        }
      } else if (seconds >= round.duration || video?.ended) {
        state.updatePlayback(round.duration); state.setPlaying(false); return;
      }
      const frame = Math.floor(seconds * round.fps + 0.000001);
      if (lastFrame !== frame) {
        lastFrame = frame;
        state.updatePlayback(video ? seconds : frame / round.fps);
      }
      animation = requestAnimationFrame(tick);
    };
    animation = requestAnimationFrame(tick);
    return () => { active = false; cancelAnimationFrame(animation); };
  }, [playing, speed, isDemo, mediaUrl, round.duration, round.fps, videoRef, previewScrubber]);

  return <div ref={stage} className="relative flex min-h-0 flex-1 items-center justify-center px-2 py-1">
    <div style={{ width, height }} className="relative overflow-hidden rounded-[6px] bg-black shadow-[0_10px_30px_rgba(0,0,0,0.10)] ring-1 ring-black/[0.12]">
      {isDemo
        ? <canvas ref={demo} aria-label="动态排版演示短片" width={round.videoWidth} height={round.videoHeight} className="block h-full w-full" />
        : <video key={mediaUrl} ref={videoRef} src={mediaUrl ?? undefined} muted={muted} playsInline preload="auto" className="block h-full w-full"
          onError={() => {
            setMessage('当前浏览器无法解码此视频，请切换到其他文件。');
            latest.current.setPlaying(false);
            latest.current.resetScrubMode();
            refreshProxyRef.current?.();
          }} />}
      {!isDemo && <canvas ref={proxyCanvasRef} aria-hidden="true" className="pointer-events-none absolute inset-0 block h-full w-full" style={{ opacity: 0 }} />}
      {width > 0 && height > 0 && <AnnotationOverlay key={round.videoFile + round.roundNumber} width={width} height={height} />}
      {message && <div role="status" className="pointer-events-none absolute inset-x-4 bottom-4 rounded-lg bg-black/80 px-3 py-2 text-center text-xs text-white">{message}</div>}
    </div>
  </div>;
}
