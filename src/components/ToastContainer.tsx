// 这里显示保存、复制和目录操作的反馈；外层工作台决定消息内容和停留时间。
export default function ToastContainer({ message }: { message: string }) {
  // 状态区常驻页面，这样使用屏幕阅读器的人也能听到刚刚出现的提示。
  return (
    <div role="status" aria-live="polite" aria-atomic="true" className="pointer-events-none fixed bottom-5 right-5 z-[100] max-w-[min(480px,90vw)]">
      {message && <div className="rounded-xl bg-black px-4 py-2.5 text-[12px] font-medium leading-relaxed text-white shadow-lg">{message}</div>}
    </div>
  )
}
