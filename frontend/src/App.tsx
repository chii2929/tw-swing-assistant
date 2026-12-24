import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  BarChart3,
  BookOpen,
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cloud,
  Download,
  Eye,
  Layers,
  PieChart,
  PlusCircle,
  Radio,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Trash2,
  TrendingUp,
  Upload,
  Zap,
} from "lucide-react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { AppSimPanel } from "./components/AppSimPanel";
import { CloudSyncModal } from "./components/CloudSyncModal";
import { EtfDividendPanel } from "./components/EtfDividendPanel";
import { KLineChart } from "./components/KLineChart";
import { LedgerPanel } from "./components/LedgerPanel";
import { LiveRadarPanel } from "./components/LiveRadarPanel";
import { NewsDigestBox } from "./components/NewsDigestBox";
import { SectorExplorerPanel } from "./components/SectorExplorerPanel";
import { StockDoctorPanel } from "./components/StockDoctorPanel";
import { fetchLatestBarsForCode, WatchStockItem } from "./aiDoctor";
import {
  clearGithubSyncUser,
  fetchGistBackup,
  GithubSyncUser,
  loadSavedGithubSyncUser,
  uploadGistBackup,
  verifyGithubToken,
} from "./githubSync";
import {
  fetchCloudBackup,
  getDefaultGoogleClientId,
  GoogleUserSession,
  isSessionTokenValid,
  loadSavedGoogleSession,
  mergePortfolioData,
  saveLocalGoogleClientId,
  signInWithGmail,
  signOutGmail,
  uploadCloudBackup,
} from "./googleSync";
import {
  AiIntradaySimItem,
  buildSession5mFromDailyBar,
  dispatchStopLossAlertIfNeeded,
  fetchSilentIntradayBatch,
  IntradayQuoteSnapshot,
  runAiIntradayScreen,
} from "./intradayMonitor";
import { runAiDayTradeCycle } from "./dayTradeEngine";
import { LedgerEntry, replayLedger } from "./ledger";
import { normalizeCode, prependCodesToOrder } from "./orderSync";
import { lookupStockAsync, lookupStockSync } from "./stockLookup";
import { getTaiwanTimeString } from "./timeUtils";
import {
  brokerFee,
  buildClosedTrade,
  ceilTwTick,
  computeLocalTradeStats,
  computeOrderSuggestion,
  consolidateSimPositions,
  DAY_TRADE_LOT_SIZE,
  DEFAULT_AI_DAY_TRADE_SIM,
  DEFAULT_USER_SETTINGS,
  estimateNetPnl,
  estimateOrderCost,
  evaluatePaperPosition,
  floorTwTick,
  fmtSignedReturnPct,
  getTaiwanMarketSession,
  loadPaperPortfolio,
  MarketRiskContext,
  mergeIntoSimPositions,
  PaperPortfolioData,
  recomputeInteractiveETF,
  reconcilePendingOrders,
  savePaperPortfolio,
  suggestShares,
} from "./paperStore";
import { reconcileAllPendingOrders } from "./simEngine";
import {
  AiDayTradeSimState,
  AppSimPortfolio,
  Candidate,
  ChartBar,
  IntradayBar,
  Light,
  LocalPaperPosition,
  SimPendingOrder,
  Snapshot,
  StopLossAlertEvent,
  SurgeRadarItem,
  TradeMode,
  TradeSide,
  UserBudgetSettings,
  Verdict,
} from "./types";

type TabKey = "decision" | "live" | "sectors" | "forward" | "journal" | "eval";

const STAGE_LABELS: Record<string, string> = {
  universe: "全市場標的",
  liquidity: "20日均量>=5千萬",
  revenue: "月營收YoY>=10%",
  trend: "多頭均線排列",
  rel_strength: "強於大盤20日",
  amplitude: "前10日振幅<=25%",
  chip_days: "法人5日買>=2日",
  chip_ratio: "法人佔量>=1.5%",
  breakout: "破10日高/回測20MA",
  volume: "量>=1.3x或縮量止跌",
  candle: "實體紅K收高>=70%",
};

function twColor(val: number): string {
  if (val > 0) return "text-twUp";
  if (val < 0) return "text-twDown";
  return "text-slate-300";
}

function fmtPct(val: number | null | undefined, digits = 1): string {
  if (val === null || val === undefined || Number.isNaN(val)) return "—";
  const sign = val > 0 ? "+" : "";
  return `${sign}${(val * 100).toFixed(digits)}%`;
}

function fmtNtd(val: number): string {
  const sign = val > 0 ? "+" : "";
  return `${sign}NT$${Math.round(val).toLocaleString()}`;
}

