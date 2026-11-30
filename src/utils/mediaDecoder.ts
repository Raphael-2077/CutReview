// 这个文件负责在后台读取视频尺寸、抽取时间轴小图、把声音变成可画的高度数组。
// 小图宽度用像素计；波形上限用字节计，调低上限可以减少长视频占用的内存。
const FILMSTRIP_WIDTH = 160;
const WAVEFORM_FILE_LIMIT = 250 * 1024 * 1024;
const MEDIA_WAIT_MS = 30_000;

// 在发出加载或跳转指令前订阅事件，防止缓存命中太快而漏掉通知。切换项目时会取消等待并释放监听器。
function waitFor(video: HTMLVideoElement, event: string, start: () => void, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timeout);
      video.removeEventListener(event, success);
      video.removeEventListener('error', failure);
      signal?.removeEventListener('abort', cancel);
    };
    const success = () => { cleanup(); resolve(); };
    const failure = () => { cleanup(); reject(new Error('视频解码失败，请检查文件或编码格式')); };
    const cancel = () => { cleanup(); reject(new DOMException('已停止读取视频', 'AbortError')); };
    const timeout = window.setTimeout(() => { cleanup(); reject(new Error('视频读取超时')); }, MEDIA_WAIT_MS);
    if (signal?.aborted) { cancel(); return; }
    video.addEventListener(event, success);
    video.addEventListener('error', failure);
    signal?.addEventListener('abort', cancel, { once: true });
    try { start(); } catch (error) { cleanup(); reject(error); }
  });
}

// 后台播放器只为取帧服务。切换文件或完成导出后断开视频源，浏览器才会释放解码器。
export function releaseVideo(video: HTMLVideoElement) {
  video.pause();
  video.removeAttribute('src');
  video.load();
}

// metadataOnly 为真时只等尺寸与时长；截图时多等第一帧可绘制，保证在第零秒也能取到画面。
export async function openVideo(url: string, metadataOnly = false, signal?: AbortSignal) {
  const video = document.createElement('video');
  video.preload = metadataOnly ? 'metadata' : 'auto';
  video.playsInline = true;
  video.muted = true;
  try {
    await waitFor(video, metadataOnly ? 'loadedmetadata' : 'loadeddata', () => { video.src = url; }, signal);
    // 浏览器录制的 WebM 可能没写总时长。向结尾探测一次，再跳回开头，得到可审片的时间范围。
    if (!Number.isFinite(video.duration)) {
      await waitFor(video, 'seeked', () => { video.currentTime = 1e10; }, signal);
      await waitFor(video, 'seeked', () => { video.currentTime = 0; }, signal);
    }
    if (!video.videoWidth || !video.videoHeight || !(video.duration > 0 && Number.isFinite(video.duration))) {
      throw new Error('视频尺寸或时长无效，无法打开此文件');
    }
    return video;
  } catch (error) {
    releaseVideo(video);
    throw error;
  }
}

// 加载某个本地文件时，先取它的真实像素尺寸和时长，以便舞台、刻度尺和导出的 PNG 使用同一比例。
export async function readVideoMetadata(url: string) {
  const video = await openVideo(url, true);
  try {
    return { width: video.videoWidth, height: video.videoHeight, duration: video.duration };
  } finally { releaseVideo(video); }
}

// 等浏览器确认指定位置已经解码，才允许画图。末尾略向内取值可保留最后一帧。
export async function seekFrame(video: HTMLVideoElement, seconds: number, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const target = Math.max(0, Math.min(seconds, video.duration - 0.000001));
  if (!video.seeking && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && Math.abs(video.currentTime - target) < 0.000001) return;
  await waitFor(video, 'seeked', () => { video.currentTime = target; }, signal);
}

// 一条原视频轨共用这个后台播放器和小画布。时间轴交来的是当前缺图的秒数，每做好一张就送回缓存。
export function createFilmstripDecoder(url: string, onFrame: (time: number, dataUrl: string) => void) {
  const controller = new AbortController();
  const { signal } = controller;
  const canvas = document.createElement('canvas');
  let video: HTMLVideoElement | null = null;
  let pending: number[] = [];
  let activeTime: number | undefined;
  let reading = false;

  // 每次只跳到一个位置，让这一帧解码完成。缩放或平移只替换后续任务，当前帧仍可留给下次回看。
  async function readVisibleFrames() {
    if (reading || !pending.length || signal.aborted) return;
    reading = true;
    try {
      if (!video) {
        const opened = await openVideo(url, false, signal);
        if (signal.aborted) { releaseVideo(opened); return; }
        video = opened;
        // 让横屏和竖屏的小图都限制在同一长边尺寸，缩放轨道时直接复用原图。
        const scale = FILMSTRIP_WIDTH / Math.max(video.videoWidth, video.videoHeight);
        canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
        canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      while (pending.length) {
        activeTime = pending.pop()!;
        await seekFrame(video, activeTime, signal);
        signal.throwIfAborted();
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        onFrame(activeTime, canvas.toDataURL('image/jpeg', 0.74));
      }
    } catch {
      // 关闭视频或浏览器读取失败时停止这一批；时间轴继续显示已取得的小图，下一次移动可重新请求。
      pending = [];
    } finally {
      activeTime = undefined;
      reading = false;
    }
  }

  return {
    // 屏幕范围变化后，只保留新范围缺少的图片。正在读取的同一秒已经会送回，避免重复排队。
    setVisibleTimes(times: number[]) {
      // 倒序摆放后，从末尾取一张恰好仍按画面从左到右填图，长片也无需反复挪动剩下的整列。
      pending = times.filter(time => time !== activeTime).reverse();
      void readVisibleFrames();
    },
    // 换文件或离开时间轴时立即停止等待事件，断开文件连接以释放浏览器解码器。
    dispose() {
      controller.abort();
      pending = [];
      if (video) releaseVideo(video);
    },
  };
}

// 每个采样格取所有声道中最高的音量。先检查文件大小；无声轨或无法解码时让时间轴显示一条细线。
export async function decodeWaveform(file: File, signal: AbortSignal): Promise<{samples: Float32Array | null; label?: string}> {
  if (file.size > WAVEFORM_FILE_LIMIT) return { samples: null, label: '大文件已跳过波形解码' };
  let context: AudioContext | undefined;
  try {
    signal.throwIfAborted();
    context = new AudioContext({ sampleRate: 8000 });
    const bytes = await file.arrayBuffer();
    signal.throwIfAborted();
    const sound = await context.decodeAudioData(bytes);
    signal.throwIfAborted();
    if (!sound.length || !sound.numberOfChannels) return { samples: null, label: '无音轨' };
    const count = Math.min(sound.length, 65536, Math.max(1024, Math.ceil(sound.duration * 180)));
    const samples = new Float32Array(count);
    for (let channel = 0; channel < sound.numberOfChannels; channel++) {
      const data = sound.getChannelData(channel);
      for (let bin = 0; bin < count; bin++) {
        const start = Math.floor(bin * data.length / count);
        const end = Math.floor((bin + 1) * data.length / count);
        for (let i = start; i < end; i += Math.max(1, Math.floor((end - start) / 150))) {
          samples[bin] = Math.max(samples[bin], Math.abs(data[i]));
        }
      }
    }
    return { samples };
  } catch {
    signal.throwIfAborted();
    return { samples: null, label: '无音轨' };
  } finally {
    if (context && context.state !== 'closed') await context.close();
  }
}
