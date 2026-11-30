// 读取视频自己的计时表来识别帧率。逐段读取文件头可以跳过体积很大的音视频内容。
// 常见帧率在文末的列表中；遇到浏览器能播、但没有计时表的文件时由顶栏显示备用帧率。
type Box = { type: string; payload: number; end: number };

// 每个盒子前几个字节记录自己的长度和名称。长度为 1 表示后面另有 64 位长度，0 表示占满父盒子的剩余空间。
async function* children(file: File, start: number, end: number): AsyncGenerator<Box> {
  let cursor = start;
  while (cursor + 8 <= end) {
    const header = new DataView(await file.slice(cursor, Math.min(cursor + 16, end)).arrayBuffer());
    const shortSize = header.getUint32(0);
    const type = String.fromCharCode(...new Uint8Array(header.buffer, 4, 4));
    const headerSize = shortSize === 1 ? 16 : 8;
    if (header.byteLength < headerSize) return;
    const size = shortSize === 1
      ? header.getUint32(8) * 4294967296 + header.getUint32(12)
      : shortSize || end - cursor;
    if (size < headerSize || !Number.isSafeInteger(size) || cursor + size > end) return;
    yield { type, payload: cursor + headerSize, end: cursor + size };
    cursor += size;
  }
}

// 沿文件的内部目录找一段数据。找不到时交给外层继续检查其他轨道。
async function find(file: File, parent: Box, type: string) {
  for await (const child of children(file, parent.payload, parent.end)) {
    if (child.type === type) return child;
  }
  return undefined;
}

// 只统计标为 vide 的画面轨。每一行表项记录多少帧用了同一个间隔，求出的也是变帧率视频的平均帧率。
async function readTrack(file: File, track: Box) {
  const media = await find(file, track, 'mdia');
  if (!media) return null;
  const handler = await find(file, media, 'hdlr');
  if (!handler || handler.payload + 12 > handler.end ||
      await file.slice(handler.payload + 8, handler.payload + 12).text() !== 'vide') return null;
  const header = await find(file, media, 'mdhd');
  const info = await find(file, media, 'minf');
  if (!header || !info) return null;
  const timing = new DataView(await file.slice(header.payload, Math.min(header.end, header.payload + 32)).arrayBuffer());
  const version = timing.getUint8(0);
  if (version > 1) return null;
  const timescale = timing.getUint32(version === 1 ? 20 : 12);
  const trackDuration = version === 1
    ? timing.getUint32(24) * 4294967296 + timing.getUint32(28)
    : timing.getUint32(16);
  const table = await find(file, info, 'stbl');
  const stts = table && await find(file, table, 'stts');
  if (!timescale || !stts || stts.payload + 8 > stts.end) return null;
  const count = new DataView(await file.slice(stts.payload + 4, stts.payload + 8).arrayBuffer()).getUint32(0);
  let offset = stts.payload + 8;
  if (count * 8 > stts.end - offset) return null;
  let frames = 0;
  let ticks = 0;
  // 长片的计时表分批读取，每次最多 64 KB，避免某些剪辑软件生成的超长表占满内存。
  for (let remaining = count; remaining > 0;) {
    const rows = Math.min(remaining, 8192);
    const data = new DataView(await file.slice(offset, offset + rows * 8).arrayBuffer());
    for (let i = 0; i < rows; i++) {
      const samples = data.getUint32(i * 8);
      frames += samples;
      ticks += samples * data.getUint32(i * 8 + 4);
    }
    offset += rows * 8;
    remaining -= rows;
  }
  // mdhd 的时长用来确认轨道有效；最终帧率按 stts 的实际帧间隔计算，避免片头空白时间让帧率偏低。
  if (!trackDuration || !frames || !ticks) return null;
  const rate = frames * timescale / ticks;
  if (!Number.isFinite(rate) || rate <= 0) return null;
  const common = [23.976, 24, 25, 29.97, 30, 50, 59.94, 60];
  return common.find(value => Math.abs(value - rate) < 0.006) ?? Math.round(rate * 100) / 100;
}

// 打开项目时调用。扩展名相同的文件也可能有不同的内部格式，解析失败统一返回 null，用户仍可手动选择。
export async function parseMp4Fps(file: File): Promise<number | null> {
  if (!/\.(mp4|mov)$/i.test(file.name)) return null;
  try {
    const moov = await find(file, { type: '', payload: 0, end: file.size }, 'moov');
    if (moov) {
      for await (const track of children(file, moov.payload, moov.end)) {
        if (track.type !== 'trak') continue;
        const fps = await readTrack(file, track);
        if (fps) return fps;
      }
    }
  } catch { /* 文件头损坏或系统中途撤回了读取权限，交给顶栏回退。 */ }
  return null;
}
