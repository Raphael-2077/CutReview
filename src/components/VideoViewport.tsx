// 画面舞台按原片比例居中，尺寸变化后同步调整标注画板。播放器、演示时钟及区间循环都在这里运行。
// 舞台的留白在容器的 px-2、py-1 上调整，不会进入导出图片。
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useReview } from '../store/useReviewStore';
import { drawDemoFrame } from '../utils/demoGenerator';
import AnnotationOverlay from './AnnotationOverlay';

export default function VideoViewport() {
  const review = useReview();
  const { round, mediaUrl, isDemo, playing, speed, muted, currentTime, videoRef, previewScrubber } = review;
  const latest = useRef(review);
  latest.current = review;
  const stage = useRef<HTMLDivElement>(null);
  const demo = useRef<HTMLCanvasElement>(null);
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
        : <video ref={videoRef} src={mediaUrl ?? undefined} muted={muted} playsInline preload="auto" className="block h-full w-full"
          onError={() => { setMessage('当前浏览器无法解码此视频，请切换到其他文件。'); latest.current.setPlaying(false); }} />}
      {width > 0 && height > 0 && <AnnotationOverlay key={round.videoFile + round.roundNumber} width={width} height={height} />}
      {message && <div role="status" className="pointer-events-none absolute inset-x-4 bottom-4 rounded-lg bg-black/80 px-3 py-2 text-center text-xs text-white">{message}</div>}
    </div>
  </div>;
}
