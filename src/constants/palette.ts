// 时间轴五色来自项目参考图。hex 用于选中块，fill 用于普通块，overlay 用于贯穿轨道的色带。
import type { AccentColorKey, BrushColorHex } from '../types/review'

export const COLOR_KEYS: AccentColorKey[] = ['blue', 'orange', 'red', 'mint', 'purple']
export const PALETTE = {
  blue: { name: '钴蓝', hex: '#4B75FF', border: '#4B75FF', text: '#FFFFFF', fill: 'rgba(75,117,255,.12)', idleBorder: 'rgba(75,117,255,.45)', overlay: 'rgba(75,117,255,.16)', lineColor: '#4B75FF' },
  orange: { name: '琥珀橙', hex: '#FFA213', border: '#E68A00', text: '#000000', fill: 'rgba(255,162,19,.16)', idleBorder: 'rgba(255,162,19,.55)', overlay: 'rgba(255,162,19,.18)', lineColor: '#E68A00' },
  red: { name: '朱砂红', hex: '#B72818', border: '#B72818', text: '#FFFFFF', fill: 'rgba(183,40,24,.11)', idleBorder: 'rgba(183,40,24,.45)', overlay: 'rgba(183,40,24,.15)', lineColor: '#B72818' },
  mint: { name: '薄荷绿', hex: '#ADEEC5', border: '#47B872', text: '#000000', fill: 'rgba(173,238,197,.35)', idleBorder: '#66CC8E', overlay: 'rgba(173,238,197,.34)', lineColor: '#47B872' },
  purple: { name: '深梅紫', hex: '#480058', border: '#480058', text: '#FFFFFF', fill: 'rgba(72,0,88,.10)', idleBorder: 'rgba(72,0,88,.40)', overlay: 'rgba(72,0,88,.14)', lineColor: '#480058' }
} as const

export const BRUSH_COLORS: BrushColorHex[] = ['#FF3B30', '#FFFFFF', '#FFD60A']