function VerdictBadge({ verdict }: { verdict: Verdict }) {
  const styles: Record<Verdict, string> = {
    BUY: "bg-red-500/20 text-red-400 border-red-500/40",
    WATCH: "bg-amber-500/20 text-amber-300 border-amber-500/40",
    REJECT: "bg-emerald-500/20 text-emerald-400 border-emerald-500/40",
  };
  const labels: Record<Verdict, string> = {
    BUY: "🟢 推薦掛單 BUY",
    WATCH: "🟡 觀察不追 WATCH",
    REJECT: "已排雷剔除 REJECT",
  };
  return (
    <span className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold ${styles[verdict]}`}>
      {labels[verdict]}
    </span>
  );
}

function LightDot({ light }: { light: Light }) {
  const map: Record<Light, string> = {
    GREEN: "bg-emerald-400 shadow-[0_0_10px_#34d399]",
    YELLOW: "bg-amber-400 shadow-[0_0_10px_#fbbf24]",
    RED: "bg-red-500 shadow-[0_0_10px_#ef4444]",
    GRAY: "bg-slate-500",
  };
  return <span className={`inline-block h-3 w-3 rounded-full ${map[light]}`} />;
}

export default function App() {
  const [tab, setTab] = useState<TabKey>("decision");
  const scrollPositionsRef = useRef<Record<TabKey, number>>({
    decision: 0,
    live: 0,
    sectors: 0,
    forward: 0,
    journal: 0,
    eval: 0,
  });
  const switchTab = (nextTab: TabKey) => {
    if (nextTab === tab) return;
    scrollPositionsRef.current[tab] = window.scrollY;
    setTab(nextTab);
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        window.scrollTo({
          top: scrollPositionsRef.current[nextTab] ?? 0,
          behavior: "auto",
        });
      });
    });
  };
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [paper, setPaper] = useState<PaperPortfolioData>({
    positions: [],
    closedTrades: [],
    settings: DEFAULT_USER_SETTINGS,
  });
  const [expandedCode, setExpandedCode] = useState<string | null>("3000");
  const [showTaiexChart, setShowTaiexChart] = useState(false);
  const [showRejected, setShowRejected] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [showScrollTop, setShowScrollTop] = useState(false);

  useEffect(() => {
    const onScroll = () => setShowScrollTop(window.scrollY > 360);
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  // Manual close modal
  const [closingPos, setClosingPos] = useState<LocalPaperPosition | null>(null);
  const [closePrice, setClosePrice] = useState("");
  const [closeNote, setCloseNote] = useState("");

  // Custom manual entry form (code-only, name & industry auto-resolved!)
  const [mCode, setMCode] = useState("2330");
  const [mEntry, setMEntry] = useState("1020");
  const [mStop, setMStop] = useState("990");
  const [mShares, setMShares] = useState("");
  const [mNote, setMNote] = useState("突破前高量增進場");

  const settings: UserBudgetSettings = paper.settings ?? DEFAULT_USER_SETTINGS;

  const notify = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(null), 2800);
  };

  useEffect(() => {
    loadPaperPortfolio().then((loaded) => {
      const ls = loaded.settings;
      const isOldDemoDefault =
        ls &&
        ls.existingCashBudget === 100000 &&
        ls.allocatedForwardBudget === 50000 &&
        ls.held006208Shares === 120 &&
        ls.held00631LShares === 150;
      const mergedSettings = isOldDemoDefault
        ? DEFAULT_USER_SETTINGS
        : { ...DEFAULT_USER_SETTINGS, ...(ls || {}) };
      setPaper({
        positions: loaded.positions || [],
        closedTrades: loaded.closedTrades || [],
        settings: mergedSettings,
        ledger: loaded.ledger || [],
        watchlist: loaded.watchlist || [],
        appSim: loaded.appSim
          ? {
              ...loaded.appSim,
              stockPositions: consolidateSimPositions(loaded.appSim.stockPositions ?? []),
            }
          : undefined,
        aiDayTradeSim: loaded.aiDayTradeSim ?? DEFAULT_AI_DAY_TRADE_SIM,
        aiDayTradeAccounts: loaded.aiDayTradeAccounts,
        activeAiDayTradeAccountId: loaded.activeAiDayTradeAccountId,
        aiCapitalTopUp: loaded.aiCapitalTopUp ?? 0,
        radarOrder: loaded.radarOrder || [],
        radarHiddenCodes: loaded.radarHiddenCodes || [],
        updatedAt: loaded.updatedAt,
        googleClientId: loaded.googleClientId || getDefaultGoogleClientId(),
        finmindToken: loaded.finmindToken || "",
        geminiApiKey: loaded.geminiApiKey || "",
        telegramBotToken: loaded.telegramBotToken || "",
        telegramChatId: loaded.telegramChatId || "",
        intradayProxyUrl: loaded.intradayProxyUrl || "",
        fugleApiKey: loaded.fugleApiKey || "",
      });
      setPaperLoaded(true);
    });
    (async () => {
      try {
        let res = await fetch("./snapshot.json", { cache: "no-store" });
        if (!res.ok) {
          res = await fetch("/api/snapshot");
        }
        if (!res.ok) throw new Error("無法載入策略快照 snapshot.json");
        const data: Snapshot = await res.json();
        setSnap(data);
      } catch (e) {
        setError(e instanceof Error ? e.message : "載入失敗");
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  const [refreshingSnap, setRefreshingSnap] = useState(false);
  const [liveCharts, setLiveCharts] = useState<Record<string, ChartBar[]>>({});
  const [liveIntraCharts, setLiveIntraCharts] = useState<Record<string, IntradayBar[]>>({});
  const [liveQuotes, setLiveQuotes] = useState<Record<string, IntradayQuoteSnapshot>>({});
  const [refreshingCharts, setRefreshingCharts] = useState(false);

  // 5-Minute Silent Auto-Refresh + Stop-Loss Alert + AI Simultaneous Intraday Screening State
  const [autoRefreshEnabled, setAutoRefreshEnabled] = useState(true);
  const [secondsUntilRefresh, setSecondsUntilRefresh] = useState(300);
  const [clockTick, setClockTick] = useState(() => Date.now());
  const [lastRefreshedAt, setLastRefreshedAt] = useState("");
  const [stopAlerts, setStopAlerts] = useState<StopLossAlertEvent[]>([]);
  const [aiSimItems, setAiSimItems] = useState<AiIntradaySimItem[]>([]);
  const [aiSimLogs, setAiSimLogs] = useState<string[]>([]);
  const [realLedgerKind, setRealLedgerKind] = useState<"STOCK" | "ETF">("STOCK");
  const [journalSubTab, setJournalSubTab] = useState<"ledger" | "etf_plan" | "dividends">("ledger");
  const [surgePreIgnitionOnly, setSurgePreIgnitionOnly] = useState(false);

  // Cross-Device Cloud Sync state (GitHub Permanent Gist + Optional Gmail Drive)
  const [syncModalOpen, setSyncModalOpen] = useState(false);
  const [githubUser, setGithubUser] = useState<GithubSyncUser | null>(() =>
    loadSavedGithubSyncUser()
  );
  const [githubGistId, setGithubGistId] = useState<string | undefined>(undefined);
  const [googleClientId, setGoogleClientId] = useState(() => getDefaultGoogleClientId());
  const [googleSession, setGoogleSession] = useState<GoogleUserSession | null>(() =>
    loadSavedGoogleSession()
  );
  const [autoCloudSync, setAutoCloudSync] = useState(true);
  const [cloudSyncing, setCloudSyncing] = useState(false);
  const [cloudFileId, setCloudFileId] = useState<string | undefined>(undefined);
  const [cloudModifiedAt, setCloudModifiedAt] = useState("");
  const [lastSyncedAt, setLastSyncedAt] = useState("");
  const [paperLoaded, setPaperLoaded] = useState(false);
  const paperRef = useRef<PaperPortfolioData>(paper);
  const autoSyncedOnBootRef = useRef(false);

  useEffect(() => {
    paperRef.current = paper;
  }, [paper]);

  // Keep Taiwan market clock fresh even during after-hours / weekends
  useEffect(() => {
    const id = window.setInterval(() => setClockTick(Date.now()), 15_000);
    return () => window.clearInterval(id);
  }, []);

  const liveMarketSession = useMemo(
    () => getTaiwanMarketSession(),
    [clockTick, secondsUntilRefresh]
  );

  // Universal Quick Sim Order Modal (with Day-Trade, Auto Buy/Sell & Stop Advice, Custom Shares, Next-Day Pending)
  const [quickOrderModal, setQuickOrderModal] = useState<{
    code: string;
    name: string;
    industry: string;
    candidate?: Candidate;
    surge?: SurgeRadarItem;
    tradeMode: TradeMode;
    side: TradeSide;
    entryInput: string;
    stopInput: string;
    tpInput: string;
    sharesInput: string;
  } | null>(null);

  const refreshLiveCharts = async (codes: string[]) => {
    const unique = Array.from(new Set(codes.map((c) => c.trim().toUpperCase()).filter(Boolean)));
    if (!unique.length || refreshingCharts) return;
    setRefreshingCharts(true);
    try {
      const next: Record<string, ChartBar[]> = {};
      await Promise.all(
        unique.map(async (code) => {
          try {
            const bars = await fetchLatestBarsForCode(code, paper.finmindToken);
            if (bars.length > 0) next[code] = bars;
          } catch {
            // keep existing chart bars on single-code error
          }
        })
      );
      if (Object.keys(next).length > 0) {
        setLiveCharts((prev) => ({ ...prev, ...next }));
        notify(`已更新 ${Object.keys(next).length} 檔持倉最新報價與漲跌！`);
      }
    } finally {
      setRefreshingCharts(false);
    }
  };

  // Auto-fetch latest bars for any simulated / tracked positions, pending orders, or custom ledger ETFs/stocks missing from snapshot.json
  useEffect(() => {
    if (!snap || !paperLoaded) return;
    const ledgerCodes = (paper.ledger ?? []).map((e) => e.code);
    const pendingCodes = (paper.appSim?.pendingOrders ?? [])
      .filter((o) => o.status === "PENDING")
      .map((o) => o.code);
    const wlCodes = (paper.watchlist ?? []).map((w) => w.code);
    const allPosCodes = [
      ...paper.positions.map((p) => p.code),
      ...(paper.appSim?.stockPositions ?? []).map((p) => p.code),
      ...pendingCodes,
      ...ledgerCodes,
      ...wlCodes,
    ];
    const missing = Array.from(new Set(allPosCodes)).filter(
      (c) => c && c !== "006208" && c !== "00631L" && !snap.charts[c] && !liveCharts[c]
    );
    if (missing.length > 0) {
      void refreshLiveCharts(missing);
    }
  }, [
    snap,
    paperLoaded,
    paper.positions.length,
    paper.appSim?.stockPositions.length,
    paper.appSim?.pendingOrders?.length,
    paper.ledger?.length,
    paper.watchlist?.length,
  ]);

  // Immediately reconcile any PENDING orders once IndexedDB + snapshot / liveCharts are loaded!
  useEffect(() => {
    if (!snap || !paperLoaded) return;
    const curSim = paperRef.current.appSim;
    if (!curSim || !(curSim.pendingOrders ?? []).some((o) => o.status === "PENDING")) return;
    const mergedDaily = { ...snap.charts, ...liveCharts };
    const mergedIntra = { ...(snap.intraday_charts ?? {}), ...liveIntraCharts };
    const sessNow = getTaiwanMarketSession();
    const { nextSim, filledEvents } = reconcileAllPendingOrders(
      curSim,
      mergedDaily,
      mergedIntra,
      snap?.odd_lot_prices ?? {},
      sessNow.todayTw,
      sessNow.isIntraday
    );
    if (nextSim !== curSim) {
      void updatePaper({ ...paperRef.current, appSim: nextSim }).then(() => {
        if (filledEvents.length > 0) {
          notify(`✅ 預約單自動成交：${filledEvents[0]}`);
        }
      });
    }
  }, [snap, paperLoaded, liveCharts, liveIntraCharts, paper.appSim?.pendingOrders?.length]);

  const handleAddToWatchlistOnly = async (code: string, name: string) => {
    const clean = normalizeCode(code);
    const curPaper = paperRef.current;
    const cur = curPaper.watchlist ?? [];
    const nextHidden = (curPaper.radarHiddenCodes ?? []).filter(
      (c) => normalizeCode(c) !== clean
    );
    const fallbackVisible = [
      ...(snap?.watchlist_updates ?? []).map((u) => u.code),
      ...cur.map((w) => w.code),
    ];
    const nextOrder = prependCodesToOrder(
      curPaper.radarOrder ?? [],
      fallbackVisible,
      [clean]
    );
    if (cur.some((w) => normalizeCode(w.code) === clean && w.mode === "WATCHING")) {
      await updatePaper({
        ...curPaper,
        radarOrder: nextOrder,
        radarHiddenCodes: nextHidden,
      });
      notify(`${clean} ${name} 已在自選觀察清單中，已置頂並解除隱藏`);
      return;
    }
    const newItem: WatchStockItem = {
      id: `${Date.now()}-${clean}`,
      code: clean,
      name: name || clean,
      mode: "WATCHING",
      shares: 0,
      avgPrice: 0,
    };
    await updatePaper({
      ...curPaper,
      watchlist: [newItem, ...cur],
      radarOrder: nextOrder,
      radarHiddenCodes: nextHidden,
    });
    notify(`已加入純觀察追蹤：${clean} ${name}（已置頂並同步至盤中盯盤）`);
  };

  const updatePaper = async (next: PaperPortfolioData, skipCloudPush = false) => {
    const stamped: PaperPortfolioData = {
      ...next,
      updatedAt: new Date().toISOString(),
    };
    // Synchronously update ref BEFORE React re-renders to prevent stale-ref overwrites
    // during concurrent background refreshes, diagnoses, or cloud syncs!
    paperRef.current = stamped;
    setPaper(stamped);
    await savePaperPortfolio(stamped);
    if (!skipCloudPush && autoCloudSync) {
      if (githubUser?.token) {
        uploadGistBackup(githubUser.token, stamped, githubGistId)
          .then((res) => {
            setGithubGistId(res.gistId);
            setCloudModifiedAt(res.updatedAt);
            setLastSyncedAt(getTaiwanTimeString(new Date(), true));
          })
          .catch(() => {});
      } else if (googleSession && googleSession.expiresAt > Date.now()) {
        uploadCloudBackup(googleSession.accessToken, stamped, cloudFileId)
          .then((res) => {
            setCloudFileId(res.fileId);
            setCloudModifiedAt(res.modifiedTime);
            setLastSyncedAt(getTaiwanTimeString(new Date(), true));
          })
          .catch(() => {
            // keep silent on transient network hiccup; manual sync remains available
          });
      }
    }
  };

  const syncBidirectionalWithGithub = async (
    user: GithubSyncUser,
    silentToast = false
  ) => {
    const latestLocal = paperRef.current;
    const backup = await fetchGistBackup(user.token);
    if (backup) {
      setGithubGistId(backup.gistId);
      setCloudModifiedAt(backup.updatedAt);
      const merged = mergePortfolioData(latestLocal, backup.data);
      await updatePaper(merged, true);
      const up = await uploadGistBackup(user.token, merged, backup.gistId);
      setGithubGistId(up.gistId);
      setCloudModifiedAt(up.updatedAt);
      setLastSyncedAt(getTaiwanTimeString(new Date(), true));
      if (!silentToast) {
        notify(
          `✅ GitHub 雙向同步完成（帳本 ${merged.ledger?.length ?? 0} 筆 · 自選 ${
            merged.watchlist?.length ?? 0
          } 檔 · 模擬倉 ${merged.appSim?.stockPositions.length ?? 0} 檔）！`
        );
      }
    } else {
      const up = await uploadGistBackup(user.token, latestLocal);
      setGithubGistId(up.gistId);
      setCloudModifiedAt(up.updatedAt);
      setLastSyncedAt(getTaiwanTimeString(new Date(), true));
      if (!silentToast) {
        notify(`✅ 已綁定 @${user.login} 並建立私密雲端同步檔！`);
      }
    }
  };

  const handleConnectGithub = async (token: string) => {
    setCloudSyncing(true);
    try {
      const user = await verifyGithubToken(token);
      setGithubUser(user);
      await syncBidirectionalWithGithub(user, false);
    } catch (e) {
      notify(e instanceof Error ? e.message : "GitHub 綁定失敗");
    } finally {
      setCloudSyncing(false);
    }
  };

  const handleDisconnectGithub = () => {
    clearGithubSyncUser();
    setGithubUser(null);
    setGithubGistId(undefined);
    notify("已解除 GitHub 永久同步（本機資料完整保留）");
  };

  const handlePushGithub = async () => {
    if (!githubUser) return;
    setCloudSyncing(true);
    try {
      const res = await uploadGistBackup(githubUser.token, paperRef.current, githubGistId);
      setGithubGistId(res.gistId);
      setCloudModifiedAt(res.updatedAt);
      setLastSyncedAt(getTaiwanTimeString(new Date(), true));
      notify("✅ 已將本機全部進度上傳至 GitHub 私密雲端！");
    } catch (e) {
      notify(e instanceof Error ? e.message : "上傳失敗");
    } finally {
      setCloudSyncing(false);
    }
  };

  const handlePullGithub = async () => {
    if (!githubUser) return;
    setCloudSyncing(true);
    try {
      await syncBidirectionalWithGithub(githubUser, false);
    } catch (e) {
      notify(e instanceof Error ? e.message : "拉取雲端失敗");
    } finally {
      setCloudSyncing(false);
    }
  };

  const syncBidirectionalWithSession = async (
    sess: GoogleUserSession,
    cid: string,
    silentToast = false
  ) => {
    const latestLocal = { ...paperRef.current, googleClientId: cid };
    const backup = await fetchCloudBackup(sess.accessToken);
    if (backup) {
      setCloudFileId(backup.fileId);
      setCloudModifiedAt(backup.modifiedTime);
      const merged = mergePortfolioData(latestLocal, backup.data);
      await updatePaper(merged, true);
      const up = await uploadCloudBackup(sess.accessToken, merged, backup.fileId);
      setCloudFileId(up.fileId);
      setCloudModifiedAt(up.modifiedTime);
      setLastSyncedAt(getTaiwanTimeString(new Date(), true));
      if (!silentToast) {
        notify(
          `已完成雙向合併同步（帳本 ${merged.ledger?.length ?? 0} 筆 · 自選 ${
            merged.watchlist?.length ?? 0
          } 檔 · 模擬倉 ${merged.appSim?.stockPositions.length ?? 0} 檔）！`
        );
      }
    } else {
      const up = await uploadCloudBackup(sess.accessToken, latestLocal);
      setCloudFileId(up.fileId);
      setCloudModifiedAt(up.modifiedTime);
      setLastSyncedAt(getTaiwanTimeString(new Date(), true));
      if (!silentToast) {
        notify(`已登入 ${sess.email} 並建立首份跨裝置雲端同步備份！`);
      }
    }
  };

  // Auto-restore persistent GitHub / Gmail sync & silently merge on app startup (no re-login needed!)
  useEffect(() => {
    if (!paperLoaded || autoSyncedOnBootRef.current) return;
    if (githubUser?.token) {
      autoSyncedOnBootRef.current = true;
      void syncBidirectionalWithGithub(githubUser, true).catch(() => {});
      return;
    }
    const saved = googleSession;
    const cid = (googleClientId || paperRef.current.googleClientId || "").trim();
    if (!saved || !cid) return;
    autoSyncedOnBootRef.current = true;

    (async () => {
      try {
        if (isSessionTokenValid(saved)) {
          await syncBidirectionalWithSession(saved, cid, true);
        } else {
          // Attempt silent token renewal without popup using remembered Gmail hint
          const renewed = await signInWithGmail(cid, {
            silent: true,
            loginHint: saved.email,
          });
          setGoogleSession(renewed);
          await syncBidirectionalWithSession(renewed, cid, true);
        }
      } catch {
        // Silent refresh blocked by browser or token expired; remembered email stays shown for 1-tap renew
      }
    })();
  }, [paperLoaded]);

  const handleGmailSignIn = async () => {
    const cid = (googleClientId || paperRef.current.googleClientId || "").trim();
    if (!cid) {
      notify("請先貼上 Google OAuth Client ID（可點上方「如何免費取得」3 步驟）");
      return;
    }
    setCloudSyncing(true);
    try {
      saveLocalGoogleClientId(cid);
      const sess = await signInWithGmail(cid, {
        silent: false,
        loginHint: googleSession?.email,
      });
      setGoogleSession(sess);
      await syncBidirectionalWithSession(sess, cid, false);
    } catch (e) {
      notify(e instanceof Error ? e.message : "Gmail 登入或同步失敗");
    } finally {
      setCloudSyncing(false);
    }
  };

  const handlePushCloud = async () => {
    const cid = (googleClientId || paperRef.current.googleClientId || "").trim();
    let sess = googleSession;
    if (!sess) return;
    setCloudSyncing(true);
    try {
      if (!isSessionTokenValid(sess) && cid) {
        sess = await signInWithGmail(cid, { silent: false, loginHint: sess.email });
        setGoogleSession(sess);
      }
      const res = await uploadCloudBackup(sess.accessToken, paperRef.current, cloudFileId);
      setCloudFileId(res.fileId);
      setCloudModifiedAt(res.modifiedTime);
      setLastSyncedAt(getTaiwanTimeString(new Date(), true));
      notify("已將本機全部進度上傳至 Gmail 雲端！");
    } catch (e) {
      notify(e instanceof Error ? e.message : "上傳雲端失敗，請點一鍵續期");
    } finally {
      setCloudSyncing(false);
    }
  };

  const handlePullCloud = async () => {
    const cid = (googleClientId || paperRef.current.googleClientId || "").trim();
    let sess = googleSession;
    if (!sess) return;
    setCloudSyncing(true);
    try {
      if (!isSessionTokenValid(sess) && cid) {
        sess = await signInWithGmail(cid, { silent: false, loginHint: sess.email });
        setGoogleSession(sess);
      }
      const backup = await fetchCloudBackup(sess.accessToken);
      if (!backup) {
        notify("雲端尚無備份檔，請先點擊「上傳本機到雲端」");
        return;
      }
      setCloudFileId(backup.fileId);
      setCloudModifiedAt(backup.modifiedTime);
      const restored: PaperPortfolioData = {
        ...paperRef.current,
        ...backup.data,
        googleClientId: cid || backup.data.googleClientId,
        settings: { ...DEFAULT_USER_SETTINGS, ...(backup.data.settings || {}) },
      };
      await updatePaper(restored, true);
      setLastSyncedAt(getTaiwanTimeString(new Date(), true));
      notify(
        `已從雲端完整還原（帳本 ${restored.ledger?.length ?? 0} 筆 · 自選 ${
          restored.watchlist?.length ?? 0
        } 檔 · 模擬倉 ${restored.appSim?.stockPositions.length ?? 0} 檔）！`
      );
    } catch (e) {
      notify(e instanceof Error ? e.message : "從雲端還原失敗");
    } finally {
      setCloudSyncing(false);
    }
  };

  const handleGmailSignOut = () => {
    signOutGmail(googleSession?.accessToken);
    setGoogleSession(null);
    setCloudFileId(undefined);
    notify("已登出 Gmail 雲端同步（本機資料完整保留）");
  };

  const updateSettings = async (patch: Partial<UserBudgetSettings>) => {
    const nextSettings = { ...settings, ...patch };
    await updatePaper({ ...paper, settings: nextSettings });
  };

  const placeUnifiedSimOrder = async (params: {
    code: string;
    name: string;
    industry: string;
    tradeMode: TradeMode;
    side: TradeSide;
    entryPrice: number;
    stopPrice: number;
    takeProfitPrice?: number;
    customShares?: number;
    note: string;
    forceImmediate?: boolean;
  }) => {
    if (!snap) return false;
    const {
      code,
      name,
      industry,
      tradeMode,
      entryPrice,
      stopPrice,
      takeProfitPrice,
      customShares,
      note,
      forceImmediate = false,
    } = params;
    const isDayTrade = tradeMode === "DAY_TRADE";
    const side: TradeSide = isDayTrade ? params.side : "LONG";
    const regInfo = snap.regulatory_alerts?.[code.trim().toUpperCase()];
    if (isDayTrade && regInfo?.level === "DISPOSITION") {
      notify(
        `🚨 ${code.trim().toUpperCase()} 為證交所／櫃買公告「處置股」（${regInfo.period || "分盤交易"}），依台股規定禁止當沖！`
      );
      return false;
    }

    if (side === "LONG" && stopPrice >= entryPrice) {
      notify("做多單的停損價必須低於買進價！");
      return false;
    }
    if (side === "SHORT" && stopPrice <= entryPrice) {
      notify("當沖放空單的回補停損價必須高於放空價！");
      return false;
    }

    const curPaper = paperRef.current;
    const baseSim: AppSimPortfolio = curPaper.appSim ?? {
      inceptionDate: snap.meta.trade_date,
      initialCapital: 40000,
      cash: 40000,
      shares006208: 0,
      avg006208: 0,
      shares00631L: 0,
      avg00631L: 0,
      stockPositions: [],
      pendingOrders: [],
      closedTrades: [],
      logs: [],
    };

    if (isDayTrade && customShares !== undefined && customShares > 0) {
      const flooredCustom = Math.floor(customShares);
      if (flooredCustom < DAY_TRADE_LOT_SIZE || flooredCustom % DAY_TRADE_LOT_SIZE !== 0) {
        notify("⚠️ 依台灣證交所規定，現股當沖必須以「整張（1,000 股的倍數）」為單位，零股不得當沖！");
        return false;
      }
    }

    const defQty = suggestShares(
      Math.max(20000, settings.allocatedForwardBudget) * snap.forward_live.defense.risk_scale,
      entryPrice,
      stopPrice,
      isDayTrade
    );
    let qty =
      customShares !== undefined && customShares > 0
        ? Math.floor(customShares)
        : defQty;
    if (isDayTrade) {
      qty = Math.floor(qty / DAY_TRADE_LOT_SIZE) * DAY_TRADE_LOT_SIZE;
      while (qty >= DAY_TRADE_LOT_SIZE && qty * entryPrice + brokerFee(qty * entryPrice) > baseSim.cash) {
        qty -= DAY_TRADE_LOT_SIZE;
      }
      if (qty < DAY_TRADE_LOT_SIZE) {
        const oneLotCost = estimateOrderCost(entryPrice, DAY_TRADE_LOT_SIZE);
        notify(
          `⚠️ 依台股規定零股不得當沖！此標的 1 張 (1,000 股) 需 NT$${oneLotCost.toLocaleString()}，目前模擬倉現金 NT$${Math.round(baseSim.cash).toLocaleString()} 不足，請加碼本金或改選「波段零股」。`
        );
        setTab("forward");
        return false;
      }
    } else {
      while (qty > 0 && qty * entryPrice + brokerFee(qty * entryPrice) > baseSim.cash) {
        qty--;
      }
      if (qty <= 0) {
        notify("手動模擬倉可用現金不足，請至「模擬操盤」調整本金或釋放現金");
        setTab("forward");
        return false;
      }
    }

    const sess = getTaiwanMarketSession();
    const cost = Math.round(qty * entryPrice + brokerFee(qty * entryPrice));
    const cleanCode = code.trim().toUpperCase();
    const isEtf = cleanCode.startsWith("00");
    const modeTag = isDayTrade
      ? `⚡當沖${side === "SHORT" ? "放空" : "做多"}(整張·稅${isEtf ? "0.10" : "0.15"}%)`
      : "📈波段多單";

    const nextHiddenCodes = (curPaper.radarHiddenCodes ?? []).filter((c) => c !== cleanCode);
    const curOrder = curPaper.radarOrder ?? [];
    const nextRadarOrder =
      curOrder.length > 0
        ? [cleanCode, ...curOrder.filter((c) => c !== cleanCode)]
        : curOrder;

    if (!sess.isIntraday && !forceImmediate) {
      const targetDt = sess.nextTradingDate;
      const pendingOd: SimPendingOrder = {
        id: `od-${Date.now()}-${cleanCode}`,
        createdAt: `${sess.todayTw} ${sess.timeTw}`,
        targetTradeDate: targetDt,
        code: cleanCode,
        name,
        industry,
        tradeMode,
        side,
        limitPrice: Number(entryPrice.toFixed(2)),
        stopPrice: Number(stopPrice.toFixed(2)),
        takeProfitPrice: takeProfitPrice ? Number(takeProfitPrice.toFixed(2)) : undefined,
        shares: qty,
        reservedCash: cost,
        status: "PENDING",
        note: `${note}（盤後預約 ${targetDt} 委託）`,
      };
      const nextSim: AppSimPortfolio = {
        ...baseSim,
        cash: Math.round(baseSim.cash - cost),
        pendingOrders: [pendingOd, ...(baseSim.pendingOrders ?? [])],
        logs: [
          `${sess.todayTw} [盤後預約→${targetDt}] ${cleanCode} ${name} [${modeTag}] ${qty}股 限價 ${entryPrice} (停損 ${stopPrice})`,
          ...baseSim.logs,
        ].slice(0, 40),
      };
      await updatePaper({
        ...curPaper,
        appSim: nextSim,
        radarHiddenCodes: nextHiddenCodes,
        radarOrder: nextRadarOrder,
      });
      notify(`已預約 (${targetDt}) 委託單：${cleanCode} ${name} ${qty}股（已自動置頂於盤中盯盤最上方！）`);
      return true;
    }

    const fillDt = sess.todayTw || snap.meta.trade_date;
    const fillTime = getTaiwanTimeString(new Date(), true);
    const newPos: LocalPaperPosition = {
      id: `${Date.now()}-${cleanCode}`,
      code: cleanCode,
      name,
      industry,
      entry_date: fillDt,
      entry_time: fillTime,
      entry_price: Number(entryPrice.toFixed(2)),
      shares: qty,
      initial_shares: qty,
      initial_stop: Number(stopPrice.toFixed(2)),
      current_stop: Number(stopPrice.toFixed(2)),
      take_profit: takeProfitPrice ? Number(takeProfitPrice.toFixed(2)) : undefined,
      highest_price: entryPrice,
      lowest_price: entryPrice,
      partial_exit_done: false,
      breakeven_done: false,
      session: "INTRADAY",
      trade_mode: tradeMode,
      side,
      note,
    };
    const nextSim: AppSimPortfolio = {
      ...baseSim,
      cash: Math.round(baseSim.cash - cost),
      stockPositions: mergeIntoSimPositions(baseSim.stockPositions, newPos),
      logs: [
        `${fillDt} ${fillTime} [${modeTag}] 模擬${side === "SHORT" ? "放空" : "買進"} ${cleanCode} ${name} ${qty}股 @ ${entryPrice} (停損 ${stopPrice})`,
        ...baseSim.logs,
      ].slice(0, 60),
    };
    await updatePaper({
      ...curPaper,
      appSim: nextSim,
      radarHiddenCodes: nextHiddenCodes,
      radarOrder: nextRadarOrder,
    });
    notify(`已加入模擬倉：${cleanCode} ${name} [${modeTag}] ${qty}股（已自動置頂於盤中盯盤最上方！）`);
    return true;
  };

  const openQuickOrderFromCard = (opts: {
    code: string;
    name: string;
    industry: string;
    candidate?: Candidate;
    surge?: SurgeRadarItem;
    defaultMode?: TradeMode;
  }) => {
    if (!snap) return;
    if (opts.candidate && (opts.candidate.is_disposition || opts.candidate.verdict === "REJECT")) {
      notify("處置股或排雷標的禁止建立模擬倉");
      return;
    }
    const mode = opts.defaultMode ?? "SWING";
    const dBars = liveCharts[opts.code] ?? snap.charts[opts.code];
    const iBars = liveIntraCharts[opts.code] ?? snap.intraday_charts?.[opts.code];
    const adv = computeOrderSuggestion({
      code: opts.code,
      tradeMode: mode,
      side: "LONG",
      budget: settings.allocatedForwardBudget * snap.forward_live.defense.risk_scale,
      availableCash: paper.appSim?.cash,
      bars: dBars,
      intradayBars: iBars,
      candidate: opts.candidate,
      surge: opts.surge,
    });
    const entry = adv?.suggestedEntry ?? opts.candidate?.limit_buy_price ?? opts.surge?.limit_buy_price ?? 0;
    const stop = adv?.suggestedStop ?? opts.candidate?.stop_trigger_price ?? opts.surge?.stop_trigger_price ?? 0;
    const tp = adv?.suggestedTakeProfit ?? opts.candidate?.tp20_price ?? opts.surge?.tp20_price ?? 0;
    setQuickOrderModal({
      code: opts.code,
      name: opts.name,
      industry: opts.industry,
      candidate: opts.candidate,
      surge: opts.surge,
      tradeMode: mode,
      side: "LONG",
      entryInput: entry > 0 ? String(entry) : "",
      stopInput: stop > 0 ? String(stop) : "",
      tpInput: tp > 0 ? String(tp) : "",
      sharesInput: "",
    });
  };

  const handleSimBuyFromWatchlist = async (
    w: WatchStockItem,
    customShares?: number,
    tradeMode: TradeMode = "SWING",
    customPrice?: number,
    side: TradeSide = "LONG"
  ) => {
    if (!snap) return;
    const effSide: TradeSide = tradeMode === "DAY_TRADE" ? side : "LONG";
    const rep = w.lastReport;
    const bars = liveCharts[w.code] ?? snap.charts[w.code] ?? rep?.bars;
    const iBars = liveIntraCharts[w.code] ?? snap.intraday_charts?.[w.code];
    const adv = computeOrderSuggestion({
      code: w.code,
      name: rep?.name || w.name,
      tradeMode,
      side: effSide,
      budget: Math.max(20000, settings.allocatedForwardBudget) * snap.forward_live.defense.risk_scale,
      availableCash: paper.appSim?.cash,
      bars,
      intradayBars: iBars,
      fallbackPrice: rep?.close || w.avgPrice,
      marketBear: snap.dashboard.market.bear,
    });
    if (!adv || adv.refPrice <= 0) {
      notify(`${w.code} 尚未有最新報價，請先點擊評估更新`);
      return;
    }
    const hasCustomPx = customPrice !== undefined && customPrice > 0;
    const entryPx = hasCustomPx ? customPrice : adv.suggestedEntry;
    const isEtf = w.code.trim().toUpperCase().startsWith("00");
    const riskDist = Math.max(
      0.01,
      Math.abs(adv.suggestedEntry - adv.suggestedStop) ||
        entryPx * (tradeMode === "DAY_TRADE" ? 0.02 : 0.06)
    );
    const stopPx = hasCustomPx
      ? effSide === "SHORT"
        ? ceilTwTick(entryPx + riskDist, isEtf)
        : floorTwTick(Math.max(0.01, entryPx - riskDist), isEtf)
      : adv.suggestedStop;
    const tpPx =
      hasCustomPx && adv.suggestedEntry > 0
        ? floorTwTick(Math.max(0.01, entryPx * (adv.suggestedTakeProfit / adv.suggestedEntry)), isEtf)
        : adv.suggestedTakeProfit;
    const ok = await placeUnifiedSimOrder({
      code: w.code,
      name: rep?.name || w.name,
      industry:
        rep?.industry || lookupStockSync(w.code, snap.stock_directory)?.industry || "自選觀察",
      tradeMode,
      side: effSide,
      entryPrice: entryPx,
      stopPrice: stopPx,
      takeProfitPrice: tpPx,
      customShares,
      note:
        tradeMode === "DAY_TRADE"
          ? `由自選觀察轉當沖${effSide === "SHORT" ? "放空" : "做多"}模擬`
          : "由自選觀察轉波段模擬",
    });
    if (ok) setTab("forward");
  };

  const refreshSnapshotNow = async () => {
    setRefreshingSnap(true);
    try {
      let res = await fetch(`./snapshot.json?t=${Date.now()}`, { cache: "no-store" });
      if (!res.ok) {
        res = await fetch(`/api/snapshot?t=${Date.now()}`, { cache: "no-store" });
      }
      if (!res.ok) throw new Error("無法取得最新快照");
      const data: Snapshot = await res.json();
      setSnap(data);
      notify(`已同步最新報價快照（${data.meta.trade_date} ${data.meta.stage ?? "final"}）`);
    } catch {
      notify("同步失敗，請稍後再試");
    } finally {
      setRefreshingSnap(false);
    }
  };

  // Silent 5-Minute Background Refresh + Stop-Loss Alert Dispatcher + AI Simultaneous Intraday Screen/Sim + AI Day-Trading
  const runSilentFiveMinCycle = async (forceAiDayTrade = false) => {
    if (!snap || refreshingCharts) return;
    const curPaper = paperRef.current;

    // Also silently pull fresh snapshot.json in case GitHub Actions pushed an intraday update (09:31/10:31/11:31/12:51)
    let activeSnap = snap;
    try {
      const sRes = await fetch(`./snapshot.json?t=${Date.now()}`, { cache: "no-store" });
      if (sRes.ok) {
        const freshSnap: Snapshot = await sRes.json();
        if (freshSnap?.meta?.generated_at && freshSnap.meta.generated_at !== snap.meta.generated_at) {
          activeSnap = freshSnap;
          setSnap(freshSnap);
        }
      }
    } catch {
      // keep existing snap
    }

    const cands = activeSnap.dashboard.candidates ?? [];
    const surges = activeSnap.dashboard.surge_radar ?? [];
    const resil = activeSnap.dashboard.resilient_candidates ?? [];
    const wl = curPaper.watchlist ?? [];
    const simPos = curPaper.appSim?.stockPositions ?? [];
    const simPend = (curPaper.appSim?.pendingOrders ?? []).filter((o) => o.status === "PENDING");
    const manPos = curPaper.positions ?? [];
    const aiDtPos = curPaper.aiDayTradeSim?.positions ?? [];

    const allCodes = Array.from(
      new Set([
        ...stockReplay.holdings.map((h) => h.code),
        ...etfReplay.holdings.map((h) => h.code),
        ...simPos.map((p) => p.code),
        ...simPend.map((o) => o.code),
        ...aiDtPos.map((p) => p.code),
        ...manPos.map((p) => p.code),
        ...wl.map((w) => w.code),
        ...(activeSnap.watchlist_updates ?? []).map((u) => u.code),
        ...cands.map((c) => c.code),
        ...resil.map((r) => r.code),
        ...surges.map((s) => s.code),
      ])
    ).filter(Boolean);

    if (!allCodes.length) return;
    setRefreshingCharts(true);
    try {
      const mergedDaily = { ...snap.charts, ...liveCharts };
      const mergedIntra = { ...(snap.intraday_charts ?? {}), ...liveIntraCharts };
      const { quotes, updatedDaily, updatedIntra } = await fetchSilentIntradayBatch(
        allCodes,
        mergedDaily,
        mergedIntra,
        curPaper.finmindToken,
        curPaper.intradayProxyUrl,
        curPaper.fugleApiKey
      );

      const nextDaily = { ...mergedDaily, ...updatedDaily };
      const nextIntra = { ...mergedIntra, ...updatedIntra };
      if (Object.keys(updatedDaily).length > 0) {
        setLiveCharts((prev) => ({ ...prev, ...updatedDaily }));
      }
      if (Object.keys(updatedIntra).length > 0) {
        setLiveIntraCharts((prev) => ({ ...prev, ...updatedIntra }));
      }
      if (Object.keys(quotes).length > 0) {
        setLiveQuotes((prev) => ({ ...prev, ...quotes }));
      }

      const nowStr = getTaiwanTimeString(new Date(), true);
      setLastRefreshedAt(nowStr);

      // 1. Reconcile any user PENDING next-day orders if target trading day has arrived
      const latestSim = paperRef.current.appSim;
      if (latestSim) {
        const sessRec = getTaiwanMarketSession();
        const liveOddMap: Record<string, import("./types").OddLotQuote> = {
          ...(activeSnap.odd_lot_prices ?? {}),
        };
        Object.entries(quotes).forEach(([c, q]) => {
          if (q.oddLot && q.oddLot.price > 0) liveOddMap[c.trim().toUpperCase()] = q.oddLot;
        });
        const { nextSim, filledEvents } = reconcileAllPendingOrders(
          latestSim,
          nextDaily,
          nextIntra,
          liveOddMap,
          sessRec.todayTw,
          sessRec.isIntraday
        );
        if (nextSim !== latestSim) {
          await updatePaper({ ...paperRef.current, appSim: nextSim });
          if (filledEvents.length > 0) {
            notify(`✅ 預約單自動成交：${filledEvents[0]}`);
          }
        }
      }

      // 2. Check Stop-Loss Breaches ONLY during Taiwan intraday hours (09:00-13:30 Mon-Fri)
      //    and ONLY on stocks that are actively held (real ledger), simulated positions, or pending orders
      //    (NEVER on pure watchlist/observation items, and NEVER firing on app open after hours!).
      const sess = getTaiwanMarketSession();
      if (sess.isIntraday) {
        const stopWatchItems: {
          code: string;
          name: string;
          source: string;
          tradeMode: TradeMode;
          side: TradeSide;
          stopPrice: number;
          shares: number;
        }[] = [];

        const latestSimPos = paperRef.current.appSim?.stockPositions ?? [];
        const latestSimPend = (paperRef.current.appSim?.pendingOrders ?? []).filter(
          (o) => o.status === "PENDING"
        );
        const latestManPos = paperRef.current.positions ?? [];
        const realHeldMap = new Map<string, { name: string; shares: number }>();
        for (const h of [
          ...replayLedger((paperRef.current.ledger ?? []).filter((e) => e.kind !== "ETF")).holdings,
          ...replayLedger((paperRef.current.ledger ?? []).filter((e) => e.kind === "ETF")).holdings,
        ]) {
          if (h.shares > 0) {
            realHeldMap.set(h.code.trim().toUpperCase(), { name: h.name, shares: h.shares });
          }
        }

        latestSimPos.forEach((p) =>
          stopWatchItems.push({
            code: p.code,
            name: p.name,
            source: "模擬持倉",
            tradeMode: p.trade_mode ?? "SWING",
            side: p.side ?? "LONG",
            stopPrice: p.current_stop,
            shares: p.shares,
          })
        );
        latestSimPend.forEach((o) =>
          stopWatchItems.push({
            code: o.code,
            name: o.name,
            source: "模擬預約單",
            tradeMode: o.tradeMode ?? "SWING",
            side: o.side ?? "LONG",
            stopPrice: o.stopPrice,
            shares: o.shares,
          })
        );
        latestManPos.forEach((p) =>
          stopWatchItems.push({
            code: p.code,
            name: p.name,
            source: "模擬持倉",
            tradeMode: p.trade_mode ?? "SWING",
            side: p.side ?? "LONG",
            stopPrice: p.current_stop,
            shares: p.shares,
          })
        );
        // Real ledger holdings that have a diagnosed stopPrice in watchlist
        wl.forEach((w) => {
          const cleanC = w.code.trim().toUpperCase();
          const heldInfo = realHeldMap.get(cleanC);
          const sp = w.lastReport?.stopPrice ?? 0;
          if (heldInfo && sp > 0) {
            stopWatchItems.push({
              code: cleanC,
              name: w.lastReport?.name || heldInfo.name || w.name,
              source: "實際持股",
              tradeMode: "SWING",
              side: "LONG",
              stopPrice: sp,
              shares: heldInfo.shares,
            });
          }
        });

        const cloudAlerted = paperRef.current.cloudStopAlerted ?? [];
        const newAlerts: StopLossAlertEvent[] = [];
        const newlyAlertedKeys: string[] = [];
        for (const item of stopWatchItems) {
          const q = quotes[item.code];
          if (!q) continue;
          const dateKey = q.date || sess.todayTw;
          // Only alert if quote is from today's live session (never re-alert on yesterday's stale bar!)
          if (dateKey < sess.todayTw) continue;
          const alertEv = await dispatchStopLossAlertIfNeeded({
            dateKey,
            code: item.code,
            name: item.name,
            source: item.source,
            tradeMode: item.tradeMode,
            side: item.side,
            currentPrice: q.close,
            intradayLow: q.low,
            intradayHigh: q.high,
            stopPrice: item.stopPrice,
            shares: item.shares,
            telegramBotToken: paperRef.current.telegramBotToken,
            telegramChatId: paperRef.current.telegramChatId,
            cloudAlertedKeys: cloudAlerted,
          });
          if (alertEv) {
            newAlerts.push(alertEv);
            newlyAlertedKeys.push(
              `${dateKey}:${item.code}:${item.side}:${item.stopPrice.toFixed(2)}`
            );
          }
        }
        if (newAlerts.length > 0) {
          setStopAlerts((prev) => [...newAlerts, ...prev].slice(0, 20));
          const mergedAlerted = Array.from(new Set([...cloudAlerted, ...newlyAlertedKeys])).slice(-100);
          void updatePaper({ ...paperRef.current, cloudStopAlerted: mergedAlerted });
        }
      }

      // 3. AI Simultaneous Intraday Screening & Simulation across all tracked + recommended stocks
      const aiTargetsMap = new Map<
        string,
        {
          code: string;
          name: string;
          industry: string;
          stopPrice: number;
          limitBuyPrice: number;
          suggestedShares: number;
        }
      >();
      cands.forEach((c) =>
        aiTargetsMap.set(c.code, {
          code: c.code,
          name: c.name,
          industry: c.industry,
          stopPrice: c.stop_trigger_price,
          limitBuyPrice: c.limit_buy_price,
          suggestedShares: c.suggested_shares,
        })
      );
      surges.forEach((s) => {
        if (!aiTargetsMap.has(s.code)) {
          aiTargetsMap.set(s.code, {
            code: s.code,
            name: s.name,
            industry: s.industry,
            stopPrice: s.stop_trigger_price,
            limitBuyPrice: s.limit_buy_price,
            suggestedShares: s.suggested_shares,
          });
        }
      });
      wl.forEach((w) => {
        if (!aiTargetsMap.has(w.code)) {
          const dir = lookupStockSync(w.code, snap.stock_directory);
          aiTargetsMap.set(w.code, {
            code: w.code,
            name: w.lastReport?.name || w.name || dir?.name || w.code,
            industry: w.lastReport?.industry || dir?.industry || "自選觀察",
            stopPrice: w.lastReport?.stopPrice ?? 0,
            limitBuyPrice: w.lastReport?.limitBuyPrice ?? 0,
            suggestedShares: w.lastReport?.suggestedShares ?? 1,
          });
        }
      });
      simPos.forEach((p) => {
        if (!aiTargetsMap.has(p.code)) {
          aiTargetsMap.set(p.code, {
            code: p.code,
            name: p.name,
            industry: p.industry,
            stopPrice: p.current_stop,
            limitBuyPrice: p.entry_price,
            suggestedShares: p.shares,
          });
        }
      });

      const aiRes = runAiIntradayScreen({
        targets: Array.from(aiTargetsMap.values()),
        quotes: { ...liveQuotes, ...quotes },
        candidates: cands,
        surgeList: surges,
        marketBear: snap.dashboard.market.bear,
      });
      setAiSimItems(aiRes);

      const breakouts = aiRes.filter((x) => x.aiAction === "AI_BUY_BREAKOUT");
      const stopOuts = aiRes.filter((x) => x.aiAction === "AI_STOP_OUT");
      const summaryLog = `[${nowStr} AI同步篩選模擬] 掃描 ${aiRes.length} 檔 → 突破買點 ${breakouts.length} 檔${
        breakouts.length ? ` (${breakouts.map((b) => b.code).join(",")})` : ""
      } · 觸停損剔除 ${stopOuts.length} 檔${
        stopOuts.length ? ` (${stopOuts.map((b) => b.code).join(",")})` : ""
      }`;
      setAiSimLogs((prev) => [summaryLog, ...prev].slice(0, 12));

      // 4. Independent Bidirectional AI Day-Trading Simulation (LONG + SHORT, strictly post-entry bars,
      //    cooldown, daily loss cap, synthetic data gate, and rolling auto-pause guard)
      const curAiDt: AiDayTradeSimState =
        paperRef.current.aiDayTradeSim ?? DEFAULT_AI_DAY_TRADE_SIM;
      if ((curAiDt.enabled && sess.isIntraday) || forceAiDayTrade) {
        const allQ = { ...liveQuotes, ...quotes };
        const dtRes = runAiDayTradeCycle({
          state: curAiDt,
          todayTw: sess.todayTw || snap.meta.trade_date,
          nowTimeStr: nowStr,
          minutesTw: sess.minutesTw,
          isIntraday: sess.isIntraday,
          forceScan: forceAiDayTrade,
          aiItems: aiRes,
          quotes: allQ,
          dailyCharts: nextDaily,
          marketBear: snap.dashboard.market.bear,
          regulatoryAlerts: snap.regulatory_alerts,
        });
        if (dtRes.changed || forceAiDayTrade) {
          const curP = paperRef.current;
          const accId = dtRes.nextState.accountId ?? curP.activeAiDayTradeAccountId ?? "ai-default";
          const stampedAi: AiDayTradeSimState = {
            ...dtRes.nextState,
            accountId: accId,
            accountName: dtRes.nextState.accountName ?? "AI 主模擬帳本（5分K雙軌）",
          };
          const baseAiList =
            curP.aiDayTradeAccounts && curP.aiDayTradeAccounts.length > 0
              ? curP.aiDayTradeAccounts
              : [stampedAi];
          const updatedAiList = baseAiList.some((a) => (a.accountId ?? "ai-default") === accId)
            ? baseAiList.map((a) => ((a.accountId ?? "ai-default") === accId ? stampedAi : a))
            : [...baseAiList, stampedAi];
          await updatePaper({
            ...curP,
            aiDayTradeSim: stampedAi,
            aiDayTradeAccounts: updatedAiList,
            activeAiDayTradeAccountId: accId,
          });
          if (forceAiDayTrade) {
            notify(
              dtRes.blockedBySynthetic
                ? "⚠️ 目前僅有合成 K 線資料（非盤中即時），已保護暫停 AI 5分K 開倉"
                : dtRes.skippedExpensiveCount > 0 &&
                  dtRes.nextState.positions.length === curAiDt.positions.length
                ? `AI 5分K 掃描完成：有 ${dtRes.skippedExpensiveCount} 檔訊號但超過可用現金，可追加 AI 本金`
                : `AI 5分K 掃描完成！目前持有 ${dtRes.nextState.positions.length} 檔部位`
            );
          }
        }
      }
    } finally {
      setRefreshingCharts(false);
    }
  };

  // Run initial silent intraday scan once BOTH snapshot AND IndexedDB portfolio finish loading
  useEffect(() => {
    if (!snap || !paperLoaded) return;
    void runSilentFiveMinCycle(false);
  }, [snap?.meta.trade_date, paperLoaded]);

  // 5-Minute (300s) Countdown Interval — ONLY runs automatically during Taiwan intraday hours (09:00~13:30 Mon-Fri)
  useEffect(() => {
    if (!autoRefreshEnabled || !snap) return;
    const timer = window.setInterval(() => {
      if (!getTaiwanMarketSession().isIntraday) {
        setSecondsUntilRefresh(300);
        return;
      }
      setSecondsUntilRefresh((prev) => {
        if (prev <= 1) {
          void runSilentFiveMinCycle(false);
          return 300;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [
    autoRefreshEnabled,
    snap,
    paper.watchlist?.length,
    paper.appSim?.stockPositions.length,
    paper.positions.length,
    paper.aiDayTradeSim?.enabled,
  ]);

  const handleApplyStopRaise = async (id: string, newStop: number) => {
    const nextPos = paper.positions.map((p) =>
      p.id === id && newStop > p.current_stop
        ? { ...p, current_stop: newStop, breakeven_done: true }
        : p
    );
    await updatePaper({ ...paper, positions: nextPos });
    notify(`已上移停損至 ${newStop.toFixed(2)}（停損只升不降）`);
  };

  const handlePartialReduce = async (
    pos: LocalPaperPosition,
    sellQtyInput: number,
    curPrice: number,
    holdDays: number,
    reasonLabel: string
  ) => {
    const sellQty = Math.min(pos.shares, Math.max(1, Math.floor(sellQtyInput)));
    if (sellQty <= 0) return;
    const isFinal = sellQty >= pos.shares;
    const tr = buildClosedTrade(
      pos,
      snap?.meta.trade_date ?? pos.entry_date,
      curPrice,
      sellQty,
      holdDays,
      isFinal ? "MANUAL_EXIT" : "PARTIAL_EXIT",
      isFinal,
      reasonLabel
    );
    const nextPositions = isFinal
      ? paper.positions.filter((p) => p.id !== pos.id)
      : paper.positions.map((p) =>
          p.id === pos.id
            ? { ...p, shares: p.shares - sellQty, partial_exit_done: true }
            : p
        );
    await updatePaper({
      ...paper,
      positions: nextPositions,
      closedTrades: [tr, ...paper.closedTrades],
    });
    notify(`已減碼 ${pos.code} ${sellQty} 股（${reasonLabel}），淨損益 ${fmtNtd(tr.net_pnl)}`);
  };

  const handleRemovePositionWithoutScore = async (pos: LocalPaperPosition) => {
    if (!window.confirm(`確定移除 ${pos.code} ${pos.name}？此操作不計入覆盤成績單。`)) return;
    await updatePaper({
      ...paper,
      positions: paper.positions.filter((p) => p.id !== pos.id),
    });
    notify(`已移除 ${pos.code}（未計入覆盤成績）`);
  };

  const handleDeleteClosedTrade = async (idx: number) => {
    const next = paper.closedTrades.filter((_, i) => i !== idx);
    await updatePaper({ ...paper, closedTrades: next });
    notify("已刪除該筆覆盤紀錄");
  };

  const handleResetScoreboard = async () => {
    if (
      !window.confirm(
        "確定要清空「個人手動覆盤成績單」所有歷史已平倉紀錄並重新計算勝率嗎？（不會影響真實帳本與自選觀察）"
      )
    ) {
      return;
    }
    await updatePaper({ ...paper, closedTrades: [] });
    notify("已清空個人手動覆盤成績單，重新開始計算！");
  };

  const handleConfirmClose = async () => {
    if (!closingPos) return;
    const px = Number(closePrice);
    if (!px || px <= 0) return;
    const bars = snap?.charts[closingPos.code];
    const holdDays = bars
      ? Math.max(1, bars.filter((b) => b.time > closingPos.entry_date).length)
      : 1;
    const reason = px <= closingPos.current_stop ? "STOP_LOSS" : "MANUAL_EXIT";
    const tr = buildClosedTrade(
      closingPos,
      snap?.meta.trade_date ?? closingPos.entry_date,
      px,
      closingPos.shares,
      holdDays,
      reason,
      true,
      closeNote || closingPos.note
    );
    await updatePaper({
      ...paper,
      positions: paper.positions.filter((p) => p.id !== closingPos.id),
      closedTrades: [tr, ...paper.closedTrades],
    });
    setClosingPos(null);
    setCloseNote("");
    notify(`已平倉 ${closingPos.code}，稅費後淨損益 ${fmtNtd(tr.net_pnl)}`);
  };

  const handleCustomCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const entry = Number(mEntry);
    const stop = Number(mStop);
    if (!mCode.trim() || entry <= 0 || stop <= 0 || stop >= entry) {
      notify("請確認進場價大於停損價！");
      return;
    }
    if (paper.positions.length >= 4) {
      notify("持倉上限為 4 檔");
      return;
    }
    const autoQty = suggestShares(settings.allocatedForwardBudget, entry, stop);
    const qty = mShares ? Number(mShares) : autoQty;
    if (!qty || qty <= 0) {
      notify("股數需大於 0");
      return;
    }
    const codeClean = mCode.trim().toUpperCase();
    const meta = await lookupStockAsync(
      codeClean,
      snap?.stock_directory,
      paper.finmindToken
    );
    const newPos: LocalPaperPosition = {
      id: `${Date.now()}-${codeClean}`,
      code: codeClean,
      name: meta.name,
      industry: meta.industry,
      entry_date: snap?.meta.trade_date ?? "2026-11-30",
      entry_price: entry,
      shares: qty,
      initial_shares: qty,
      initial_stop: stop,
      current_stop: stop,
      highest_price: entry,
      partial_exit_done: false,
      breakeven_done: false,
      note: mNote.trim(),
    };
    await updatePaper({
      ...paper,
      positions: [newPos, ...paper.positions],
    });
    notify(`已新增手動追蹤部位 ${newPos.code} ${meta.name} (${meta.industry}) ${qty} 股`);
  };

  const handleExportJson = () => {
    const blob = new Blob([JSON.stringify(paper, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `tw-swing-backup-${snap?.meta.trade_date ?? "data"}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportJson = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        if (Array.isArray(parsed.positions) && Array.isArray(parsed.closedTrades)) {
          await updatePaper({
            positions: parsed.positions,
            closedTrades: parsed.closedTrades,
            settings: { ...DEFAULT_USER_SETTINGS, ...(parsed.settings || {}) },
            ledger: Array.isArray(parsed.ledger) ? parsed.ledger : [],
            watchlist: Array.isArray(parsed.watchlist) ? parsed.watchlist : [],
            appSim: parsed.appSim || paper.appSim,
            finmindToken: parsed.finmindToken || paper.finmindToken || "",
            geminiApiKey: parsed.geminiApiKey || paper.geminiApiKey || "",
          });
          notify("已匯入設定與覆盤紀錄！");
        }
      } catch {
        notify("JSON 格式錯誤");
      }
    };
    reader.readAsText(file);
  };

  const marketContext: MarketRiskContext = useMemo(
    () => ({
      bear: snap?.dashboard.market.bear ?? false,
      globalRegime: snap?.dashboard.global_market.regime,
    }),
    [snap]
  );

  const evaluatedPositions = useMemo(
    () =>
      paper.positions.map((p) =>
        evaluatePaperPosition(p, liveCharts[p.code] ?? snap?.charts[p.code], marketContext)
      ),
    [paper.positions, snap, liveCharts, marketContext]
  );

  const localStats = useMemo(
    () => computeLocalTradeStats(paper.closedTrades),
    [paper.closedTrades]
  );

  const ledger: LedgerEntry[] = paper.ledger ?? [];
  const addLedger = (entry: LedgerEntry) =>
    updatePaper({ ...paper, ledger: [...ledger, entry] });
  const deleteLedger = (id: string) =>
    updatePaper({ ...paper, ledger: ledger.filter((e) => e.id !== id) });

  const etfReplay = useMemo(
    () => replayLedger(ledger.filter((e) => e.kind === "ETF")),
    [ledger]
  );
  const stockReplay = useMemo(
    () => replayLedger(ledger.filter((e) => e.kind === "STOCK")),
    [ledger]
  );
  const realStats = useMemo(
    () => computeLocalTradeStats([...stockReplay.realized].reverse()),
    [stockReplay]
  );

  // ETF holdings: any ledger entry for a code makes the ledger the source of truth
  const effectiveSettings: UserBudgetSettings = useMemo(() => {
    const has = (code: string) =>
      ledger.some((e) => e.kind === "ETF" && e.code === code);
    const h = (code: string) =>
      etfReplay.holdings.find((x) => x.code === code);
    return {
      ...settings,
      held006208Shares: has("006208") ? h("006208")?.shares ?? 0 : settings.held006208Shares,
      avgCost006208: has("006208") ? h("006208")?.avgPrice ?? 0 : settings.avgCost006208,
      held00631LShares: has("00631L") ? h("00631L")?.shares ?? 0 : settings.held00631LShares,
      avgCost00631L: has("00631L") ? h("00631L")?.avgPrice ?? 0 : settings.avgCost00631L,
    };
  }, [settings, ledger, etfReplay]);

  const liveEtfPlan = useMemo(() => {
    if (!snap) return null;
    return recomputeInteractiveETF(snap.etf, effectiveSettings);
  }, [snap, effectiveSettings]);

  const mcChartData = useMemo(() => {
    if (!snap) return [];
    const paths = snap.evaluation.monte_carlo.sample_paths.slice(0, 8);
    if (!paths.length) return [];
    return Array.from({ length: paths[0].length }, (_, step) => {
      const row: Record<string, number | string> = { step: `#${step}` };
      paths.forEach((p, idx) => {
        row[`p${idx}`] = p[step];
      });
      return row;
    });
  }, [snap]);

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-bgDeep text-slate-300">
        <div className="text-center space-y-2">
          <div className="mx-auto h-8 w-8 animate-spin rounded-full border-2 border-red-500 border-t-transparent" />
          <p className="text-sm">載入雙池策略、委託單與實操艙快照…</p>
        </div>
      </div>
    );
  }

  if (error || !snap || !liveEtfPlan) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-bgDeep p-6 text-center">
        <div className="max-w-sm rounded-2xl border border-red-500/30 bg-panel p-6">
          <AlertTriangle className="mx-auto mb-2 h-8 w-8 text-red-400" />
          <p className="font-semibold text-slate-100">無法讀取策略資料</p>
          <p className="mt-1 text-xs text-slate-400">{error}</p>
        </div>
      </div>
    );
  }

  const {
    market,
    global_market: gm,
    funnel,
    candidates,
    rejected_candidates,
    resilient_candidates = [],
    surge_radar = [],
    near_misses,
  } = snap.dashboard;
  const fwd = snap.forward_live;
  const budgetScale =
    fwd.allocated_budget > 0
      ? settings.allocatedForwardBudget / fwd.allocated_budget
      : 1;
  const {
    curve_stats: cs,
    trade_stats: btStats,
    monte_carlo: mc,
    health,
    failure_attribution: btAttr,
  } = snap.evaluation;

  const pnl6208 =
    effectiveSettings.held006208Shares > 0
      ? estimateNetPnl(
          effectiveSettings.avgCost006208,
          liveEtfPlan.etf_006208.price,
          effectiveSettings.held006208Shares,
          false,
          "LONG",
          "006208"
        )
      : 0;
  const pnl631l =
    effectiveSettings.held00631LShares > 0
      ? estimateNetPnl(
          effectiveSettings.avgCost00631L,
          liveEtfPlan.etf_00631l.price,
          effectiveSettings.held00631LShares,
          false,
          "LONG",
          "00631L"
        )
      : 0;
  const etfLedgerCodes = new Set(
    ledger.filter((e) => e.kind === "ETF").map((e) => e.code)
  );
  const latestPrices: Record<string, number> = {
    "006208": liveEtfPlan.etf_006208.price,
    "00631L": liveEtfPlan.etf_00631l.price,
  };
  Object.entries(snap.charts).forEach(([code, bars]) => {
    if (bars.length) latestPrices[code] = bars[bars.length - 1].close;
  });
  Object.entries(liveCharts).forEach(([code, bars]) => {
    if (bars.length) latestPrices[code] = bars[bars.length - 1].close;
  });

  return (
    <div className="min-h-screen bg-bgDeep text-slate-100 pb-safe">
      {toast && (
        <div className="fixed toast-safe left-1/2 z-50 -translate-x-1/2 max-w-[92vw] rounded-full border border-slate-700 bg-slate-900/95 px-4 py-2 text-xs font-medium text-amber-300 shadow-xl backdrop-blur text-center">
          {toast}
        </div>
      )}

      {/* Header (iOS Dynamic Island / Notch Safe-Area Aware + Mobile-Friendly Touch Targets) */}
      <header className="sticky top-0 z-30 pt-safe border-b border-slate-800/80 bg-bgDeep/95 backdrop-blur">
        <div className="mx-auto flex max-w-5xl flex-col gap-2 px-3.5 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:px-4 sm:py-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-red-500/20 text-red-400">
                <TrendingUp className="h-4 w-4" />
              </span>
              <h1 className="truncate text-sm font-bold tracking-tight sm:text-lg">
                AI 台股私人波段＆ETF 助理
              </h1>
              <span className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">
                {snap.meta.mode ?? "MOCK"}
              </span>
            </div>
            <p className="mt-0.5 truncate text-[11px] text-slate-400">
              資料日 {snap.meta.trade_date} · 08:23 盤前 / 盤中掃描 / 18:26 盤後
            </p>
          </div>
          <div className="grid grid-cols-3 gap-1.5 sm:flex sm:flex-wrap sm:items-center sm:gap-2">
            <button
              type="button"
              onClick={() => setSyncModalOpen(true)}
              className={`inline-flex min-h-[36px] items-center justify-center gap-1 rounded-xl border px-2.5 py-1.5 text-[11px] font-semibold transition active:scale-95 sm:min-h-0 sm:rounded-full sm:py-1 ${
                githubUser || googleSession
                  ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-300"
                  : "border-slate-700 bg-panel text-slate-200 hover:border-sky-400 hover:text-sky-300"
              }`}
            >
              <Cloud className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">
                {githubUser
                  ? `@${githubUser.login}`
                  : googleSession
                  ? googleSession.email.split("@")[0]
                  : "雲端同步"}
              </span>
            </button>
            <button
              type="button"
              onClick={() => switchTab("live")}
              className={`inline-flex min-h-[36px] items-center justify-center gap-1 rounded-xl border px-2.5 py-1.5 text-[11px] font-semibold transition active:scale-95 sm:min-h-0 sm:rounded-full sm:py-1 ${
                stopAlerts.length > 0
                  ? "border-red-500 bg-red-500/20 text-red-300 animate-pulse"
                  : tab === "live"
                  ? "border-sky-400 bg-sky-500/20 text-sky-200"
                  : "border-sky-500/40 bg-sky-500/10 text-sky-300 hover:bg-sky-500/20"
              }`}
            >
              <Radio className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">
                {stopAlerts.length > 0 ? `警報(${stopAlerts.length})` : "盤中盯盤"}
              </span>
            </button>
            <button
              type="button"
              onClick={refreshSnapshotNow}
              disabled={refreshingSnap}
              className="inline-flex min-h-[36px] items-center justify-center gap-1 rounded-xl border border-amber-500/40 bg-amber-500/15 px-2.5 py-1.5 text-[11px] font-semibold text-amber-300 hover:bg-amber-500/25 active:scale-95 disabled:opacity-50 sm:min-h-0 sm:rounded-full sm:py-1"
            >
              <RefreshCw className={`h-3.5 w-3.5 shrink-0 ${refreshingSnap ? "animate-spin" : ""}`} />
              <span className="truncate">{refreshingSnap ? "同步中" : "即時刷新"}</span>
            </button>
            <span className="hidden sm:inline-block rounded-full border border-slate-700 bg-panel px-2.5 py-1 text-[11px] font-medium text-slate-200">
              {fwd.defense.label}
            </span>
          </div>
        </div>
        {/* Compact Sticky Live Overview Bar across all tabs */}
        {(() => {
          const hStockUnreal = stockReplay.holdings.reduce((s, h) => {
            const px = latestPrices[h.code] ?? h.avgPrice;
            return s + estimateNetPnl(h.avgPrice, px, h.shares, false, "LONG", h.code);
          }, 0);
          const hEtfUnreal =
            etfReplay.holdings.length > 0
              ? etfReplay.holdings.reduce((s, h) => {
                  const px = latestPrices[h.code] ?? h.avgPrice;
                  return s + estimateNetPnl(h.avgPrice, px, h.shares, false, "LONG", h.code);
                }, 0)
              : pnl6208 + pnl631l;
          const totalUnrealHeader = Math.round(hStockUnreal + hEtfUnreal);
          const simPosCnt = paper.appSim?.stockPositions.length ?? 0;
          const simPendCnt = (paper.appSim?.pendingOrders ?? []).filter(
            (o) => o.status === "PENDING"
          ).length;
          return (
            <div className="border-t border-slate-800/70 bg-slate-950/60">
              <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-x-4 gap-y-1 px-3.5 py-1.5 text-[11px] sm:px-4">
                <button
                  type="button"
                  onClick={() => switchTab("decision")}
                  className="inline-flex items-center gap-1.5 text-slate-300 hover:text-white"
                >
                  <span className="text-slate-400">加權</span>
                  <strong className="text-slate-100">
                    {Math.round(market.close).toLocaleString()}
                  </strong>
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                      market.bear
                        ? "bg-emerald-500/15 text-emerald-300"
                        : "bg-red-500/15 text-red-300"
                    }`}
                  >
                    {market.bear ? "空頭保護" : "多頭趨勢"}
                  </span>
                </button>
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => switchTab("journal")}
                    className="inline-flex items-center gap-1 text-slate-300 hover:text-white"
                  >
                    <span className="text-slate-400">真實未實現</span>
                    <strong className={twColor(totalUnrealHeader)}>
                      {fmtNtd(totalUnrealHeader)}
                    </strong>
                  </button>
                  <button
                    type="button"
                    onClick={() => switchTab("forward")}
                    className="inline-flex items-center gap-1 text-slate-300 hover:text-white"
                  >
                    <span className="text-slate-400">模擬</span>
                    <strong className="text-amber-300">
                      {simPosCnt}倉{simPendCnt > 0 ? `/${simPendCnt}單` : ""}
                    </strong>
                  </button>
                </div>
              </div>
            </div>
          );
        })()}
      </header>

      <main className="mx-auto max-w-5xl px-3.5 pt-4 sm:px-6 space-y-4">
        {/* ================= TAB 1: 今日決策（含開盤掛單卡 & 隱藏 REJECT） ================= */}
        {tab === "decision" && (
          <div className="space-y-4">
            {/* Market + Global Environment */}
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="rounded-2xl border border-slate-800 bg-panel p-4">
                <div className="flex items-center justify-between">
                  <span className="text-xs text-slate-400">台股加權指數 (TAIEX)</span>
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                      market.bear
                        ? "bg-emerald-500/20 text-emerald-400"
                        : "bg-red-500/20 text-red-400"
                    }`}
                  >
                    {market.bear ? "空頭保護（暫停個股新倉）" : "多頭環境（可掛單）"}
                  </span>
                </div>
                <div className="mt-2 flex items-baseline justify-between">
                  <div>
                    <span className="text-2xl font-bold">
                      {market.close.toLocaleString(undefined, {
                        maximumFractionDigits: 1,
                      })}
                    </span>
                    <span className={`ml-2 text-xs font-medium ${twColor(market.ret20)}`}>
                      20日 {fmtPct(market.ret20)}
                    </span>
                  </div>
                  <button
                    onClick={() => setShowTaiexChart((v) => !v)}
                    className="text-xs text-amber-400 hover:underline flex items-center gap-0.5"
                  >
                    大盤K線{" "}
                    {showTaiexChart ? (
                      <ChevronUp className="h-3.5 w-3.5" />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>
                <p className="mt-1 text-xs text-slate-400">
                  60MA：{market.ma60.toFixed(1)}（{market.ma60_falling ? "下彎" : "上揚"}）·
                  季線乖離 {fmtPct(liveEtfPlan.bias_ma60)} · RSI14 {liveEtfPlan.rsi14}
                </p>
                {showTaiexChart && snap.charts["TAIEX"] && (
                  <div className="mt-3">
                    <KLineChart bars={snap.charts["TAIEX"]} height={190} />
                  </div>
                )}
              </div>

              <div className="rounded-2xl border border-slate-800 bg-panel p-4">
                <div className="flex items-center justify-between">
                  <span className="text-xs text-slate-400">美股與國際盤前環境</span>
                  <span className="rounded-full bg-slate-800 px-2.5 py-0.5 text-xs font-semibold text-slate-200">
                    {gm.score} / 100 ({gm.regime})
                  </span>
                </div>
                <div className="mt-2.5 grid grid-cols-3 gap-2 text-xs">
                  <div className="rounded-lg bg-panelSoft p-2">
                    <div className="text-[10px] text-slate-400">費半 SOX</div>
                    <div className={`font-semibold ${twColor(gm.snapshot.sox_chg ?? 0)}`}>
                      {fmtPct(gm.snapshot.sox_chg)}
                    </div>
                  </div>
                  <div className="rounded-lg bg-panelSoft p-2">
                    <div className="text-[10px] text-slate-400">台積電 ADR</div>
                    <div className={`font-semibold ${twColor(gm.snapshot.tsm_chg ?? 0)}`}>
                      {fmtPct(gm.snapshot.tsm_chg)}
                    </div>
                  </div>
                  <div className="rounded-lg bg-panelSoft p-2">
                    <div className="text-[10px] text-slate-400">恐慌 VIX</div>
                    <div className="font-semibold text-slate-200">
                      {gm.snapshot.vix_close?.toFixed(1) ?? "—"}
                    </div>
                  </div>
                </div>
                <p className="mt-2 text-[11px] text-slate-300">
                  ETF 速覽：006208 {liveEtfPlan.etf_006208.signal_label} · 00631L{" "}
                  {liveEtfPlan.etf_00631l.signal_label}
                </p>
              </div>
            </div>

            {/* Actionable Candidates ONLY (REJECT hidden!) */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold flex items-center gap-1.5">
                  <Sparkles className="h-4 w-4 text-amber-400" />
                  今日推薦與觀察標的（共 {candidates.length} 檔，不限檔數全數列出）
                </h2>
                <span className="text-[11px] text-slate-400">
                  波段池預算 NT${settings.allocatedForwardBudget.toLocaleString()}
                </span>
              </div>

              {candidates.length === 0 ? (
                <div className="rounded-2xl border border-slate-800 bg-panel p-5 space-y-2.5">
                  <p className="text-center text-sm text-slate-300">
                    {market.bear
                      ? "🔴 目前台股大盤位於下彎季線之下（空頭保護啟動），系統暫停自動買進新倉。"
                      : "今日全市場無同時通過雙軌量化＋AI 審查之新買進標的。"}
                  </p>
                  {resilient_candidates.length > 0 && (
                    <div className="border-t border-slate-800 pt-2.5 text-xs space-y-1.5">
                      <div className="font-semibold text-amber-300">
                        🛡️ 空頭逆勢過關強勢觀察名單（僅供研究追蹤，可點下方診斷室深度評估）：
                      </div>
                      {resilient_candidates.map((rc) => (
                        <div key={rc.code} className="flex justify-between rounded-lg bg-panelSoft px-3 py-2">
                          <span>
                            <strong>{rc.code} {rc.name}</strong> ({rc.industry})
                          </span>
                          <span className="text-twUp">
                            收 {rc.close} · 20日 {fmtPct(rc.ret20)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                  {near_misses.length > 0 && (
                    <div className="border-t border-slate-800 pt-2.5 text-xs space-y-1">
                      <div className="font-semibold text-slate-300">
                        👀 近似候選觀察股（僅差 1 關即達標）：
                      </div>
                      {near_misses.slice(0, 6).map((nm) => (
                        <div key={nm.code} className="flex justify-between text-slate-400 py-0.5">
                          <span className="text-slate-200">{nm.code} {nm.name} ({nm.industry})</span>
                          <span>收 {nm.close} · 差：{nm.failed_checks.map((k) => STAGE_LABELS[k] ?? k).join(", ")}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                candidates.map((c) => {
                  const isOpen = expandedCode === c.code;
                  const customQty = suggestShares(
                    settings.allocatedForwardBudget * fwd.defense.risk_scale,
                    c.limit_buy_price,
                    c.stop_trigger_price
                  );
                  const orderCostNtd = estimateOrderCost(c.limit_buy_price, customQty);
                  const stopLossNtd = estimateNetPnl(
                    c.limit_buy_price,
                    c.stop_trigger_price,
                    customQty
                  );
                  const luProfitNtd = c.limit_up_price
                    ? estimateNetPnl(c.limit_buy_price, c.limit_up_price, customQty)
                    : 0;
                  const tp20ProfitNtd = c.tp20_price
                    ? estimateNetPnl(c.limit_buy_price, c.tp20_price, customQty)
                    : 0;
                  const tp30ProfitNtd = c.tp30_price
                    ? estimateNetPnl(c.limit_buy_price, c.tp30_price, customQty)
                    : 0;

                  return (
                    <div
                      key={c.code}
                      className="rounded-2xl border border-slate-800 bg-panel p-4 space-y-3"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="text-lg font-bold">{c.code}</span>
                            <span className="text-base font-semibold text-slate-100">
                              {c.name}
                            </span>
                            <span className="rounded bg-slate-800 px-2 py-0.5 text-[11px] text-slate-300">
                              {c.industry}
                            </span>
                            {c.setup_type && c.setup_type !== "NONE" && (
                              <span className="rounded bg-red-500/15 px-2 py-0.5 text-[11px] text-red-300">
                                {c.setup_type === "PULLBACK"
                                  ? "強勢拉回支撐"
                                  : c.setup_type === "SURGE"
                                  ? "🔥 爆量飆股點火"
                                  : "帶量突破轉強"}
                              </span>
                            )}
                            {c.ex_div_flag && (
                              <span className="rounded bg-amber-500/20 px-2 py-0.5 text-[11px] text-amber-300">
                                3日內除權息
                              </span>
                            )}
                          </div>
                          <p className="mt-1 text-xs text-slate-300">
                            AI 審查：{c.ai_summary}
                          </p>
                        </div>
                        <VerdictBadge verdict={c.verdict} />
                      </div>

                      {/* Pre-Market Concrete Order Ticket */}
                      {c.verdict === "BUY" ? (
                        <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-3">
                          <div className="text-xs font-semibold text-red-300 mb-2">
                            ⏰ 明日 08:30 開盤前委託單小幫手（盤中零股限價單，照單掛不追高）
                          </div>
                          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 text-xs">
                            <div>
                              <div className="text-[11px] text-slate-400">建議掛單買進價</div>
                              <div className="text-base font-bold text-twUp">
                                &le; {c.limit_buy_price.toFixed(2)} 元
                              </div>
                            </div>
                            <div>
                              <div className="text-[11px] text-slate-400">建議股數（投入本金）</div>
                              <div className="text-base font-bold text-slate-100">
                                {customQty.toLocaleString()} 股{" "}
                                <span className="text-xs font-normal text-slate-300">
                                  (NT${orderCostNtd.toLocaleString()})
                                </span>
                              </div>
                            </div>
                            <div>
                              <div className="text-[11px] text-slate-400">成交後停損觸價</div>
                              <div className="text-base font-bold text-twDown">
                                {c.stop_trigger_price.toFixed(2)} 元
                              </div>
                            </div>
                            <div>
                              <div className="text-[11px] text-slate-400">萬一停損最大虧損</div>
                              <div className="text-base font-bold text-twDown">
                                {fmtNtd(stopLossNtd)}
                              </div>
                            </div>
                          </div>
                          {c.tp20_price && c.tp30_price && (
                            <div className="mt-2.5 grid grid-cols-1 gap-1.5 sm:grid-cols-3 border-t border-red-500/20 pt-2.5 text-xs">
                              <div className="rounded-lg bg-slate-900/60 px-2.5 py-1.5">
                                <div className="text-[10px] text-slate-400">
                                  🎯 隔日漲停賣出 ({c.limit_up_price?.toFixed(2)} 元)
                                </div>
                                <div className="font-bold text-twUp">
                                  扣稅實賺 {fmtNtd(luProfitNtd)}
                                </div>
                              </div>
                              <div className="rounded-lg bg-slate-900/60 px-2.5 py-1.5">
                                <div className="text-[10px] text-slate-400">
                                  🚀 短線 +20% 賣出 ({c.tp20_price.toFixed(2)} 元)
                                </div>
                                <div className="font-bold text-amber-300">
                                  扣稅實賺 {fmtNtd(tp20ProfitNtd)}
                                </div>
                              </div>
                              <div className="rounded-lg bg-slate-900/60 px-2.5 py-1.5">
                                <div className="text-[10px] text-slate-400">
                                  🏆 波段 +30% 賣出 ({c.tp30_price.toFixed(2)} 元)
                                </div>
                                <div className="font-bold text-red-300">
                                  扣稅實賺 {fmtNtd(tp30ProfitNtd)}
                                </div>
                              </div>
                            </div>
                          )}
                        </div>
                      ) : (
                        <div className="rounded-xl border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                          此檔量化過關但 AI 偵測到短期題材/業外疑慮，僅列觀察名單，不發送買進委託單。
                        </div>
                      )}

                      <NewsDigestBox
                        code={c.code}
                        name={c.name}
                        digest={snap.news_digests?.[c.code]}
                        regulatoryAlert={snap.regulatory_alerts?.[c.code]}
                        compact
                      />

                      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/80 pt-2.5">
                        <div className="text-[11px] text-slate-400">
                          收盤 <span className="text-slate-200">{c.close.toFixed(2)}</span> ·
                          營收 YoY{" "}
                          <span className="text-twUp font-medium">
                            {fmtPct(c.metrics.revenue_yoy)}
                          </span>{" "}
                          · 法人5日佔量 {fmtPct(c.metrics.chip_ratio)} · 量比{" "}
                          {(c.metrics.vol_ratio ?? 0).toFixed(1)}x
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            onClick={() =>
                              setExpandedCode(isOpen ? null : c.code)
                            }
                            className="rounded-xl border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800"
                          >
                            {isOpen ? "收合 K 線" : "查看 K 線"}
                          </button>
                          <button
                            onClick={() => handleAddToWatchlistOnly(c.code, c.name)}
                            className="inline-flex items-center gap-1 rounded-xl border border-amber-500/40 bg-amber-500/15 px-3 py-1.5 text-xs font-semibold text-amber-300 hover:bg-amber-500/25"
                          >
                            <Eye className="h-3.5 w-3.5" />
                            + 加入觀察追蹤
                          </button>
                          <button
                            onClick={() =>
                              openQuickOrderFromCard({
                                code: c.code,
                                name: c.name,
                                industry: c.industry,
                                candidate: c,
                                defaultMode: "SWING",
                              })
                            }
                            className="rounded-xl bg-red-500 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-600"
                          >
                            + 模擬下單 (波段/當沖)
                          </button>
                        </div>
                      </div>

                      {isOpen && snap.charts[c.code] && (
                        <KLineChart
                          bars={liveCharts[c.code] ?? snap.charts[c.code]}
                          intradayBars={
                            liveIntraCharts[c.code] ??
                            snap.intraday_charts?.[c.code] ??
                            buildSession5mFromDailyBar(
                              (liveCharts[c.code] ?? snap.charts[c.code])[
                                (liveCharts[c.code] ?? snap.charts[c.code]).length - 1
                              ],
                              c.code
                            )
                          }
                          stopPrice={c.stop_trigger_price}
                          entryPrice={c.limit_buy_price}
                          targetPrice={c.tp20_price}
                        />
                      )}
                    </div>
                  );
                })
              )}
            </div>

            {/* Short-Term Explosive Surge Radar (TWSE + TPEX Live Ignition) */}
            {(() => {
              const preIgnitionList = surge_radar.filter(
                (s) => s.surge_stage === "PRE_IGNITION" && !s.is_near_limit_up && !s.is_locked_limit_up
              );
              const displayedSurge = surgePreIgnitionOnly ? preIgnitionList : surge_radar;
              return (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-semibold flex items-center gap-1.5">
                  <Zap className="h-4 w-4 text-red-400" />
                  🚀 短線爆量飆股雷達（上市＋上櫃即時點火追蹤，顯示 {displayedSurge.length} / {surge_radar.length} 檔）
                </h2>
                {surge_radar.length > 0 && (
                  <div className="inline-flex rounded-xl border border-slate-700 bg-panelSoft p-0.5 text-[11px]">
                    <button
                      type="button"
                      onClick={() => setSurgePreIgnitionOnly(false)}
                      className={`rounded-lg px-2.5 py-1 font-semibold transition ${
                        !surgePreIgnitionOnly
                          ? "bg-red-500 text-white"
                          : "text-slate-400 hover:text-slate-200"
                      }`}
                    >
                      🔥 全部高分 ({surge_radar.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setSurgePreIgnitionOnly(true)}
                      className={`rounded-lg px-2.5 py-1 font-semibold transition ${
                        surgePreIgnitionOnly
                          ? "bg-amber-500 text-slate-950"
                          : "text-slate-400 hover:text-slate-200"
                      }`}
                    >
                      🚀 只看起漲／隱藏已漲停 ({preIgnitionList.length})
                    </button>
                  </div>
                )}
              </div>

              {market.bear && displayedSurge.length > 0 && (
                <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                  ⚠️ 目前大盤位於下彎季線之下（空頭保護期），下方為全市場逆勢爆量點火股，短線操作務必嚴守停損價、達 +20%~+30% 分批鎖利不戀戰！
                </div>
              )}

              {displayedSurge.length === 0 ? (
                <div className="rounded-2xl border border-slate-800 bg-panel p-4 text-center text-xs text-slate-400">
                  {surgePreIgnitionOnly && surge_radar.length > 0
                    ? "目前篩選條件下已隱藏漲停股，暫無未漲停之起漲點火股（可切回「全部高分」查看隔日限價追蹤股）。"
                    : "目前全市場上市櫃暫無同時符合「強紅 +4%↑、爆量突破、法人買進且營收正成長」之短線點火飆股。"}
                </div>
              ) : (
                <div className="grid gap-3 sm:grid-cols-2">
                  {displayedSurge.map((s) => {
                    const isSurgeOpen = expandedCode === `surge-${s.code}`;
                    const surgeQty = suggestShares(
                      settings.allocatedForwardBudget * Math.max(0.75, fwd.defense.risk_scale),
                      s.limit_buy_price,
                      s.stop_trigger_price
                    );
                    const sCostNtd = estimateOrderCost(s.limit_buy_price, surgeQty);
                    const sStopNtd = estimateNetPnl(s.limit_buy_price, s.stop_trigger_price, surgeQty);
                    const sLuNtd = estimateNetPnl(s.limit_buy_price, s.limit_up_price, surgeQty);
                    const sTp20Ntd = estimateNetPnl(s.limit_buy_price, s.tp20_price, surgeQty);
                    const sTp30Ntd = estimateNetPnl(s.limit_buy_price, s.tp30_price, surgeQty);
                    return (
                      <div
                        key={s.code}
                        className="rounded-2xl border border-red-500/30 bg-panel p-4 space-y-2.5"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-base font-bold text-white">{s.code}</span>
                              <span className="text-sm font-semibold text-slate-100">{s.name}</span>
                              <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
                                {s.market} · {s.industry}
                              </span>
                              {s.surge_stage === "PRE_IGNITION" ? (
                                <span className="rounded bg-amber-500/20 border border-amber-500/40 px-1.5 py-0.5 text-[10px] font-bold text-amber-300">
                                  🚀 漲停前起漲卡位
                                </span>
                              ) : s.is_locked_limit_up ? (
                                <span className="rounded bg-slate-800 border border-slate-600 px-1.5 py-0.5 text-[10px] font-bold text-slate-300">
                                  🔒 鎖漲停(隔日限價追蹤)
                                </span>
                              ) : s.is_near_limit_up ? (
                                <span className="rounded bg-red-500/25 border border-red-500/40 px-1.5 py-0.5 text-[10px] font-bold text-red-300">
                                  🔥 強勢漲停延續
                                </span>
                              ) : null}
                            </div>
                            <div className="mt-1 text-xs text-slate-300">
                              收盤 <strong className="text-twUp">{s.close.toFixed(2)}</strong>（
                              <span className="text-twUp font-semibold">{fmtPct(s.day_ret)}</span>）· 量比{" "}
                              <strong className="text-amber-300">{s.vol_ratio.toFixed(1)}x</strong> · 營收{" "}
                              {s.revenue_yoy !== null ? fmtPct(s.revenue_yoy) : "—"}
                            </div>
                          </div>
                          <span className="rounded-full bg-red-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-red-300">
                            點火 {s.surge_score.toFixed(0)}分
                          </span>
                        </div>

                        <div className="grid grid-cols-2 gap-2 rounded-xl bg-panelSoft p-2.5 text-xs">
                          <div>
                            <div className="text-[10px] text-slate-400">建議掛單買進價（不追高）</div>
                            <div className="font-bold text-twUp">&le; {s.limit_buy_price.toFixed(2)} 元</div>
                          </div>
                          <div>
                            <div className="text-[10px] text-slate-400">建議股數（預估投入本金）</div>
                            <div className="font-bold text-slate-100">
                              {surgeQty} 股 <span className="text-[11px] font-normal text-slate-300">(NT${sCostNtd.toLocaleString()})</span>
                            </div>
                          </div>
                          <div>
                            <div className="text-[10px] text-slate-400">短線停損價（最多虧損）</div>
                            <div className="font-bold text-twDown">
                              {s.stop_trigger_price.toFixed(2)} 元 ({fmtNtd(sStopNtd)})
                            </div>
                          </div>
                          <div>
                            <div className="text-[10px] text-slate-400">🎯 隔日漲停 ({s.limit_up_price.toFixed(2)}) 實賺</div>
                            <div className="font-bold text-twUp">{fmtNtd(sLuNtd)}</div>
                          </div>
                          <div>
                            <div className="text-[10px] text-slate-400">🚀 漲 +20% ({s.tp20_price.toFixed(2)}) 扣稅實賺</div>
                            <div className="font-bold text-amber-300">{fmtNtd(sTp20Ntd)}</div>
                          </div>
                          <div>
                            <div className="text-[10px] text-slate-400">🏆 漲 +30% ({s.tp30_price.toFixed(2)}) 扣稅實賺</div>
                            <div className="font-bold text-red-300">{fmtNtd(sTp30Ntd)}</div>
                          </div>
                        </div>

                        <NewsDigestBox
                          code={s.code}
                          name={s.name}
                          digest={snap.news_digests?.[s.code]}
                          regulatoryAlert={snap.regulatory_alerts?.[s.code]}
                          compact
                        />

                        <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                          {snap.charts[s.code] && (
                            <button
                              onClick={() =>
                                setExpandedCode(isSurgeOpen ? null : `surge-${s.code}`)
                              }
                              className="rounded-xl border border-slate-700 px-2.5 py-1 text-xs text-slate-200 hover:bg-slate-800"
                            >
                              {isSurgeOpen ? "收合K線" : "查看K線"}
                            </button>
                          )}
                          <button
                            onClick={() => handleAddToWatchlistOnly(s.code, s.name)}
                            className="inline-flex items-center gap-1 rounded-xl border border-amber-500/40 bg-amber-500/15 px-2.5 py-1 text-xs font-semibold text-amber-300 hover:bg-amber-500/25"
                          >
                            <Eye className="h-3 w-3" />
                            + 純觀察追蹤
                          </button>
                          <button
                            onClick={() =>
                              openQuickOrderFromCard({
                                code: s.code,
                                name: s.name,
                                industry: s.industry,
                                surge: s,
                                defaultMode: "DAY_TRADE",
                              })
                            }
                            className="rounded-xl bg-red-500 px-3 py-1 text-xs font-semibold text-white hover:bg-red-600"
                          >
                            + 模擬下單 (當沖/波段)
                          </button>
                        </div>

                        {isSurgeOpen && snap.charts[s.code] && (
                          <KLineChart
                            bars={liveCharts[s.code] ?? snap.charts[s.code]}
                            intradayBars={
                              liveIntraCharts[s.code] ??
                              snap.intraday_charts?.[s.code] ??
                              buildSession5mFromDailyBar(
                                (liveCharts[s.code] ?? snap.charts[s.code])[
                                  (liveCharts[s.code] ?? snap.charts[s.code]).length - 1
                                ],
                                s.code
                              )
                            }
                            defaultView="intraday"
                            stopPrice={s.stop_trigger_price}
                            entryPrice={s.limit_buy_price}
                            targetPrice={s.tp20_price}
                            height={185}
                          />
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
              );
            })()}

            {/* On-Demand Watchlist & Holdings AI Doctor */}
            <StockDoctorPanel
              watchlist={paper.watchlist ?? []}
              ledgerHoldings={stockReplay.holdings}
              swingBudget={settings.allocatedForwardBudget}
              marketBear={market.bear}
              finmindToken={paper.finmindToken ?? ""}
              geminiApiKey={paper.geminiApiKey ?? ""}
              intradayProxyUrl={paper.intradayProxyUrl ?? ""}
              stockDirectory={snap.stock_directory}
              tradeDate={snap.meta.trade_date}
              watchlistUpdates={snap.watchlist_updates}
              newsDigests={snap.news_digests}
              regulatoryAlerts={snap.regulatory_alerts}
              radarOrder={paper.radarOrder ?? []}
              radarHiddenCodes={paper.radarHiddenCodes ?? []}
              onChangeRadarOrder={(nextOrder) =>
                void updatePaper({ ...paperRef.current, radarOrder: nextOrder })
              }
              onRemoveCloudCode={(codeToDel) => {
                const clean = codeToDel.trim().toUpperCase();
                const nextWl = (paperRef.current.watchlist ?? []).filter(
                  (w) => w.code.trim().toUpperCase() !== clean
                );
                const nextOrder = (paperRef.current.radarOrder ?? []).filter(
                  (c) => c.trim().toUpperCase() !== clean
                );
                const hiddenSet = new Set(
                  (paperRef.current.radarHiddenCodes ?? []).map((c) => c.trim().toUpperCase())
                );
                hiddenSet.add(clean);
                void updatePaper({
                  ...paperRef.current,
                  watchlist: nextWl,
                  radarOrder: nextOrder,
                  radarHiddenCodes: Array.from(hiddenSet),
                });
                notify(`已從雲端排程顯示、自選與盤中盯盤同步移除 ${clean}！（點「同步推播」可複製更新後的代號清單）`);
              }}
              onChangeWatchlist={(next: WatchStockItem[], focusCode?: string) => {
                const curPaper = paperRef.current;
                const prevCodes = new Set(
                  (curPaper.watchlist ?? []).map((w) => normalizeCode(w.code))
                );
                const nextCodes = new Set(next.map((w) => normalizeCode(w.code)));
                const removedCodes = Array.from(prevCodes).filter((c) => !nextCodes.has(c));
                const addedCodes = Array.from(nextCodes).filter((c) => !prevCodes.has(c));
                const cleanFocus = focusCode ? normalizeCode(focusCode) : "";
                const codesToPromote = [
                  ...(cleanFocus ? [cleanFocus] : []),
                  ...addedCodes,
                ];

                const baseOrder = (curPaper.radarOrder ?? []).filter(
                  (c) => !removedCodes.includes(normalizeCode(c))
                );
                const fallbackVisible = [
                  ...(snap.watchlist_updates ?? []).map((u) => u.code),
                  ...next.map((w) => w.code),
                ].filter((c) => !removedCodes.includes(normalizeCode(c)));

                const nextOrder =
                  codesToPromote.length > 0
                    ? prependCodesToOrder(baseOrder, fallbackVisible, codesToPromote)
                    : baseOrder;

                const hiddenSet = new Set(
                  (curPaper.radarHiddenCodes ?? []).map((c) => normalizeCode(c))
                );
                // Deleted in 今日決策 -> also hide from 盤中盯盤 immediately
                removedCodes.forEach((c) => hiddenSet.add(c));
                // Newly added or re-focused -> ensure visible in all 3 lists immediately
                codesToPromote.forEach((c) => hiddenSet.delete(c));

                void updatePaper({
                  ...curPaper,
                  watchlist: next,
                  radarOrder: nextOrder,
                  radarHiddenCodes: Array.from(hiddenSet),
                });
                if (codesToPromote.length > 0) {
                  void refreshLiveCharts(codesToPromote);
                }
              }}
              onSaveKeys={(fm, gm) =>
                updatePaper({ ...paper, finmindToken: fm, geminiApiKey: gm })
              }
              onSimBuy={handleSimBuyFromWatchlist}
              notify={notify}
            />

            {/* 10-Stage Funnel */}
            <div className="rounded-2xl border border-slate-800 bg-panel p-4">
              <div className="mb-2 flex items-center justify-between">
                <h2 className="text-xs font-semibold text-slate-300">
                  量化十關篩選漏斗（全市場過濾統計）
                </h2>
                <span className="text-[11px] text-slate-400">
                  量化過關 {funnel[funnel.length - 1]?.count ?? 0} / {funnel[0]?.count ?? 0} 檔
                </span>
              </div>
              <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
                {funnel.slice(1).map((f) => (
                  <div key={f.stage} className="rounded-lg bg-panelSoft px-2.5 py-1.5 text-[11px] flex justify-between">
                    <span className="truncate text-slate-400">
                      {STAGE_LABELS[f.stage] ?? f.stage}
                    </span>
                    <span className="font-mono font-semibold text-slate-200">{f.count}</span>
                  </div>
                ))}
              </div>
            </div>

            {/* Collapsed Auto-Filtered REJECT Section */}
            {rejected_candidates.length > 0 && (
              <div className="rounded-2xl border border-slate-800/70 bg-panel/60 p-3">
                <button
                  onClick={() => setShowRejected((v) => !v)}
                  className="flex w-full items-center justify-between text-xs text-slate-400 hover:text-slate-200"
                >
                  <span>
                    🛡️ 已自動排雷隱藏 {rejected_candidates.length} 檔（處置股或重大利空，不列入推薦與推播）
                  </span>
                  {showRejected ? (
                    <ChevronUp className="h-4 w-4" />
                  ) : (
                    <ChevronDown className="h-4 w-4" />
                  )}
                </button>
                {showRejected && (
                  <div className="mt-2.5 divide-y divide-slate-800 border-t border-slate-800 pt-2 text-xs">
                    {rejected_candidates.map((r) => (
                      <div key={r.code} className="py-2 flex flex-wrap justify-between gap-1">
                        <span className="font-medium text-slate-300">
                          {r.code} {r.name} ({r.industry})
                        </span>
                        <span className="text-emerald-400">{r.ai_summary}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* ================= TAB 4 (UNIFIED): 真實帳本＆ETF 配置（個股＋任意ETF合併，無4檔上限） ================= */}
        {tab === "journal" && (() => {
          const etfRealizedPnl = etfReplay.realized.reduce((s, t) => s + t.net_pnl, 0);
          const stockUnrealizedPnl = stockReplay.holdings.reduce((s, h) => {
            const px = latestPrices[h.code] ?? h.avgPrice;
            return s + estimateNetPnl(h.avgPrice, px, h.shares, false, "LONG", h.code);
          }, 0);
          const etfUnrealizedPnl =
            etfReplay.holdings.length > 0
              ? etfReplay.holdings.reduce((s, h) => {
                  const px = latestPrices[h.code] ?? h.avgPrice;
                  return s + estimateNetPnl(h.avgPrice, px, h.shares, false, "LONG", h.code);
                }, 0)
              : pnl6208 + pnl631l;
          const totalRealizedAll = realStats.total_net_pnl + etfRealizedPnl;
          const totalUnrealizedAll = Math.round(stockUnrealizedPnl + etfUnrealizedPnl);
          const combinedTotalPnl = totalRealizedAll + totalUnrealizedAll;
          const allRealizedList = [...stockReplay.realized, ...etfReplay.realized].sort((a, b) =>
            a.exit_date < b.exit_date ? 1 : -1
          );
          const etfHeldCount =
            etfReplay.holdings.length > 0
              ? etfReplay.holdings.length
              : (effectiveSettings.held006208Shares > 0 ? 1 : 0) +
                (effectiveSettings.held00631LShares > 0 ? 1 : 0);
          const totalHeldCount = stockReplay.holdings.length + etfHeldCount;

          return (
            <div className="space-y-4">
              {/* Unified Real Performance Scoreboard (Stocks + ANY ETFs combined, NO 4-stock cap!) */}
              <div className="rounded-2xl border border-red-500/30 bg-panel p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-bold text-slate-100">
                      📒 我的真實總投資成績單（個股 ＋ 任意 ETF 合併計算）
                    </h2>
                    <p className="mt-0.5 text-[11px] text-slate-400">
                      僅記錄真實券商成交的個股與所有 ETF（支援自由輸入任何 ETF 代號、無持倉檔數上限）；模擬演練統一於「模擬操盤」分頁。
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      onClick={() => setSyncModalOpen(true)}
                      className="flex items-center gap-1 rounded-xl border border-sky-500/40 bg-sky-500/10 px-2.5 py-1 text-[11px] font-semibold text-sky-300 hover:bg-sky-500/20"
                    >
                      <Cloud className="h-3.5 w-3.5" /> Gmail同步
                    </button>
                    <button
                      onClick={handleExportJson}
                      className="flex items-center gap-1 rounded-xl border border-slate-700 px-2.5 py-1 text-[11px] text-slate-200 hover:bg-slate-800"
                    >
                      <Download className="h-3.5 w-3.5" /> 匯出
                    </button>
                    <label className="flex cursor-pointer items-center gap-1 rounded-xl border border-slate-700 px-2.5 py-1 text-[11px] text-slate-200 hover:bg-slate-800">
                      <Upload className="h-3.5 w-3.5" /> 匯入
                      <input type="file" accept=".json" onChange={handleImportJson} className="hidden" />
                    </label>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
                  <div className="rounded-xl bg-panelSoft p-2.5">
                    <div className="text-slate-400">合併總損益 (已實現+未實現)</div>
                    <div className={`mt-0.5 text-base font-bold ${twColor(combinedTotalPnl)}`}>
                      {fmtNtd(combinedTotalPnl)}
                    </div>
                  </div>
                  <div className="rounded-xl bg-panelSoft p-2.5">
                    <div className="text-slate-400">已實現淨損益 (股/ETF)</div>
                    <div className={`mt-0.5 text-base font-bold ${twColor(totalRealizedAll)}`}>
                      {fmtNtd(totalRealizedAll)}
                    </div>
                    <div className="text-[10px] text-slate-400">
                      股 {fmtNtd(realStats.total_net_pnl)} · ETF {fmtNtd(etfRealizedPnl)}
                    </div>
                  </div>
                  <div className="rounded-xl bg-panelSoft p-2.5">
                    <div className="text-slate-400">未實現損益 (股/ETF)</div>
                    <div className={`mt-0.5 text-base font-bold ${twColor(totalUnrealizedAll)}`}>
                      {fmtNtd(totalUnrealizedAll)}
                    </div>
                    <div className="text-[10px] text-slate-400">
                      股 {fmtNtd(stockUnrealizedPnl)} · ETF {fmtNtd(etfUnrealizedPnl)}
                    </div>
                  </div>
                  <div className="rounded-xl bg-panelSoft p-2.5">
                    <div className="text-slate-400">真實總持倉 (無上限) / 勝率</div>
                    <div className="mt-0.5 text-base font-bold text-slate-100">
                      {totalHeldCount} 檔{" "}
                      <span className="text-xs font-normal text-slate-400">
                        (股{stockReplay.holdings.length}＋ETF{etfHeldCount})
                      </span>
                    </div>
                    <div className="text-[10px] text-twUp">
                      {realStats.total_trades === 0
                        ? "個股尚無已平倉賣出"
                        : `個股勝率 ${(realStats.win_rate * 100).toFixed(1)}% (${realStats.wins}勝${realStats.losses}敗)`}
                    </div>
                  </div>
                </div>

                {allRealizedList.length > 0 && (
                  <div className="space-y-1.5 border-t border-slate-800 pt-2.5">
                    <div className="text-[11px] font-semibold text-slate-300">
                      近期真實已實現損益明細（個股＋ETF 合併）：
                    </div>
                    {allRealizedList.slice(0, 12).map((t, i) => (
                      <div key={i} className="flex justify-between rounded-xl bg-panelSoft px-3 py-2 text-xs">
                        <span>
                          <strong>{t.code} {t.name}</strong> · {t.shares}股 ({t.entry_price} → {t.exit_price}) · 持有 {t.hold_days} 天
                        </span>
                        <span className={`font-bold ${twColor(t.net_pnl)}`}>{fmtNtd(t.net_pnl)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Top-Level Switcher inside Unified Tab: Real Ledger vs ETF Allocation vs Dividend ETF Ranking */}
              <div className="grid grid-cols-3 gap-2 text-xs">
                <button
                  type="button"
                  onClick={() => setJournalSubTab("ledger")}
                  className={`rounded-xl border py-2.5 px-1 font-bold transition ${
                    journalSubTab === "ledger"
                      ? "border-red-500 bg-red-500/15 text-red-200"
                      : "border-slate-800 bg-panel text-slate-400 hover:text-slate-200"
                  }`}
                >
                  📒 真實進出帳本
                </button>
                <button
                  type="button"
                  onClick={() => setJournalSubTab("etf_plan")}
                  className={`rounded-xl border py-2.5 px-1 font-bold transition ${
                    journalSubTab === "etf_plan"
                      ? "border-amber-500 bg-amber-500/15 text-amber-200"
                      : "border-slate-800 bg-panel text-slate-400 hover:text-slate-200"
                  }`}
                >
                  📊 配置＆高低價
                </button>
                <button
                  type="button"
                  onClick={() => setJournalSubTab("dividends")}
                  className={`rounded-xl border py-2.5 px-1 font-bold transition ${
                    journalSubTab === "dividends"
                      ? "border-emerald-500 bg-emerald-500/15 text-emerald-200"
                      : "border-slate-800 bg-panel text-slate-400 hover:text-slate-200"
                  }`}
                >
                  💰 配息時間＆排行
                </button>
              </div>
            </div>
          );
        })()}

        {/* SUB-TAB C: 配息 ETF 除息時間、金額與同價位配息率排行 */}
        {tab === "journal" && journalSubTab === "dividends" && (
          <EtfDividendPanel
            finmindToken={paper.finmindToken}
            heldEtfCodes={etfReplay.holdings.map((h) => h.code)}
            onAddToWatchlist={handleAddToWatchlistOnly}
            notify={notify}
          />
        )}

        {/* SUB-TAB B: ETF 核心池配置（006208 + 00631L 比例滑桿＆高低點價位表） */}
        {tab === "journal" && journalSubTab === "etf_plan" && (
          <div className="space-y-4">
            {/* Allocation Ratio Mode Switcher: AI Auto vs Custom Sliders */}
            <div className="rounded-2xl border border-amber-500/30 bg-panel p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-bold text-slate-100">
                    配置比例控制（同步連動「App 模擬操盤艙」與本月預算）
                  </h2>
                  <p className="text-[11px] text-slate-400">
                    可交由 AI 依大盤多空/過熱自動建議，或自己拉高正二 / 個股比例測試操盤。
                  </p>
                </div>
                <div className="flex rounded-xl border border-slate-700 bg-panelSoft p-0.5 text-xs">
                  <button
                    type="button"
                    onClick={() => updateSettings({ allocationMode: "AI_AUTO" })}
                    className={`rounded-lg px-3 py-1 font-semibold transition ${
                      (settings.allocationMode ?? "AI_AUTO") === "AI_AUTO"
                        ? "bg-red-500 text-white"
                        : "text-slate-400"
                    }`}
                  >
                    🤖 AI 動態建議
                  </button>
                  <button
                    type="button"
                    onClick={() => updateSettings({ allocationMode: "CUSTOM" })}
                    className={`rounded-lg px-3 py-1 font-semibold transition ${
                      settings.allocationMode === "CUSTOM"
                        ? "bg-amber-500 text-slate-950"
                        : "text-slate-400"
                    }`}
                  >
                    🎛️ 自訂持股比例
                  </button>
                </div>
              </div>

              {settings.allocationMode === "CUSTOM" ? (
                <div className="space-y-3 rounded-xl bg-panelSoft p-3 text-xs">
                  <div className="flex flex-wrap gap-1.5">
                    {[
                      { label: "穩健防禦 (6208:50% / 正二:10% / 個股:40%)", w631: 0.1, wSw: 0.4 },
                      { label: "標準雙池 (6208:35% / 正二:15% / 個股:50%)", w631: 0.15, wSw: 0.5 },
                      { label: "積極拉高正二 (6208:20% / 正二:30% / 個股:50%)", w631: 0.3, wSw: 0.5 },
                      { label: "重倉個股波段 (6208:15% / 正二:15% / 個股:70%)", w631: 0.15, wSw: 0.7 },
                    ].map((preset, idx) => (
                      <button
                        key={idx}
                        type="button"
                        onClick={() =>
                          updateSettings({
                            allocationMode: "CUSTOM",
                            customWeight00631L: preset.w631,
                            customWeightSwing: preset.wSw,
                          })
                        }
                        className="rounded-lg border border-slate-700 bg-bgDeep px-2.5 py-1 text-[11px] text-slate-200 hover:border-amber-400"
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>

                  <div className="space-y-2 pt-1">
                    <div>
                      <div className="flex justify-between">
                        <span>00631L 正二目標比例</span>
                        <strong className="text-amber-300">
                          {Math.round((settings.customWeight00631L ?? 0.2) * 100)}%
                        </strong>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={60}
                        step={5}
                        value={Math.round((settings.customWeight00631L ?? 0.2) * 100)}
                        onChange={(e) => {
                          const w631 = Number(e.target.value) / 100;
                          const curSw = settings.customWeightSwing ?? 0.5;
                          updateSettings({
                            customWeight00631L: w631,
                            customWeightSwing: Math.min(curSw, Number((1 - w631).toFixed(2))),
                          });
                        }}
                        className="w-full accent-amber-400"
                      />
                    </div>
                    <div>
                      <div className="flex justify-between">
                        <span>個股波段池目標比例</span>
                        <strong className="text-red-400">
                          {Math.round((settings.customWeightSwing ?? 0.5) * 100)}%
                        </strong>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={Math.round((1 - (settings.customWeight00631L ?? 0.2)) * 100)}
                        step={5}
                        value={Math.round((settings.customWeightSwing ?? 0.5) * 100)}
                        onChange={(e) =>
                          updateSettings({
                            customWeightSwing: Number(e.target.value) / 100,
                          })
                        }
                        className="w-full accent-red-500"
                      />
                    </div>
                    <div className="flex justify-between border-t border-slate-800 pt-1.5 text-slate-300">
                      <span>006208 富邦台50 底倉比例（自動平衡剩餘）</span>
                      <strong className="text-sky-400">
                        {Math.max(
                          0,
                          Math.round(
                            (1 -
                              (settings.customWeight00631L ?? 0.2) -
                              (settings.customWeightSwing ?? 0.5)) *
                              100
                          )
                        )}
                        %
                      </strong>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="rounded-xl bg-panelSoft px-3 py-2 text-xs text-slate-300">
                  目前由 AI 依台股位階動態配比：006208{" "}
                  <strong>{(liveEtfPlan.etf_006208.target_weight * 100).toFixed(0)}%</strong> ·
                  00631L 正二{" "}
                  <strong>{(liveEtfPlan.etf_00631l.target_weight * 100).toFixed(0)}%</strong> ·
                  個股波段{" "}
                  <strong>
                    {Math.round(
                      (1 -
                        liveEtfPlan.etf_006208.target_weight -
                        liveEtfPlan.etf_00631l.target_weight) *
                        100
                    )}
                    %
                  </strong>
                </div>
              )}
            </div>
            {/* Interactive Budget & Existing Holdings Card */}
            <div className="rounded-2xl border border-slate-800 bg-panel p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold">
                  現有資金、每月新預算與目前 ETF 持股設定（自動記憶於手機）
                </h2>
              </div>
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 text-xs">
                <div>
                  <label className="text-slate-400">現有可用現金預算 (NT$)</label>
                  <input
                    type="number"
                    value={settings.existingCashBudget}
                    onChange={(e) =>
                      updateSettings({ existingCashBudget: Math.max(0, Number(e.target.value)) })
                    }
                    className="mt-1 w-full rounded-xl border border-slate-700 bg-panelSoft px-3 py-2 text-slate-100 font-semibold"
                  />
                </div>
                <div>
                  <label className="text-slate-400">每月新投入預算 (NT$)</label>
                  <input
                    type="number"
                    value={settings.monthlyNewBudget}
                    onChange={(e) =>
                      updateSettings({ monthlyNewBudget: Math.max(0, Number(e.target.value)) })
                    }
                    className="mt-1 w-full rounded-xl border border-slate-700 bg-panelSoft px-3 py-2 text-slate-100 font-semibold"
                  />
                </div>
                <div className="col-span-2 sm:col-span-1 rounded-xl bg-panelSoft p-2.5 flex flex-col justify-center">
                  <div className="text-[11px] text-slate-400">含 ETF 總資產規模</div>
                  <div className="text-base font-bold text-amber-300">
                    NT${liveEtfPlan.total_capital.toLocaleString()}
                  </div>
                </div>
                <div>
                  <label className="text-slate-400">006208 目前持有股數{etfLedgerCodes.has("006208") ? "（依帳本）" : ""}</label>
                  <input
                    type="number"
                    value={effectiveSettings.held006208Shares}
                    disabled={etfLedgerCodes.has("006208")}
                    onChange={(e) =>
                      updateSettings({ held006208Shares: Math.max(0, Number(e.target.value)) })
                    }
                    className="mt-1 w-full rounded-xl border border-slate-700 bg-panelSoft px-3 py-2 text-slate-100 disabled:opacity-60"
                  />
                </div>
                <div>
                  <label className="text-slate-400">006208 持有均價</label>
                  <input
                    type="number"
                    step="0.05"
                    value={Number(effectiveSettings.avgCost006208.toFixed(2))}
                    disabled={etfLedgerCodes.has("006208")}
                    onChange={(e) =>
                      updateSettings({ avgCost006208: Math.max(0, Number(e.target.value)) })
                    }
                    className="mt-1 w-full rounded-xl border border-slate-700 bg-panelSoft px-3 py-2 text-slate-100 disabled:opacity-60"
                  />
                </div>
                <div className="rounded-xl bg-panelSoft p-2.5 flex flex-col justify-center">
                  <div className="text-[11px] text-slate-400">006208 帳面損益</div>
                  <div className={`font-bold ${twColor(pnl6208)}`}>{fmtNtd(pnl6208)}</div>
                </div>
                <div>
                  <label className="text-slate-400">00631L (正二) 持有股數{etfLedgerCodes.has("00631L") ? "（依帳本）" : ""}</label>
                  <input
                    type="number"
                    value={effectiveSettings.held00631LShares}
                    disabled={etfLedgerCodes.has("00631L")}
                    onChange={(e) =>
                      updateSettings({ held00631LShares: Math.max(0, Number(e.target.value)) })
                    }
                    className="mt-1 w-full rounded-xl border border-slate-700 bg-panelSoft px-3 py-2 text-slate-100 disabled:opacity-60"
                  />
                </div>
                <div>
                  <label className="text-slate-400">00631L 持有均價</label>
                  <input
                    type="number"
                    step="0.05"
                    value={Number(effectiveSettings.avgCost00631L.toFixed(2))}
                    disabled={etfLedgerCodes.has("00631L")}
                    onChange={(e) =>
                      updateSettings({ avgCost00631L: Math.max(0, Number(e.target.value)) })
                    }
                    className="mt-1 w-full rounded-xl border border-slate-700 bg-panelSoft px-3 py-2 text-slate-100 disabled:opacity-60"
                  />
                </div>
                <div className="rounded-xl bg-panelSoft p-2.5 flex flex-col justify-center">
                  <div className="text-[11px] text-slate-400">00631L 帳面損益</div>
                  <div className={`font-bold ${twColor(pnl631l)}`}>{fmtNtd(pnl631l)}</div>
                </div>
              </div>
            </div>

            {/* Monthly Budget Split Banner */}
            <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4 space-y-2">
              <div className="text-xs font-semibold text-amber-300">
                📅 本月新投入預算 NT${settings.monthlyNewBudget.toLocaleString()} 建議分配（依目前盤勢動態調整）
              </div>
              <p className="text-xs text-slate-200">{liveEtfPlan.regime_summary}</p>
              <div className="grid grid-cols-3 gap-2 pt-1 text-xs">
                <div className="rounded-xl bg-bgDeep/70 p-2.5">
                  <div className="text-[11px] text-slate-400">買入 006208</div>
                  <div className="mt-0.5 font-bold text-slate-100">
                    {liveEtfPlan.etf_006208.monthly_buy_shares} 股
                  </div>
                  <div className="text-[10px] text-slate-400">
                    約 NT${liveEtfPlan.etf_006208.monthly_alloc_ntd.toLocaleString()}
                  </div>
                </div>
                <div className="rounded-xl bg-bgDeep/70 p-2.5">
                  <div className="text-[11px] text-slate-400">買入 00631L 正二</div>
                  <div className="mt-0.5 font-bold text-slate-100">
                    {liveEtfPlan.etf_00631l.monthly_buy_shares} 股
                  </div>
                  <div className="text-[10px] text-slate-400">
                    約 NT${liveEtfPlan.etf_00631l.monthly_alloc_ntd.toLocaleString()}
                  </div>
                </div>
                <div className="rounded-xl bg-bgDeep/70 p-2.5">
                  <div className="text-[11px] text-slate-400">撥入個股波段池</div>
                  <div className="mt-0.5 font-bold text-amber-300">
                    NT${liveEtfPlan.monthly_to_swing_ntd.toLocaleString()}
                  </div>
                  <div className="text-[10px] text-slate-400">保留等待突破股</div>
                </div>
              </div>
            </div>

            {/* 006208 + 00631L Timing & High-Exit Cards */}
            {[liveEtfPlan.etf_006208, liveEtfPlan.etf_00631l].map((etf) => {
              const delta = etf.rebalance_delta_shares;
              const isTrim = delta < 0;
              return (
                <div
                  key={etf.code}
                  className="rounded-2xl border border-slate-800 bg-panel p-4 space-y-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span className="text-lg font-bold">{etf.code}</span>{" "}
                      <span className="font-semibold">{etf.name}</span>{" "}
                      <span className="text-xs text-slate-400">現價 {etf.price.toFixed(2)}</span>
                    </div>
                    <span className="rounded-full border border-slate-700 bg-panelSoft px-3 py-0.5 text-xs font-semibold">
                      {etf.signal_label}
                    </span>
                  </div>
                  <p className="text-xs text-slate-300">{etf.reason}</p>
                  <div className="grid grid-cols-3 gap-2 text-xs">
                    <div className="rounded-xl bg-panelSoft p-2.5">
                      <div className="text-[11px] text-slate-400">目前市值 (佔比)</div>
                      <div className="mt-0.5 font-semibold">
                        NT${etf.current_value.toLocaleString()} (
                        {(etf.current_weight * 100).toFixed(1)}%)
                      </div>
                    </div>
                    <div className="rounded-xl bg-panelSoft p-2.5">
                      <div className="text-[11px] text-slate-400">目標配置權重</div>
                      <div className="mt-0.5 font-semibold text-amber-300">
                        {(etf.target_weight * 100).toFixed(0)}%
                      </div>
                    </div>
                    <div className="rounded-xl bg-panelSoft p-2.5">
                      <div className="text-[11px] text-slate-400">現有部位調整建議</div>
                      <div
                        className={`mt-0.5 font-bold ${
                          isTrim ? "text-emerald-400" : delta > 0 ? "text-red-400" : "text-slate-300"
                        }`}
                      >
                        {isTrim
                          ? `高點減碼賣出 ${Math.abs(delta)} 股`
                          : delta > 0
                          ? `可分批補齊 +${delta} 股`
                          : "比重適中續抱"}
                      </div>
                    </div>
                  </div>
                  {etf.dip_buy_price && etf.overheat_sell_price && (
                    <div className="rounded-xl border border-amber-500/25 bg-bgDeep/70 p-2.5 space-y-1.5 text-xs">
                      <div className="text-[11px] font-semibold text-amber-300">
                        🎯 高低點加減碼實際參考價位（依大盤位階換算）
                      </div>
                      <div className="grid grid-cols-3 gap-2">
                        <div className="rounded-lg bg-red-500/10 border border-red-500/25 p-2">
                          <div className="text-[10px] text-slate-400">🟢 逢低加碼買點</div>
                          <div className="font-bold text-twUp">
                            &le; {etf.dip_buy_price.toFixed(2)} 元
                          </div>
                          <div className="text-[10px] text-slate-400">
                            大盤 &le; {etf.taiex_dip_level?.toLocaleString()} 點
                          </div>
                        </div>
                        <div className="rounded-lg bg-slate-800/70 border border-slate-700 p-2">
                          <div className="text-[10px] text-slate-400">⚖️ 季線支撐參考</div>
                          <div className="font-bold text-slate-100">
                            {(etf.ma60_ref_price ?? etf.price).toFixed(2)} 元
                          </div>
                          <div className="text-[10px] text-slate-400">
                            大盤 60MA {Math.round(liveEtfPlan.taiex_ma60).toLocaleString()} 點
                          </div>
                        </div>
                        <div className="rounded-lg bg-emerald-500/10 border border-emerald-500/25 p-2">
                          <div className="text-[10px] text-slate-400">🟠 高檔減碼／不追高</div>
                          <div className="font-bold text-twDown">
                            &ge; {etf.overheat_sell_price.toFixed(2)} 元
                          </div>
                          <div className="text-[10px] text-slate-400">
                            大盤 &ge; {etf.taiex_overheat_level?.toLocaleString()} 點
                          </div>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {/* ================= TAB LIVE: 盤中 5 分鐘即時戰情室（手動追蹤＋AI推薦＋停損警報＋AI同步篩選模擬） ================= */}
        {tab === "live" && (
          <LiveRadarPanel
            marketSession={liveMarketSession}
            marketBear={market.bear}
            budget={settings.allocatedForwardBudget * fwd.defense.risk_scale}
            availableSimCash={paper.appSim?.cash ?? 40000}
            candidates={candidates}
            resilientCandidates={resilient_candidates}
            surgeRadar={surge_radar}
            watchlist={paper.watchlist ?? []}
            watchlistUpdates={snap.watchlist_updates ?? []}
            ledgerHoldings={[...stockReplay.holdings, ...etfReplay.holdings]}
            simPositions={paper.appSim?.stockPositions ?? []}
            pendingOrders={paper.appSim?.pendingOrders ?? []}
            manualPositions={paper.positions}
            radarOrder={paper.radarOrder ?? []}
            radarHiddenCodes={paper.radarHiddenCodes ?? []}
            dailyCharts={{ ...snap.charts, ...liveCharts }}
            intradayCharts={{ ...(snap.intraday_charts ?? {}), ...liveIntraCharts }}
            liveQuotes={liveQuotes}
            aiSimItems={aiSimItems}
            aiSimLogs={aiSimLogs}
            stopAlerts={stopAlerts}
            autoRefreshEnabled={autoRefreshEnabled}
            secondsUntilRefresh={secondsUntilRefresh}
            lastRefreshedAt={lastRefreshedAt}
            isRefreshing={refreshingCharts}
            telegramBotToken={paper.telegramBotToken ?? ""}
            telegramChatId={paper.telegramChatId ?? ""}
            intradayProxyUrl={paper.intradayProxyUrl ?? ""}
            fugleApiKey={paper.fugleApiKey ?? ""}
            stockDirectory={snap.stock_directory}
            newsDigests={snap.news_digests}
            regulatoryAlerts={snap.regulatory_alerts}
            oddLotPrices={snap.odd_lot_prices}
            onToggleAutoRefresh={() => setAutoRefreshEnabled((v) => !v)}
            onManualRefreshNow={() => {
              setSecondsUntilRefresh(300);
              void runSilentFiveMinCycle();
            }}
            onQuickAddWatchCode={async (rawCode) => {
              const clean = rawCode.trim().toUpperCase();
              const meta = await lookupStockAsync(
                clean,
                snap.stock_directory,
                paper.finmindToken
              );
              const nextHidden = (paper.radarHiddenCodes ?? []).filter((c) => c !== clean);
              if (nextHidden.length !== (paper.radarHiddenCodes ?? []).length) {
                await updatePaper({ ...paperRef.current, radarHiddenCodes: nextHidden });
              }
              await handleAddToWatchlistOnly(clean, meta.name);
              void runSilentFiveMinCycle();
            }}
            onChangeRadarOrder={(nextOrder) => {
              void updatePaper({ ...paperRef.current, radarOrder: nextOrder });
            }}
            onHideRadarCode={(codeToHide) => {
              const clean = codeToHide.trim().toUpperCase();
              const curHidden = paper.radarHiddenCodes ?? [];
              if (!curHidden.includes(clean)) {
                void updatePaper({
                  ...paperRef.current,
                  radarHiddenCodes: [...curHidden, clean],
                });
                notify(`已於盤中盯盤暫時隱藏 ${clean}（自選與持倉不受影響，可隨時點「已隱藏」還原）`);
              }
            }}
            onUnhideRadarCode={(codeToRestore) => {
              const clean = codeToRestore.trim().toUpperCase();
              const nextHidden = (paperRef.current.radarHiddenCodes ?? []).filter(
                (c) => c.trim().toUpperCase() !== clean
              );
              void updatePaper({
                ...paperRef.current,
                radarHiddenCodes: nextHidden,
              });
              notify(`已還原顯示 ${clean} 至盤中盯盤！`);
            }}
            onResetRadarCustom={() => {
              void updatePaper({
                ...paperRef.current,
                radarOrder: [],
                radarHiddenCodes: [],
              });
              notify("已恢復盤中盯盤預設排序（持股/模擬 > ETF > 純追蹤）並還原隱藏標的！");
            }}
            onPlaceSimOrder={(od) => {
              void placeUnifiedSimOrder(od);
            }}
            onSaveTelegramConfig={(botToken, chatId, proxyUrl, fugleKey) => {
              void updatePaper({
                ...paperRef.current,
                telegramBotToken: botToken,
                telegramChatId: chatId,
                intradayProxyUrl: proxyUrl ?? paperRef.current.intradayProxyUrl ?? "",
                fugleApiKey: fugleKey ?? paperRef.current.fugleApiKey ?? "",
              });
            }}
            onClearAlerts={() => setStopAlerts([])}
            notify={notify}
          />
        )}

        {/* ================= TAB SECTORS: 產業／主題分類篩選 ＆ 大戶籌碼回測 ================= */}
        {tab === "sectors" && (
          <SectorExplorerPanel
            sectorExplorer={snap.sector_explorer}
            whaleRadar={snap.whale_radar}
            whaleAbReport={snap.whale_ab_report}
            charts={{ ...snap.charts, ...liveCharts }}
            finmindToken={paper.finmindToken}
            onAddToWatchlist={handleAddToWatchlistOnly}
            onQuickSimOrder={(od) => {
              void placeUnifiedSimOrder(od);
            }}
          />
        )}

        {/* ================= TAB 3: 雙軌模擬操盤艙（AI 全自動模擬 vs 我的手動模擬） ================= */}
        {tab === "forward" && (
          <AppSimPanel
            tradeDate={snap.meta.trade_date}
            aiEtfPlan={snap.etf}
            etfPlan={liveEtfPlan}
            forwardLive={fwd}
            candidates={candidates}
            surgeRadar={surge_radar}
            watchlist={paper.watchlist ?? []}
            marketContext={marketContext}
            charts={snap.charts}
            intradayCharts={{ ...(snap.intraday_charts ?? {}), ...liveIntraCharts }}
            liveCharts={liveCharts}
            refreshingCharts={refreshingCharts}
            onRefreshLiveCharts={refreshLiveCharts}
            onAddToWatchlist={handleAddToWatchlistOnly}
            stockDirectory={snap.stock_directory}
            finmindToken={paper.finmindToken}
            allocationMode={settings.allocationMode ?? "AI_AUTO"}
            appSim={paper.appSim}
            onChangeSim={(nextSim) => {
              const accId = nextSim.accountId ?? paper.activeSimAccountId ?? "default";
              const curList = paper.simAccounts && paper.simAccounts.length > 0
                ? paper.simAccounts
                : [{ ...nextSim, accountId: accId, accountName: nextSim.accountName ?? "主模擬倉" }];
              const updatedList = curList.some((a) => (a.accountId ?? "default") === accId)
                ? curList.map((a) => ((a.accountId ?? "default") === accId ? { ...nextSim, accountId: accId } : a))
                : [...curList, { ...nextSim, accountId: accId }];
              void updatePaper({
                ...paper,
                appSim: { ...nextSim, accountId: accId },
                simAccounts: updatedList,
                activeSimAccountId: accId,
              });
            }}
            oddLotPrices={{
              ...(snap.odd_lot_prices ?? {}),
              ...Object.fromEntries(
                Object.entries(liveQuotes)
                  .filter(([, q]) => q.oddLot && q.oddLot.price > 0)
                  .map(([c, q]) => [c.trim().toUpperCase(), q.oddLot!])
              ),
            }}
            regulatoryAlerts={snap.regulatory_alerts}
            radarOrder={paper.radarOrder ?? []}
            hiddenWatchlistIds={paper.hiddenWatchlistIds ?? []}
            onChangeHiddenWatchlistIds={(ids) =>
              void updatePaper({ ...paper, hiddenWatchlistIds: ids })
            }
            simAccounts={
              paper.simAccounts && paper.simAccounts.length > 0
                ? paper.simAccounts
                : paper.appSim
                ? [{ ...paper.appSim, accountId: paper.appSim.accountId ?? "default", accountName: paper.appSim.accountName ?? "主模擬倉" }]
                : []
            }
            activeSimAccountId={paper.activeSimAccountId ?? paper.appSim?.accountId ?? "default"}
            onSelectSimAccount={(accId) => {
              const target = (paper.simAccounts ?? []).find((a) => (a.accountId ?? "default") === accId);
              if (target) {
                void updatePaper({ ...paper, appSim: target, activeSimAccountId: accId });
                notify(`已切換模擬帳本：${target.accountName ?? "主模擬倉"}`);
              }
            }}
            onCreateSimAccount={(name, capital) => {
              const newId = `acc-${Date.now()}`;
              const newAcc: AppSimPortfolio = {
                accountId: newId,
                accountName: name,
                inceptionDate: snap.meta.trade_date,
                initialCapital: capital,
                cash: capital,
                shares006208: 0,
                avg006208: 0,
                shares00631L: 0,
                avg00631L: 0,
                stockPositions: [],
                pendingOrders: [],
                closedTrades: [],
                logs: [`${snap.meta.trade_date} 建立獨立模擬帳本「${name}」（初始本金 NT$${capital.toLocaleString()}）`],
              };
              const baseList =
                paper.simAccounts && paper.simAccounts.length > 0
                  ? paper.simAccounts
                  : paper.appSim
                  ? [{ ...paper.appSim, accountId: "default", accountName: "主模擬倉" }]
                  : [];
              void updatePaper({
                ...paper,
                appSim: newAcc,
                simAccounts: [...baseList, newAcc],
                activeSimAccountId: newId,
              });
              notify(`已建立並切換至新模擬帳本「${name}」`);
            }}
            aiCapitalTopUp={paper.aiCapitalTopUp ?? 0}
            onChangeAiCapitalTopUp={(nextTopUp) =>
              updatePaper({ ...paper, aiCapitalTopUp: nextTopUp })
            }
            aiDayTradeSim={paper.aiDayTradeSim ?? DEFAULT_AI_DAY_TRADE_SIM}
            onChangeAiDayTradeSim={(nextAiDt) => {
              const curP = paperRef.current;
              const accId = nextAiDt.accountId ?? curP.activeAiDayTradeAccountId ?? "ai-default";
              const stampedAi: AiDayTradeSimState = {
                ...nextAiDt,
                accountId: accId,
                accountName: nextAiDt.accountName ?? "AI 主模擬帳本（5分K雙軌）",
              };
              const curList =
                curP.aiDayTradeAccounts && curP.aiDayTradeAccounts.length > 0
                  ? curP.aiDayTradeAccounts
                  : [stampedAi];
              const updatedList = curList.some((a) => (a.accountId ?? "ai-default") === accId)
                ? curList.map((a) => ((a.accountId ?? "ai-default") === accId ? stampedAi : a))
                : [...curList, stampedAi];
              void updatePaper({
                ...curP,
                aiDayTradeSim: stampedAi,
                aiDayTradeAccounts: updatedList,
                activeAiDayTradeAccountId: accId,
              });
            }}
            aiDayTradeAccounts={
              paper.aiDayTradeAccounts && paper.aiDayTradeAccounts.length > 0
                ? paper.aiDayTradeAccounts
                : [
                    {
                      ...(paper.aiDayTradeSim ?? DEFAULT_AI_DAY_TRADE_SIM),
                      accountId: paper.aiDayTradeSim?.accountId ?? "ai-default",
                      accountName:
                        paper.aiDayTradeSim?.accountName ?? "AI 主模擬帳本（5分K雙軌）",
                    },
                  ]
            }
            activeAiDayTradeAccountId={
              paper.activeAiDayTradeAccountId ?? paper.aiDayTradeSim?.accountId ?? "ai-default"
            }
            onSelectAiDayTradeAccount={(accId) => {
              const curP = paperRef.current;
              const target = (curP.aiDayTradeAccounts ?? []).find(
                (a) => (a.accountId ?? "ai-default") === accId
              );
              if (target) {
                void updatePaper({
                  ...curP,
                  aiDayTradeSim: target,
                  activeAiDayTradeAccountId: accId,
                });
                notify(`已切換 AI 模擬帳本：${target.accountName ?? "AI 主模擬帳本"}`);
              }
            }}
            onCreateAiDayTradeAccount={(name, capital, strategyMode) => {
              const curP = paperRef.current;
              const newId = `ai-acc-${Date.now()}`;
              const todayStr = getTaiwanMarketSession().todayTw || snap.meta.trade_date;
              const nowStr = getTaiwanTimeString(new Date(), true);
              const newAcc: AiDayTradeSimState = {
                accountId: newId,
                accountName: name,
                strategyMode,
                enabled: true,
                initialCapital: capital,
                cash: capital,
                positions: [],
                closedTrades: [],
                capitalFlows: [
                  {
                    id: `ai-init-${Date.now()}`,
                    date: todayStr,
                    amount: capital,
                    kind: "INITIAL",
                    note: `建立 AI 模擬帳本「${name}」`,
                  },
                ],
                logs: [
                  `${todayStr} ${nowStr} 建立獨立 AI 5分K 模擬帳本「${name}」（本金 NT$${capital.toLocaleString()}）`,
                ],
              };
              const baseList =
                curP.aiDayTradeAccounts && curP.aiDayTradeAccounts.length > 0
                  ? curP.aiDayTradeAccounts
                  : [
                      {
                        ...(curP.aiDayTradeSim ?? DEFAULT_AI_DAY_TRADE_SIM),
                        accountId: curP.aiDayTradeSim?.accountId ?? "ai-default",
                        accountName:
                          curP.aiDayTradeSim?.accountName ?? "AI 主模擬帳本（5分K雙軌）",
                      },
                    ];
              void updatePaper({
                ...curP,
                aiDayTradeSim: newAcc,
                aiDayTradeAccounts: [...baseList, newAcc],
                activeAiDayTradeAccountId: newId,
              });
              notify(`已建立並切換至 AI 帳本「${name}」！（5分K 即時偵測已啟用）`);
            }}
            onRenameAiDayTradeAccount={(accId, nextName) => {
              const curP = paperRef.current;
              const trimmed = nextName.trim();
              if (!trimmed) return;
              const baseList =
                curP.aiDayTradeAccounts && curP.aiDayTradeAccounts.length > 0
                  ? curP.aiDayTradeAccounts
                  : [
                      {
                        ...(curP.aiDayTradeSim ?? DEFAULT_AI_DAY_TRADE_SIM),
                        accountId: curP.aiDayTradeSim?.accountId ?? "ai-default",
                      },
                    ];
              const updatedList = baseList.map((a) =>
                (a.accountId ?? "ai-default") === accId ? { ...a, accountName: trimmed } : a
              );
              const nextActive =
                (curP.aiDayTradeSim?.accountId ?? "ai-default") === accId
                  ? { ...(curP.aiDayTradeSim ?? DEFAULT_AI_DAY_TRADE_SIM), accountName: trimmed }
                  : curP.aiDayTradeSim;
              void updatePaper({
                ...curP,
                aiDayTradeSim: nextActive,
                aiDayTradeAccounts: updatedList,
              });
              notify(`已將 AI 模擬帳本重新命名為「${trimmed}」！`);
            }}
            onRunAiDayTradeScan={() => void runSilentFiveMinCycle(true)}
            runningAiDayTrade={refreshingCharts}
            onGoETF={() => {
              setTab("journal");
              setJournalSubTab("etf_plan");
            }}
            notify={notify}
          />
        )}

        {/* SUB-TAB A: 真實進出帳本（個股 ＋ 任意 ETF，完全不含模擬追蹤區） */}
        {tab === "journal" && journalSubTab === "ledger" && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex rounded-xl border border-slate-700 bg-panel p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setRealLedgerKind("STOCK")}
                  className={`rounded-lg px-3.5 py-1.5 font-semibold transition ${
                    realLedgerKind === "STOCK"
                      ? "bg-red-500 text-white"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  📈 個股真實帳本 ({stockReplay.holdings.length}檔)
                </button>
                <button
                  type="button"
                  onClick={() => setRealLedgerKind("ETF")}
                  className={`rounded-lg px-3.5 py-1.5 font-semibold transition ${
                    realLedgerKind === "ETF"
                      ? "bg-amber-500 text-slate-950"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  📦 ETF 真實帳本 ({etfReplay.holdings.length}檔 · 支援任意ETF)
                </button>
              </div>
              <button
                type="button"
                onClick={() => setTab("forward")}
                className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-[11px] font-semibold text-amber-300 hover:bg-amber-500/20"
              >
                前往模擬操盤艙 →
              </button>
            </div>

            {realLedgerKind === "STOCK" ? (
              <LedgerPanel
                kind="STOCK"
                title="個股每日實際進出帳本（含買賣手續費預估實賺、建議停損與 K 線）"
                hint="輸入任意台股代號自動帶出名稱，只需填實際股數與成交均價。比照國泰 2.8 折手續費＋證交稅估算真實淨損益，並顯示建議停損與 K 線。"
                entries={ledger}
                today={snap.meta.trade_date}
                latestPrices={latestPrices}
                charts={{ ...snap.charts, ...liveCharts }}
                intradayCharts={{ ...(snap.intraday_charts ?? {}), ...liveIntraCharts }}
                marketBear={market.bear}
                stockDirectory={snap.stock_directory}
                finmindToken={paper.finmindToken}
                onAdd={addLedger}
                onDelete={deleteLedger}
                notify={notify}
              />
            ) : (
              <LedgerPanel
                kind="ETF"
                title="ETF 真實買賣帳本（支援任意台股 ETF · 含稅費預估實賺、建議停損與 K 線）"
                hint="不限 006208 與正二！可自由輸入 00632R、0050、00878、0056、00919 等任何 ETF，以買賣手續費＋0.1% ETF 稅估算淨損益並查看 K 線。"
                entries={ledger}
                today={snap.meta.trade_date}
                latestPrices={latestPrices}
                charts={{ ...snap.charts, ...liveCharts }}
                intradayCharts={{ ...(snap.intraday_charts ?? {}), ...liveIntraCharts }}
                marketBear={market.bear}
                stockDirectory={snap.stock_directory}
                finmindToken={paper.finmindToken}
                onAdd={addLedger}
                onDelete={deleteLedger}
                notify={notify}
              />
            )}
          </div>
        )}

        {/* ================= TAB 5: 歷史回測基準與失敗防禦診斷 ================= */}
        {tab === "eval" && (
          <div className="space-y-4">
            <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200">
              ⚠️ 嚴格區分說明：{snap.evaluation.note}
            </div>

            {/* Blind Zero-Lookahead Benchmark Comparison (Dual-Pool vs Pure Swing vs TAIEX) */}
            {snap.evaluation.blind_benchmark && (() => {
              const bb = snap.evaluation.blind_benchmark;
              return (
                <div className="rounded-2xl border border-red-500/30 bg-panel p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h2 className="text-sm font-bold text-slate-100">
                        🧪 零偷看完全盲測 vs 同期大盤 (TAIEX) 真實對決
                      </h2>
                      <p className="mt-0.5 text-[11px] text-slate-400">
                        {bb.start_date} → {bb.end_date}（{bb.trading_days} 個交易日 · 已扣手續費、證交稅、單邊{" "}
                        {bb.slippage_bps}bps 滑價、漲停禁買 {bb.blocked_limit_up_entries} 次 / 跌停延賣{" "}
                        {bb.deferred_limit_down_exits} 次）
                      </p>
                    </div>
                    <span
                      className={`rounded-full px-2.5 py-1 text-[11px] font-bold ${
                        bb.dual_pool_alpha >= 0
                          ? "bg-red-500/20 text-red-300 border border-red-500/40"
                          : "bg-emerald-500/20 text-emerald-300 border border-emerald-500/40"
                      }`}
                    >
                      雙池 vs 大盤 Alpha：{fmtPct(bb.dual_pool_alpha)}
                    </span>
                  </div>

                  {/* 3-Way KPI Comparison */}
                  <div className="grid gap-2.5 sm:grid-cols-3 text-xs">
                    <div className="rounded-xl border border-slate-700 bg-panelSoft p-3 space-y-1">
                      <div className="text-[11px] text-slate-400">📊 基準：純買進持有大盤 (TAIEX)</div>
                      <div className={`text-lg font-extrabold ${twColor(bb.benchmark.total_return)}`}>
                        {fmtPct(bb.benchmark.total_return)}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        年化 {fmtPct(bb.benchmark.cagr)} · MDD {(bb.benchmark.max_drawdown * 100).toFixed(1)}% · Sharpe{" "}
                        {bb.benchmark.sharpe.toFixed(2)}
                      </div>
                    </div>

                    <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 space-y-1">
                      <div className="text-[11px] text-amber-300 font-semibold">
                        🏆 雙池完整盲測（ETF核心＋個股波段）
                      </div>
                      <div className={`text-lg font-extrabold ${twColor(bb.dual_pool_blind.total_return)}`}>
                        {fmtPct(bb.dual_pool_blind.total_return)}{" "}
                        <span className="text-xs font-semibold">
                          ({bb.dual_pool_alpha >= 0 ? "贏" : "輸"}大盤 {fmtPct(bb.dual_pool_alpha)})
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-300">
                        年化 {fmtPct(bb.dual_pool_blind.cagr)} · MDD {(bb.dual_pool_blind.max_drawdown * 100).toFixed(1)}% · Sharpe{" "}
                        {bb.dual_pool_blind.sharpe.toFixed(2)}
                      </div>
                    </div>

                    <div className="rounded-xl border border-slate-700 bg-panelSoft p-3 space-y-1">
                      <div className="text-[11px] text-slate-400">⚡ 純個股波段盲測（含滑價鎖死）</div>
                      <div className={`text-lg font-extrabold ${twColor(bb.swing_blind.total_return)}`}>
                        {fmtPct(bb.swing_blind.total_return)}{" "}
                        <span className="text-xs font-semibold">
                          ({bb.swing_alpha >= 0 ? "贏" : "輸"}大盤 {fmtPct(bb.swing_alpha)})
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-400">
                        年化 {fmtPct(bb.swing_blind.cagr)} · MDD {(bb.swing_blind.max_drawdown * 100).toFixed(1)}% · Sharpe{" "}
                        {bb.swing_blind.sharpe.toFixed(2)}
                      </div>
                    </div>
                  </div>

                  {/* 3-Line Equity Comparison Chart */}
                  {bb.curve.length > 0 && (
                    <div className="space-y-1">
                      <div className="flex flex-wrap gap-3 text-[11px] text-slate-400">
                        <span className="text-amber-400">━ 雙池完整策略</span>
                        <span className="text-sky-400">━ 純大盤 Buy &amp; Hold</span>
                        <span className="text-red-400">━ 純個股波段</span>
                      </div>
                      <div className="h-48 w-full">
                        <ResponsiveContainer width="100%" height="100%">
                          <LineChart data={bb.curve}>
                            <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                            <XAxis dataKey="date" tick={{ fill: "#94a3b8", fontSize: 10 }} minTickGap={28} />
                            <YAxis domain={["auto", "auto"]} tick={{ fill: "#94a3b8", fontSize: 10 }} width={62} />
                            <Tooltip
                              contentStyle={{ backgroundColor: "#0f172a", borderColor: "#334155", fontSize: 11 }}
                            />
                            <Line type="monotone" dataKey="dual_pool_equity" name="雙池盲測" stroke="#f59e0b" dot={false} strokeWidth={2} />
                            <Line type="monotone" dataKey="benchmark_equity" name="大盤基準" stroke="#38bdf8" dot={false} strokeWidth={1.8} />
                            <Line type="monotone" dataKey="swing_equity" name="純個股波段" stroke="#ef4444" dot={false} strokeWidth={1.5} />
                          </LineChart>
                        </ResponsiveContainer>
                      </div>
                    </div>
                  )}

                  {/* Walk-Forward Segment Table */}
                  {bb.walk_forward_segments.length > 0 && (
                    <div className="space-y-1.5 border-t border-slate-800 pt-2.5 text-xs">
                      <div className="font-semibold text-slate-200">
                        📅 Walk-Forward 分段盲測檢驗（跨多空區間是否穩定打敗大盤）
                      </div>
                      <div className="space-y-1">
                        {bb.walk_forward_segments.map((seg) => (
                          <div
                            key={seg.segment}
                            className="grid grid-cols-4 gap-2 rounded-lg bg-panelSoft px-3 py-2 text-[11px] items-center"
                          >
                            <div className="text-slate-300">
                              <strong className="text-slate-100">第 {seg.segment} 期</strong>
                              <div className="text-[10px] text-slate-400">
                                {seg.start_date} ~ {seg.end_date}
                              </div>
                            </div>
                            <div>
                              <span className="text-slate-400">大盤 </span>
                              <strong className={twColor(seg.benchmark_return)}>
                                {fmtPct(seg.benchmark_return)}
                              </strong>
                            </div>
                            <div>
                              <span className="text-slate-400">雙池 </span>
                              <strong className={twColor(seg.dual_pool_return)}>
                                {fmtPct(seg.dual_pool_return)}
                              </strong>{" "}
                              <span className={seg.dual_beat_benchmark ? "text-amber-300" : "text-slate-400"}>
                                ({seg.dual_beat_benchmark ? "勝" : "負"})
                              </span>
                            </div>
                            <div>
                              <span className="text-slate-400">波段 </span>
                              <strong className={twColor(seg.swing_return)}>
                                {fmtPct(seg.swing_return)}
                              </strong>{" "}
                              <span className={seg.swing_beat_benchmark ? "text-red-300" : "text-slate-400"}>
                                ({seg.swing_beat_benchmark ? "勝" : "負"})
                              </span>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Transparent Audit Notes */}
                  <div className="border-t border-slate-800 pt-2 space-y-1 text-[11px] text-slate-400">
                    {bb.audit_notes.map((n, idx) => (
                      <div key={idx}>• {n}</div>
                    ))}
                  </div>
                </div>
              );
            })()}

            {/* Failure Adjustment & 3-Tier Defense Playbook */}
            <div className="rounded-2xl border border-slate-800 bg-panel p-4 space-y-2.5">
              <h2 className="text-sm font-semibold">
                決策失敗時的自動防禦機制與敗因歸因診斷
              </h2>
              <div className="grid gap-2 sm:grid-cols-3 text-xs">
                <div className="rounded-xl bg-panelSoft p-3">
                  <div className="font-semibold text-amber-300">1. 連敗 3 筆或回撤 8%</div>
                  <p className="mt-1 text-slate-400">
                    系統自動切換「防守降檔」：單筆風險由 1.5% 減半為 0.75%，總持倉降為 2 檔。
                  </p>
                </div>
                <div className="rounded-xl bg-panelSoft p-3">
                  <div className="font-semibold text-red-400">2. 實操回撤達 15%</div>
                  <p className="mt-1 text-slate-400">
                    觸發「熔斷保護」：暫停個股新進場，資金退守現金與 006208 核心倉。
                  </p>
                </div>
                <div className="rounded-xl bg-panelSoft p-3">
                  <div className="font-semibold text-emerald-400">
                    3. 敗因診斷：{btAttr.dominant_issue}
                  </div>
                  <p className="mt-1 text-slate-400">
                    假突破 {btAttr.false_breakout_count} 筆 · 時間停損 {btAttr.time_stop_count} 筆 · 波段反轉{" "}
                    {btAttr.wave_reversal_count} 筆
                  </p>
                </div>
              </div>
              {btAttr.adjustment_advice.map((adv, idx) => (
                <p key={idx} className="text-xs text-slate-300">
                  💡 調參建議：{adv}
                </p>
              ))}
            </div>

            {/* 4 Health Lights */}
            <div className="rounded-2xl border border-slate-800 bg-panel p-4">
              <div className="mb-2.5 flex items-center justify-between">
                <h2 className="text-sm font-semibold">策略歷史回測四燈號健康度</h2>
                <span className="flex items-center gap-1.5 text-xs font-semibold">
                  <LightDot light={health.overall} /> {health.overall}
                </span>
              </div>
              <div className="grid gap-2 sm:grid-cols-4">
                {health.lights.map((item) => (
                  <div key={item.key} className="rounded-xl bg-panelSoft p-3">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-medium">{item.label}</span>
                      <LightDot light={item.light} />
                    </div>
                    <p className="mt-1 text-xs text-slate-400">{item.detail}</p>
                  </div>
                ))}
              </div>
            </div>

            {/* Historical Backtest Stats + Charts */}
            <div className="rounded-2xl border border-slate-800 bg-panel p-4 space-y-3">
              <div className="flex flex-wrap justify-between text-xs">
                <span className="font-semibold text-slate-200">
                  過去樣本回測基準（勝率 {(btStats.win_rate * 100).toFixed(1)}% · PF{" "}
                  {btStats.profit_factor.toFixed(2)} · 總報酬 {fmtPct(cs.total_return)} · MDD{" "}
                  {(cs.max_drawdown * 100).toFixed(1)}%）
                </span>
                <span className="text-amber-300">
                  蒙地卡羅 {mc.simulations} 次正報酬率 {(mc.prob_profit * 100).toFixed(1)}%
                </span>
              </div>
              <div className="h-44 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={snap.evaluation.equity_curve}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                    <XAxis dataKey="date" tick={{ fill: "#94a3b8", fontSize: 10 }} minTickGap={28} />
                    <YAxis domain={["auto", "auto"]} tick={{ fill: "#94a3b8", fontSize: 10 }} width={60} />
                    <Tooltip
                      contentStyle={{ backgroundColor: "#0f172a", borderColor: "#334155", fontSize: 12 }}
                    />
                    <Area
                      type="monotone"
                      dataKey="equity"
                      stroke="#ef4444"
                      fill="#ef4444"
                      fillOpacity={0.18}
                      strokeWidth={2}
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
              <div className="h-40 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={mcChartData}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                    <XAxis dataKey="step" tick={{ fill: "#94a3b8", fontSize: 10 }} />
                    <YAxis domain={["auto", "auto"]} tick={{ fill: "#94a3b8", fontSize: 10 }} width={60} />
                    {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => (
                      <Line
                        key={i}
                        type="monotone"
                        dataKey={`p${i}`}
                        stroke={i % 2 === 0 ? "#ef4444" : "#f59e0b"}
                        strokeOpacity={0.5}
                        dot={false}
                        strokeWidth={1.5}
                      />
                    ))}
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </div>
          </div>
        )}

        <footer className="pb-4 pt-2 text-center text-[11px] text-slate-500">
          {snap.meta.disclaimer}
        </footer>
      </main>

      {/* Universal Quick Simulated Order Modal (Swing + Day-Trade + Auto Buy/Sell/Stop Advice + Custom Shares + Next-Day Pending) */}
      {quickOrderModal && (() => {
        const sess = getTaiwanMarketSession();
        const modalAdvice = computeOrderSuggestion({
          code: quickOrderModal.code,
          name: quickOrderModal.name,
          tradeMode: quickOrderModal.tradeMode,
          side: quickOrderModal.side,
          budget: settings.allocatedForwardBudget * fwd.defense.risk_scale,
          availableCash: paper.appSim?.cash,
          bars: liveCharts[quickOrderModal.code] ?? snap.charts[quickOrderModal.code],
          intradayBars:
            liveIntraCharts[quickOrderModal.code] ?? snap.intraday_charts?.[quickOrderModal.code],
          candidate: quickOrderModal.candidate,
          surge: quickOrderModal.surge,
          marketBear: market.bear,
        });
        const defSh = modalAdvice?.suggestedShares ?? 1;
        const entryNum = Number(quickOrderModal.entryInput) || modalAdvice?.suggestedEntry || 0;
        const stopNum = Number(quickOrderModal.stopInput) || modalAdvice?.suggestedStop || 0;
        const tpNum = Number(quickOrderModal.tpInput) || modalAdvice?.suggestedTakeProfit || 0;
        const chosenSh =
          quickOrderModal.sharesInput.trim() !== "" && Number(quickOrderModal.sharesInput) > 0
            ? Math.floor(Number(quickOrderModal.sharesInput))
            : defSh;
        const isDt = quickOrderModal.tradeMode === "DAY_TRADE";
        const estCost = estimateOrderCost(entryNum, chosenSh);
        const estStop = estimateNetPnl(entryNum, stopNum, chosenSh, isDt, quickOrderModal.side, quickOrderModal.code);
        const estTp = tpNum > 0 ? estimateNetPnl(entryNum, tpNum, chosenSh, isDt, quickOrderModal.side, quickOrderModal.code) : 0;

        const switchModalMode = (nextMode: TradeMode, nextSide: TradeSide) => {
          const nextAdv = computeOrderSuggestion({
            code: quickOrderModal.code,
            name: quickOrderModal.name,
            tradeMode: nextMode,
            side: nextSide,
            budget: settings.allocatedForwardBudget * fwd.defense.risk_scale,
            availableCash: paper.appSim?.cash,
            bars: liveCharts[quickOrderModal.code] ?? snap.charts[quickOrderModal.code],
            intradayBars:
              liveIntraCharts[quickOrderModal.code] ?? snap.intraday_charts?.[quickOrderModal.code],
            candidate: quickOrderModal.candidate,
            surge: quickOrderModal.surge,
            marketBear: market.bear,
          });
          setQuickOrderModal({
            ...quickOrderModal,
            tradeMode: nextMode,
            side: nextSide,
            entryInput: nextAdv ? String(nextAdv.suggestedEntry) : quickOrderModal.entryInput,
            stopInput: nextAdv ? String(nextAdv.suggestedStop) : quickOrderModal.stopInput,
            tpInput: nextAdv ? String(nextAdv.suggestedTakeProfit) : quickOrderModal.tpInput,
          });
        };

        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
            <div className="w-full max-w-md rounded-2xl border border-slate-700 bg-panel p-5 space-y-3.5 text-xs shadow-2xl">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h3 className="text-base font-bold text-slate-100">
                    模擬下單：{quickOrderModal.code} {quickOrderModal.name}
                  </h3>
                  <p className="text-[11px] text-amber-300 mt-0.5">{sess.label}</p>
                </div>
                <span className="rounded bg-slate-800 px-2 py-0.5 text-[10px] text-slate-300">
                  {quickOrderModal.industry}
                </span>
              </div>

              {/* Mode Selector: 波段留倉 vs 當沖做多 vs 當沖放空 */}
              <div className="grid grid-cols-3 gap-1.5 rounded-xl border border-slate-700 bg-bgDeep p-1">
                <button
                  type="button"
                  onClick={() => switchModalMode("SWING", "LONG")}
                  className={`rounded-lg py-1.5 font-semibold transition ${
                    !isDt ? "bg-red-500 text-white" : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  📈 波段留倉
                </button>
                <button
                  type="button"
                  onClick={() => switchModalMode("DAY_TRADE", "LONG")}
                  className={`rounded-lg py-1.5 font-semibold transition ${
                    isDt && quickOrderModal.side === "LONG"
                      ? "bg-amber-500 text-slate-950"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  ⚡ 當沖做多
                </button>
                <button
                  type="button"
                  onClick={() => switchModalMode("DAY_TRADE", "SHORT")}
                  className={`rounded-lg py-1.5 font-semibold transition ${
                    isDt && quickOrderModal.side === "SHORT"
                      ? "bg-emerald-500 text-slate-950"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  ⚡ 當沖放空
                </button>
              </div>

              {/* Auto Buy/Sell & Stop-Loss Suggestion Box */}
              {modalAdvice && (
                <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 space-y-1.5">
                  <div className="flex items-center justify-between font-semibold text-amber-200">
                    <span>🤖 {modalAdvice.signalBadge}</span>
                    <span className="text-[10.5px] text-slate-300">{modalAdvice.taxLabel}</span>
                  </div>
                  <p className="text-[11px] text-slate-200">{modalAdvice.summary}</p>
                </div>
              )}

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="text-[11px] text-slate-400">
                    {quickOrderModal.side === "SHORT" ? "委託先賣價" : "委託買進限價"}
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    value={quickOrderModal.entryInput}
                    onChange={(e) => {
                      const val = e.target.value;
                      const num = Number(val);
                      if (num > 0 && modalAdvice) {
                        const isEtf = quickOrderModal.code.trim().toUpperCase().startsWith("00");
                        const riskDist = Math.max(
                          0.01,
                          Math.abs(modalAdvice.suggestedEntry - modalAdvice.suggestedStop)
                        );
                        const nextStop =
                          quickOrderModal.side === "SHORT"
                            ? ceilTwTick(num + riskDist, isEtf)
                            : floorTwTick(Math.max(0.01, num - riskDist), isEtf);
                        const tpRatio =
                          modalAdvice.suggestedEntry > 0
                            ? modalAdvice.suggestedTakeProfit / modalAdvice.suggestedEntry
                            : isDt
                            ? 1.035
                            : 1.2;
                        const nextTp = floorTwTick(Math.max(0.01, num * tpRatio), isEtf);
                        setQuickOrderModal({
                          ...quickOrderModal,
                          entryInput: val,
                          stopInput: String(nextStop),
                          tpInput: String(nextTp),
                        });
                      } else {
                        setQuickOrderModal({ ...quickOrderModal, entryInput: val });
                      }
                    }}
                    className="mt-1 w-full rounded-xl border border-slate-700 bg-panelSoft px-3 py-2 text-slate-100 font-semibold"
                  />
                </div>
                <div>
                  <label className="text-[11px] text-slate-400">防守停損價（觸價發通知）</label>
                  <input
                    type="number"
                    step="0.01"
                    value={quickOrderModal.stopInput}
                    onChange={(e) =>
                      setQuickOrderModal({ ...quickOrderModal, stopInput: e.target.value })
                    }
                    className="mt-1 w-full rounded-xl border border-slate-700 bg-panelSoft px-3 py-2 text-twDown font-semibold"
                  />
                </div>
                <div>
                  <label className="text-[11px] text-slate-400">停利目標價（選填）</label>
                  <input
                    type="number"
                    step="0.01"
                    value={quickOrderModal.tpInput}
                    onChange={(e) =>
                      setQuickOrderModal({ ...quickOrderModal, tpInput: e.target.value })
                    }
                    className="mt-1 w-full rounded-xl border border-slate-700 bg-panelSoft px-3 py-2 text-amber-300 font-semibold"
                  />
                </div>
                <div>
                  <label className="text-[11px] text-slate-400">
                    {isDt
                      ? `下單股數（台股當沖限整張 1,000 股倍數）`
                      : `下單股數（空白＝預設 ${defSh} 股）`}
                  </label>
                  <input
                    type="number"
                    min={isDt ? DAY_TRADE_LOT_SIZE : 1}
                    step={isDt ? DAY_TRADE_LOT_SIZE : 1}
                    value={quickOrderModal.sharesInput}
                    onChange={(e) =>
                      setQuickOrderModal({ ...quickOrderModal, sharesInput: e.target.value })
                    }
                    placeholder={
                      isDt
                        ? defSh >= DAY_TRADE_LOT_SIZE
                          ? `預設 ${defSh / 1000} 張 (${defSh} 股)`
                          : "資金不足 1 張 (1,000股)"
                        : `預設 ${defSh} 股`
                    }
                    className="mt-1 w-full rounded-xl border border-slate-700 bg-panelSoft px-3 py-2 text-slate-100 font-semibold"
                  />
                  {isDt && (chosenSh < DAY_TRADE_LOT_SIZE || chosenSh % DAY_TRADE_LOT_SIZE !== 0) && (
                    <div className="mt-1 text-[10.5px] text-red-400">
                      ⚠️ 依台灣證交所規定，現股當沖限整張（1,000 股倍數），零股不得當沖。
                    </div>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2 rounded-xl bg-panelSoft p-2.5 text-[11px]">
                <div>
                  <div className="text-slate-400">預估金額（含手續費）</div>
                  <div className="font-bold text-amber-300">NT${estCost.toLocaleString()}</div>
                </div>
                <div>
                  <div className="text-slate-400">萬一停損淨損益</div>
                  <div className="font-bold text-twDown">
                    {fmtSignedReturnPct(entryNum, stopNum, quickOrderModal.side)} / {fmtNtd(estStop)}
                  </div>
                </div>
                <div>
                  <div className="text-slate-400">達目標扣稅實賺</div>
                  <div className="font-bold text-twUp">
                    {tpNum > 0
                      ? `${fmtSignedReturnPct(entryNum, tpNum, quickOrderModal.side)} / ${fmtNtd(estTp)}`
                      : "—"}
                  </div>
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setQuickOrderModal(null)}
                  className="rounded-xl border border-slate-700 px-3.5 py-2 text-slate-300 hover:bg-slate-800"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    const rawSh = quickOrderModal.sharesInput.trim();
                    const customSh =
                      rawSh !== "" && Number(rawSh) > 0 ? Math.floor(Number(rawSh)) : undefined;
                    const ok = await placeUnifiedSimOrder({
                      code: quickOrderModal.code,
                      name: quickOrderModal.name,
                      industry: quickOrderModal.industry,
                      tradeMode: quickOrderModal.tradeMode,
                      side: quickOrderModal.side,
                      entryPrice: entryNum,
                      stopPrice: stopNum,
                      takeProfitPrice: tpNum > 0 ? tpNum : undefined,
                      customShares: customSh,
                      note: isDt
                        ? `今日決策轉當沖${quickOrderModal.side === "SHORT" ? "放空" : "做多"}`
                        : "今日決策轉波段模擬",
                    });
                    if (ok) {
                      setQuickOrderModal(null);
                      setTab("forward");
                    }
                  }}
                  className="rounded-xl bg-red-500 px-4 py-2 font-semibold text-white hover:bg-red-600"
                >
                  {sess.isIntraday
                    ? `確認模擬成交 (${chosenSh}股)`
                    : `預約下一營業日 ${sess.nextTradingDate.slice(5)} (${chosenSh}股)`}
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Close Modal */}
      {closingPos && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="w-full max-w-sm rounded-2xl border border-slate-700 bg-panel p-5 space-y-3">
            <h3 className="text-sm font-bold">
              平倉結算：{closingPos.code} {closingPos.name} ({closingPos.shares} 股)
            </h3>
            <div className="text-xs space-y-2">
              <div>
                <label className="text-slate-400">出場成交價</label>
                <input
                  type="number"
                  step="0.01"
                  value={closePrice}
                  onChange={(e) => setClosePrice(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-slate-700 bg-panelSoft px-3 py-2 text-slate-100"
                />
              </div>
              <div>
                <label className="text-slate-400">覆盤心得</label>
                <input
                  value={closeNote}
                  onChange={(e) => setCloseNote(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-slate-700 bg-panelSoft px-3 py-2 text-slate-100"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                onClick={() => setClosingPos(null)}
                className="rounded-xl border border-slate-700 px-3.5 py-1.5 text-xs text-slate-300"
              >
                取消
              </button>
              <button
                onClick={handleConfirmClose}
                className="rounded-xl bg-emerald-600 px-4 py-1.5 text-xs font-semibold text-white"
              >
                確認平倉
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Cross-Device Cloud Sync Modal (GitHub Permanent Sync + Optional Gmail) */}
      <CloudSyncModal
        open={syncModalOpen}
        onClose={() => setSyncModalOpen(false)}
        githubUser={githubUser}
        onConnectGithub={handleConnectGithub}
        onDisconnectGithub={handleDisconnectGithub}
        onPushGithub={handlePushGithub}
        onPullGithub={handlePullGithub}
        session={googleSession}
        tokenValid={isSessionTokenValid(googleSession)}
        clientId={googleClientId}
        autoSync={autoCloudSync}
        syncing={cloudSyncing}
        lastSyncedAt={lastSyncedAt}
        cloudModifiedAt={cloudModifiedAt}
        localUpdatedAt={paper.updatedAt}
        syncCounts={{
          ledger: paper.ledger?.length ?? 0,
          watchlist: paper.watchlist?.length ?? 0,
          simPositions: paper.appSim?.stockPositions.length ?? 0,
          simPending: (paper.appSim?.pendingOrders ?? []).filter((o) => o.status === "PENDING").length,
        }}
        onChangeClientId={(nextCid) => {
          setGoogleClientId(nextCid);
          saveLocalGoogleClientId(nextCid);
        }}
        onToggleAutoSync={() => setAutoCloudSync((v) => !v)}
        onSignIn={handleGmailSignIn}
        onSignOut={handleGmailSignOut}
        onPushCloud={handlePushCloud}
        onPullCloud={handlePullCloud}
      />

      {/* Floating Quick Back-to-Index / Back-to-Top Button */}
      {showScrollTop && (
        <button
          type="button"
          onClick={() => {
            if (tab === "live") {
              const idxEl = document.getElementById("radar-index-bar");
              if (idxEl) {
                idxEl.scrollIntoView({ behavior: "smooth", block: "start" });
                return;
              }
            }
            window.scrollTo({ top: 0, behavior: "smooth" });
          }}
          className="fixed bottom-20 right-4 z-40 inline-flex items-center gap-1 rounded-full border border-amber-400/60 bg-slate-900/95 px-3 py-2 text-xs font-bold text-amber-300 shadow-2xl backdrop-blur hover:bg-slate-800 active:scale-95"
        >
          {tab === "live" ? "↑ 回索引列" : "↑ 回頂部"}
        </button>
      )}

      {/* 6-Tab Clean Bottom Navigation */}
      <nav className="fixed bottom-0 left-0 right-0 z-40 border-t border-slate-800 bg-bgDeep/95 backdrop-blur nav-safe">
        <div className="mx-auto grid max-w-2xl grid-cols-6 px-1 py-1.5">
          {[
            { key: "decision", label: "今日決策", icon: CheckCircle2 },
            {
              key: "live",
              label: stopAlerts.length > 0 ? `盯盤(${stopAlerts.length}!)` : "盤中盯盤",
              icon: Radio,
              alert: stopAlerts.length > 0,
            },
            {
              key: "sectors",
              label: "分類＆大戶",
              icon: Layers,
            },
            {
              key: "forward",
              label: (() => {
                const nPend = (paper.appSim?.pendingOrders ?? []).filter(
                  (o) => o.status === "PENDING"
                ).length;
                return nPend > 0 ? `模擬(${nPend}單)` : "模擬操盤";
              })(),
              icon: Bot,
            },
            {
              key: "journal",
              label: "帳本＆ETF",
              icon: BookOpen,
            },
            { key: "eval", label: "回測診斷", icon: BarChart3 },
          ].map((item) => {
            const Icon = item.icon;
            const active = tab === item.key;
            return (
              <button
                key={item.key}
                onClick={() => switchTab(item.key as TabKey)}
                className={`flex flex-col items-center justify-center gap-0.5 rounded-xl py-1.5 text-[9.5px] sm:text-[11px] font-medium transition touch-manipulation ${
                  item.alert
                    ? "text-red-400 font-bold animate-pulse"
                    : active
                    ? "text-red-400 font-semibold"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                <Icon className="h-4 w-4 sm:h-5 sm:w-5 shrink-0" />
                <span className="truncate max-w-full leading-tight">{item.label}</span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
