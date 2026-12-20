import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./index.css";

if ("serviceWorker" in navigator && import.meta.env.PROD) {
  let reloadedForSw = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (reloadedForSw) return;
    reloadedForSw = true;
    window.location.reload();
  });
  window.addEventListener("load", () => {
    navigator.serviceWorker
      .register("./sw.js", { updateViaCache: "none" })
      .then((reg) => {
        reg.update().catch(() => {});
      })
      .catch(() => {});
  });
}

class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error: Error | null }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { error: null };
  }
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  handleResetCache = async () => {
    try {
      if ("serviceWorker" in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((r) => r.unregister()));
      }
      if ("caches" in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
    } catch {
      // ignore
    }
    window.location.reload();
  };
  render() {
    if (this.state.error) {
      return (
        <div className="min-h-screen bg-[#090d16] text-slate-100 flex items-center justify-center p-6">
          <div className="max-w-md w-full rounded-2xl border border-red-500/40 bg-[#111827] p-5 space-y-3 text-xs">
            <div className="text-sm font-bold text-red-400">⚠️ 畫面載入異常（已攔截防白畫面）</div>
            <p className="text-slate-300">
              可能是剛完成版本更新導致快取不同步。點下方按鈕清除快取並重新載入（不會刪除你的模擬倉與自選資料）：
            </p>
            <div className="rounded-lg bg-black/40 p-2 font-mono text-[11px] text-amber-300 break-all">
              {this.state.error.message}
            </div>
            <button
              type="button"
              onClick={() => void this.handleResetCache()}
              className="w-full rounded-xl bg-amber-500 py-2 font-bold text-slate-950 hover:bg-amber-400"
            >
              🔄 清除舊快取並立即重新載入
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  </React.StrictMode>
);
