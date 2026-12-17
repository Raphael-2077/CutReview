// 演示短片完全由画布实时绘制，预览、时间轴小图与导出都使用同一时间生成同一画面。
// 以下尺寸单位是像素，时长单位是秒；章节文案、配色以及初始三条工单都可在本文件调整。
import type { ReviewRoundData } from '../types/review';

export const DEMO_WIDTH = 1280;
export const DEMO_HEIGHT = 720;
const DURATION = 18;
const FPS = 30;
const FIRST_REFERENCE_TIME = 4.5;
const scenes = [
  { paper: '#eeeee5', ink: '#171b1c', accent: '#244fe5', lines: '#c9ccc4', word: 'Motion', italic: 'study.', chapter: 'The human stride' },
  { paper: '#1a2528', ink: '#e6ece0', accent: '#a5ecc4', lines: '#3a484a', word: 'Form', italic: 'in flux.', chapter: 'Weight in motion' },
  { paper: '#ebd9c2', ink: '#301f1a', accent: '#a63722', lines: '#cdbca6', word: 'Tempo', italic: 'shift.', chapter: 'A change of pace' },
];
type Point = [number, number];

// 沿两段等长肢体计算膝盖或肘部的位置。bend 决定关节朝哪边弯，脚落地时腿依然保持人的比例。
function joint(a: Point, b: Point, length: number, bend: number): Point {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const distance = Math.max(0.001, Math.hypot(dx, dy));
  const height = Math.sqrt(Math.max(0, length * length - distance * distance / 4)) * bend;
  return [(a[0] + b[0]) / 2 - dy / distance * height, (a[1] + b[1]) / 2 + dx / distance * height];
}

// 把关节之间的线段画成两端粗细不同的肌肉轮廓，肩、膝、腕会自然连接。
function limb(c: CanvasRenderingContext2D, a: Point, b: Point, start: number, end: number) {
  const angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
  const normalX = -Math.sin(angle), normalY = Math.cos(angle);
  c.beginPath();
  c.moveTo(a[0] + normalX * start, a[1] + normalY * start);
  c.lineTo(b[0] + normalX * end, b[1] + normalY * end);
  c.arc(b[0], b[1], end, angle + Math.PI / 2, angle - Math.PI / 2, true);
  c.lineTo(a[0] - normalX * start, a[1] - normalY * start);
  c.arc(a[0], a[1], start, angle - Math.PI / 2, angle + Math.PI / 2, true);
  c.fill();
}

// 绘制跑者的一次摆臂和跨步；把不同相位的姿势叠排起来，就有连续摄影的运动分解效果。
function runner(c: CanvasRenderingContext2D, x: number, y: number, phase: number, color: string) {
  c.save();
  c.translate(x, y);
  const bounce = Math.cos(phase * 2) * 4;
  const hip: Point = [0, bounce];
  const shoulder: Point = [24, -78 + bounce];
  c.fillStyle = color;
  for (const offset of [Math.PI, 0]) {
    const angle = phase + offset;
    const stride = Math.sin(angle);
    const lift = Math.max(0, Math.cos(angle));
    const ankle: Point = [stride * 91 - lift * 23, 126 - Math.abs(stride) * 27 - lift * 77];
    const knee = joint(hip, ankle, 70, -1);
    limb(c, hip, knee, 17, 9);
    limb(c, knee, ankle, 11, 4);
    c.save();
    c.translate(...ankle);
    c.rotate(0.15 + lift * 0.9);
    c.beginPath();
    c.moveTo(-5, -4); c.quadraticCurveTo(1, -7, 8, 1); c.lineTo(23, 7);
    c.quadraticCurveTo(26, 14, 2, 10); c.lineTo(-7, 7); c.closePath(); c.fill();
    c.restore();
    // 手臂与对侧腿同时向前，肘部总比肩低；换向时不会从人物背后突然翻到头顶。
    const swing = 0.25 + stride * 0.9;
    const elbow: Point = [shoulder[0] - Math.sin(swing) * 44, shoulder[1] + Math.cos(swing) * 44];
    const forearm = 0.95 - stride * 0.45;
    const hand: Point = [elbow[0] + Math.cos(forearm) * 35, elbow[1] - Math.sin(forearm) * 35];
    limb(c, shoulder, elbow, 11, 7);
    limb(c, elbow, hand, 7, 4);
    limb(c, hand, [hand[0] + 7, hand[1] - 5], 5, 4);
  }
  // 躯干、颈部与面部用封闭轮廓连成一个侧影。
  c.translate(0, bounce);
  c.beginPath(); c.moveTo(-15, 3); c.bezierCurveTo(-22, -17, -3, -49, 5, -68);
  c.quadraticCurveTo(11, -93, 35, -89); c.bezierCurveTo(56, -73, 41, -53, 28, -36);
  c.quadraticCurveTo(19, -19, 17, 1); c.quadraticCurveTo(5, 14, -15, 3); c.fill();
  limb(c, [27, -80], [44, -105], 11, 9);
  c.beginPath(); c.moveTo(33, -100); c.bezierCurveTo(13, -125, 32, -145, 52, -139);
  c.quadraticCurveTo(66, -137, 64, -124); c.lineTo(69, -116); c.lineTo(64, -114);
  c.quadraticCurveTo(64, -95, 52, -98); c.lineTo(45, -96); c.closePath(); c.fill();
  c.restore();
}

