// 保存参考帧时，独立播放器在后台跳到该帧，将原画和编号标注合成 PNG 的画布。
// 标注粗细与画幅长边成比例；下方 drawShapes 里的尺寸控制导出效果，预览与导出共用箭头方向和角标位置。
import type { BrushColorHex, CanvasShape } from '../types/review';
import { DEMO_HEIGHT, DEMO_WIDTH, drawDemoFrame } from './demoGenerator';
import { openVideo, releaseVideo, seekFrame } from './mediaDecoder';

export function haloColor(color: BrushColorHex) {
  return color === '#FF3B30' ? 'rgba(255,255,255,.9)' : 'rgba(0,0,0,.75)';
}

// 箭头的翼从终点向后展开。在竖屏和横屏上均以实际像素求方向，短箭头的头部也不会长过箭杆。
export function arrowHead(x1: number, y1: number, x2: number, y2: number, head: number) {
  const direction = Math.atan2(y2 - y1, x2 - x1);
  const size = Math.min(Math.hypot(x2 - x1, y2 - y1) * 0.65, head);
  const backX = x2 - Math.cos(direction) * size, backY = y2 - Math.sin(direction) * size;
  const wingX = Math.sin(direction) * size * 0.45, wingY = -Math.cos(direction) * size * 0.45;
  return { backX, backY, leftX: backX + wingX, leftY: backY + wingY, rightX: backX - wingX, rightY: backY - wingY };
}

// 角标贴在框的左上或箭头起点旁；靠近画面顶边时向下放置，靠近右边时向左避让。
export function badgePosition(shape: CanvasShape, width: number, height: number, size: number) {
  const anchorX = shape.type === 'box' ? shape.x : shape.x1;
  const anchorY = shape.type === 'box' ? shape.y : shape.y1;
  return {
    x: Math.max(0, Math.min(width - size, anchorX * width)),
    y: Math.max(0, Math.min(height - size, anchorY * height >= size ? anchorY * height - size : anchorY * height)),
  };
}

// 按原片像素作画。先打反差底线、再描主色，最后叠加编号，这样白色画面上的白笔和暗画面上的红笔也能辨认。
function drawShapes(ctx: CanvasRenderingContext2D, shapes: CanvasShape[], w: number, h: number) {
  const unit = Math.max(w, h) / 1000;
  const line = Math.max(3, Math.round(unit * 3.2));
  const halo = Math.max(2, Math.round(unit * 2.4));
  const head = Math.max(16, Math.round(unit * 18));
  const badge = Math.max(24, Math.round(unit * 26));
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  for (const shape of shapes) {
    for (const outline of [true, false]) {
      const color = outline ? haloColor(shape.color) : shape.color;
      ctx.strokeStyle = color; ctx.fillStyle = color; ctx.lineWidth = outline ? line + halo : line;
      if (shape.type === 'box') {
        ctx.strokeRect(shape.x * w, shape.y * h, shape.w * w, shape.h * h);
      } else {
        const x = shape.x2 * w, y = shape.y2 * h;
        const tri = arrowHead(shape.x1 * w, shape.y1 * h, x, y, head);
        ctx.beginPath(); ctx.moveTo(shape.x1 * w, shape.y1 * h); ctx.lineTo(tri.backX, tri.backY); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(tri.leftX, tri.leftY); ctx.lineTo(tri.rightX, tri.rightY); ctx.closePath();
        ctx.fill();
        if (outline) { ctx.lineWidth = halo; ctx.stroke(); }
      }
    }
    const { x, y } = badgePosition(shape, w, h, badge);
    ctx.fillStyle = shape.color;
    ctx.beginPath(); ctx.roundRect(x, y, badge, badge, Math.round(unit * 6)); ctx.fill();
    ctx.lineWidth = Math.max(1, unit); ctx.strokeStyle = haloColor(shape.color); ctx.stroke();
    ctx.fillStyle = shape.color === '#FF3B30' ? '#fff' : '#000';
    ctx.font = 'bold ' + Math.max(15, Math.round(unit * 16)) + 'px Consolas, monospace';
    ctx.textBaseline = 'middle'; ctx.textAlign = 'center'; ctx.fillText(String(shape.index), x + badge / 2, y + badge / 2);
  }
}

// 一个批次共用后台播放器，按请求顺序取帧，防止多次跳转把上一张截图的画面覆盖。
// 没有 maxWidth 时导出原分辨率；右侧工单只传缩略图宽度，使用同一套坐标与字号等比缩小。
export async function createFrameRenderer(url: string | null) {
  const controller = new AbortController();
  const video = url ? await openVideo(url, false, controller.signal) : null;
  const width = video?.videoWidth ?? DEMO_WIDTH, height = video?.videoHeight ?? DEMO_HEIGHT;
  let queue = Promise.resolve();
  return {
    render(time: number, shapes: CanvasShape[], maxWidth?: number): Promise<HTMLCanvasElement> {
      const job = queue.then(async () => {
        controller.signal.throwIfAborted();
        if (video) await seekFrame(video, time, controller.signal);
        const canvas = document.createElement('canvas');
        const scale = Math.min(1, (maxWidth ?? width) / width);
        canvas.width = Math.max(1, Math.round(width * scale));
        canvas.height = Math.max(1, Math.round(height * scale));
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('无法创建参考帧画布');
        ctx.scale(canvas.width / width, canvas.height / height);
        if (video) ctx.drawImage(video, 0, 0, width, height);
        else drawDemoFrame(ctx, time, width, height);
        drawShapes(ctx, shapes, width, height);
        return canvas;
      });
      queue = job.then(() => {}, () => {});
      return job;
    },
    dispose() {
      controller.abort();
      if (video) releaseVideo(video);
    },
  };
}
