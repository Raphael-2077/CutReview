// 在这里调整工单的意图标签、手动帧率和播放倍速。模板名由用户在工作台顶栏设置。
export const TAGS = ['花字/字幕', '运镜/缩放', '特效/转场', '节奏/时长', '音频/卡点']
export const FPS_PRESETS = [24, 25, 30, 60]
export const SPEEDS = [0.5, 1, 1.5, 2]

const TEMPLATE_STORAGE_KEY = 'cutreview.templateName'
const LEGACY_DEFAULT_TEMPLATE = 'lemo-opuscar' // 旧版自动填入工单的名称。
let unsavedTemplate: string | null = null

// 打开项目或轮次时，优先使用用户上次确认的名称。空字符串表示已清空，只有从未设置时才参考旧工单。
// 旧版自动填入的名称按空白显示，其他手填名称仍可在对应工单中找回。
export function getPreferredTemplate(previousName = '') {
  const fallback = previousName === LEGACY_DEFAULT_TEMPLATE ? '' : previousName
  if (unsavedTemplate !== null) return unsavedTemplate
  try {
    return window.localStorage.getItem(TEMPLATE_STORAGE_KEY) ?? fallback
  } catch {
    return fallback
  }
}

// 用户确认或清空模板时立即记住。若浏览器限制本地写入，当前页面切换项目时仍能沿用这次选择。
export function rememberTemplate(name: string) {
  try {
    window.localStorage.setItem(TEMPLATE_STORAGE_KEY, name)
    unsavedTemplate = null
  } catch {
    unsavedTemplate = name
  }
}