let silhouetteCanvas: HTMLCanvasElement | undefined;
// 残影先在一张可重复使用的小画布上画好，再把整个人半透明地投到背景。这样关节相连的地方不会出现深色圆斑。
function trailRunner(c: CanvasRenderingContext2D, phase: number, color: string) {
  if (!silhouetteCanvas) {
    silhouetteCanvas = document.createElement('canvas');
    silhouetteCanvas.width = 280; silhouetteCanvas.height = 320;
  }
  const layer = silhouetteCanvas.getContext('2d');
  if (!layer) return;
  layer.clearRect(0, 0, 280, 320);
  runner(layer, 140, 155, phase, color);
  c.drawImage(silhouetteCanvas, -140, -155);
}

// 画人物的四个取景角，跟随最前方的人物移动。短片里这组定位线也是工单要参考的“安全区”。
function focusCorners(c: CanvasRenderingContext2D, x: number, y: number, width: number, height: number) {
  c.beginPath();
  for (const [cx, dx] of [[x, 1], [x + width, -1]]) {
    for (const [cy, dy] of [[y, 1], [y + height, -1]]) {
      c.moveTo(cx + 14 * dx, cy); c.lineTo(cx, cy); c.lineTo(cx, cy + 14 * dy);
    }
  }
  c.stroke();
}

// 根据秒数确定章节与人物姿态。固定用 1280×720 排版，最后整体缩放到传入尺寸，保证时间轴也能看到完整画面。
function paintFrame(c: CanvasRenderingContext2D, time: number, width: number, height: number) {
  const t = Math.max(0, Math.min(DURATION, Math.floor(time * FPS + 0.00001) / FPS));
  const chapter = Math.min(2, Math.floor(t / 6));
  const scene = scenes[chapter];
  c.save();
  c.scale(width / DEMO_WIDTH, height / DEMO_HEIGHT);
  c.fillStyle = scene.paper; c.fillRect(0, 0, DEMO_WIDTH, DEMO_HEIGHT);
  c.strokeStyle = scene.lines; c.lineWidth = 1;
  // 右侧的方格纸与水平运动轨迹随人物移动，标题一侧保留干净的留白。
  c.save(); c.beginPath(); c.rect(610, 85, 619, 510); c.clip();
  c.beginPath();
  for (let x = 610 + (t * 7) % 42; x < 1230; x += 42) { c.moveTo(x, 85); c.lineTo(x, 595); }
  for (let y = 93; y < 596; y += 42) { c.moveTo(610, y); c.lineTo(1230, y); }
  c.stroke();
  const phase = t * 4.1, leadX = 1022 + Math.sin(t * 0.9) * 33;
  for (let i = 4; i >= 0; i--) {
    c.save();
    c.translate(leadX - i * 67, 373); c.scale(1.42, 1.42);
    c.globalAlpha = [1, 0.45, 0.32, 0.20, 0.12][i];
    if (i) trailRunner(c, phase - i * 0.77, scene.accent);
    else runner(c, 0, 0, phase, scene.accent);
    c.restore();
  }
  c.strokeStyle = scene.accent; c.lineWidth = 1.7;
  focusCorners(c, leadX - 96, 155, 220, 385);
  c.restore();

  // 同一组文字贯穿片头、分解动作和节奏变化三章，标题轻微横移，避免每一帧都像静止海报。
  const sans = 'Arial, "Microsoft YaHei", sans-serif';
  const mono = 'Consolas, monospace';
  c.fillStyle = scene.ink; c.strokeStyle = scene.ink; c.lineWidth = 1.4;
  c.beginPath(); c.moveTo(54, 68); c.lineTo(1226, 68); c.moveTo(54, 639); c.lineTo(1226, 639); c.stroke();
  c.font = 'bold 16px ' + mono; c.fillText('LEMO  /  MOTION ARCHIVE', 55, 49);
  c.textAlign = 'right'; c.fillText('SERIES 001     •     KINETIC TYPE', 1225, 49); c.textAlign = 'left';
  c.fillStyle = scene.accent; c.fillRect(56, 120, 8, 23); c.font = 'bold 19px ' + mono;
  c.fillText('FIG. 0' + (chapter + 1) + '     ' + scene.chapter.toUpperCase(), 79, 139);
  c.save(); c.translate(Math.sin(t * 0.8) * 5, 0);
  c.fillStyle = scene.ink; c.font = 'bold 149px ' + sans; c.fillText(scene.word, 45, 325);
  c.font = 'italic 172px Georgia, "Times New Roman", serif'; c.fillText(scene.italic, 51, 465);
  c.restore();
  const labelX = 902 + Math.sin(t * 0.9) * 33;
  c.fillStyle = scene.accent; c.fillRect(labelX, 221, 166, 32);
  c.fillStyle = scene.paper; c.font = 'bold 16px ' + mono; c.fillText('STRIDE  /  0' + (chapter + 1), labelX + 13, 243);
  c.fillStyle = scene.ink; c.font = '16px ' + mono;
  c.fillText('CHAPTER   0' + (chapter + 1) + ' / 03', 56, 577);
  c.fillText('Études de mouvement', 56, 678);
  c.textAlign = 'right'; c.fillText('F ' + String(Math.round(t * FPS)).padStart(3, '0') + '    /    540', 1226, 678);
  c.textAlign = 'left'; c.fillStyle = scene.lines; c.fillRect(610, 575, 618, 3);
  c.fillStyle = scene.accent; c.fillRect(610, 575, 618 * t / DURATION, 3);
  c.restore();
}

let poster: HTMLCanvasElement | undefined;
// 用户停在引导页时预绘首张参考帧。首次点击演示可直接贴上成图，避免首次字体加载和排版阻塞整个工作台。
export function prepareDemoPoster() {
  if (poster) return;
  const canvas = document.createElement('canvas');
  canvas.width = DEMO_WIDTH; canvas.height = DEMO_HEIGHT;
  const context = canvas.getContext('2d');
  if (!context) return;
  paintFrame(context, FIRST_REFERENCE_TIME, DEMO_WIDTH, DEMO_HEIGHT);
  poster = canvas;
}

// 首帧、工单缩略图与导出共享原尺寸底图；播放到其他时刻仍按该时刻的运动数据实时绘制。
export function drawDemoFrame(c: CanvasRenderingContext2D, time: number, width: number, height: number) {
  if (Math.abs(time - FIRST_REFERENCE_TIME) < 0.000001) {
    prepareDemoPoster();
    if (poster) { c.drawImage(poster, 0, 0, width, height); return; }
  }
  paintFrame(c, time, width, height);
}

// 每半秒一拍，叠加较弱的反拍和固定的高频起伏。波形不依赖随机数，因此来回拖动的图案完全一致。
export const demoWaveform = Float32Array.from({ length: 3600 }, (_, i) => {
  const time = DURATION * i / 3600;
  const beat = Math.exp(-(time % 0.5) * 12);
  const offbeat = Math.exp(-((time + 0.25) % 0.5) * 18);
  return (0.13 + beat * 0.72 + offbeat * 0.33) * (0.55 + 0.45 * Math.abs(Math.sin(i * 1.73)));
});

// 每次进入演示都创建独立工单，模板取工作台传入的名称。首张图的编号框与箭头标出人物肩部的花字。
export function createDemoRound(templateName = ''): ReviewRoundData {
  const now = Date.now();
  return {
    schemaVersion: 1, roundNumber: 1, videoFile: 'motion-study.mp4', videoWidth: DEMO_WIDTH, videoHeight: DEMO_HEIGHT,
    fps: FPS, fpsSource: 'manual', duration: DURATION, templateName, updatedAt: new Date(now).toISOString(),
    items: [
      { id: 'demo-type', color: 'blue', startTime: 2, endTime: 7, tags: ['花字/字幕'], createdAt: now,
        requirement: '将 STRIDE 花字上移到人物安全区上方，留出肩部的运动空间。',
        frames: [{ id: 'demo-still', time: FIRST_REFERENCE_TIME, frameIndex: Math.round(FIRST_REFERENCE_TIME * FPS), note: '框 #1 中的花字请沿箭头 #2 上移。', shapes: [
          { id: 'demo-box', index: 1, color: '#FF3B30', type: 'box', x: 0.675, y: 0.299, w: 0.145, h: 0.062 },
          { id: 'demo-arrow', index: 2, color: '#FF3B30', type: 'arrow', x1: 0.785, y1: 0.285, x2: 0.785, y2: 0.159 },
        ] }] },
      { id: 'demo-camera', color: 'orange', startTime: 5.2, endTime: 10.5, tags: ['运镜/缩放'], createdAt: now + 1,
        requirement: '第二章的推进放慢 30%，让运动分解更容易看清。', frames: [] },
      { id: 'demo-ending', color: 'red', startTime: 12.5, endTime: 16.5, tags: ['节奏/时长', '音频/卡点'], createdAt: now + 2,
        requirement: '将末段标题的入场对齐到下一拍。', frames: [] },
    ],
  };
}
