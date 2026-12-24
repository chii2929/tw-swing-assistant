export type Verdict = "BUY" | "WATCH" | "REJECT";
export type Light = "GREEN" | "YELLOW" | "RED" | "GRAY";
export type TradeMode = "SWING" | "DAY_TRADE";
export type TradeSide = "LONG" | "SHORT";
export type IntradayDataSource = "FUGLE" | "MIS" | "YAHOO" | "SYNTHETIC";

export interface CapitalFlow {
  id: string;
  date: string;
  amount: number;
  kind: "INITIAL" | "TOPUP" | "WITHDRAW";
  note?: string;
}

export interface ChartBar {
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  ma5: number | null;
  ma10: number | null;
  ma20: number | null;
  ma60: number | null;
}

export interface IntradayBar {
  date: string;
  ts: number;
  label: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  vwap: number;
  ma5: number | null;
  ma12: number | null;
  source?: IntradayDataSource;
}

export interface Candidate {
  code: string;
  name: string;
  industry: string;
  close: number;
  atr14: number;
  stop_price: number;
  limit_buy_price: number;
  stop_trigger_price: number;
  limit_up_price?: number;
  tp20_price?: number;
  tp30_price?: number;
  suggested_shares: number;
  position_cost: number;
  risk_amount: number;
  est_stop_net_pnl?: number;
  est_lu_net_pnl?: number;
  est_tp20_net_pnl?: number;
  est_tp30_net_pnl?: number;
  plan_approved: boolean;
  plan_reason: string;
  ex_div_flag: boolean;
  verdict: Verdict;
  setup_type?: string;
  is_disposition: boolean;
  revenue_inflation_risk: boolean;
  one_off_gain_risk: boolean;
  bearish_event_risk: boolean;
  ai_summary: string;
  metrics: Record<string, number>;
}

export interface SurgeRadarItem {
  code: string;
  name: string;
  industry: string;
  market: string;
  close: number;
  day_ret: number;
  vol_ratio: number;
  close_pos: number;
  inst_today_ratio: number;
  chip_ratio_5d: number;
  revenue_yoy: number | null;
  atr14: number;
  limit_buy_price: number;
  stop_trigger_price: number;
  limit_up_price: number;
  tp20_price: number;
  tp30_price: number;
  suggested_shares: number;
  est_cost?: number;
  est_stop_net_pnl?: number;
  est_lu_net_pnl?: number;
  est_tp20_net_pnl?: number;
  est_tp30_net_pnl?: number;
  surge_score: number;
  surge_stage?: "PRE_IGNITION" | "LIMIT_UP_MOMENTUM";
  is_near_limit_up: boolean;
  is_locked_limit_up?: boolean;
}

export interface NearMiss {
  code: string;
  name: string;
  industry: string;
  close: number;
  failed_checks: string[];
  ex_div_flag: boolean;
}

export interface TradeRecord {
  code: string;
  name?: string;
  entry_date: string;
  entry_time?: string; // Taiwan HH:mm:ss
  exit_date: string;
  exit_time?: string; // Taiwan HH:mm:ss
  entry_price: number;
  exit_price: number;
  shares: number;
  gross_pnl: number;
  buy_fee: number;
  sell_fee: number;
  tax: number;
  net_pnl: number;
  r_multiple: number | null;
  hold_days: number;
  exit_reason: string;
  note?: string;
  trade_mode?: TradeMode;
  side?: TradeSide;
  is_odd_lot?: boolean;
  strategy_tag?: string;
  mistake_tag?: string;
}

export interface TradeStats {
  total_trades: number;
  wins: number;
  losses: number;
  win_rate: number;
  gross_profit: number;
  gross_loss: number;
  profit_factor: number;
  avg_win: number;
  avg_loss: number;
  payoff_ratio: number;
  expectancy_ntd: number;
  avg_r: number;
  total_net_pnl: number;
  total_fees_and_tax: number;
  recent_win_rate: number;
}

export interface ETFAdvice {
  code: string;
  name: string;
  price: number;
  signal: string;
  signal_label: string;
  target_weight: number;
  current_shares: number;
  current_value: number;
  current_weight: number;
  rebalance_delta_shares: number;
  monthly_buy_shares: number;
  monthly_alloc_ntd: number;
  reason: string;
  dip_buy_price?: number;
  ma60_ref_price?: number;
  overheat_sell_price?: number;
  taiex_dip_level?: number;
  taiex_overheat_level?: number;
}

export interface ETFPlan {
  total_capital: number;
  monthly_budget: number;
  swing_pool_target_ntd: number;
  etf_pool_target_ntd: number;
  monthly_to_swing_ntd: number;
  taiex_close: number;
  taiex_ma20: number;
  taiex_ma60: number;
  bias_ma60: number;
  rsi14: number;
  drawdown_60d: number;
  is_bear_protection: boolean;
  regime_summary: string;
  etf_006208: ETFAdvice;
  etf_00631l: ETFAdvice;
}

export interface DefenseStatus {
  mode: "NORMAL" | "DEFENSIVE_HALF" | "CIRCUIT_BREAKER";
  label: string;
  risk_scale: number;
  effective_risk_pct: number;
  max_positions: number;
  consecutive_losses: number;
  current_drawdown: number;
  reason: string;
}

export interface FailureAttribution {
  total_losses: number;
  false_breakout_count: number;
  time_stop_count: number;
  wave_reversal_count: number;
  dominant_issue: string;
  adjustment_advice: string[];
}

export interface ForwardOrder {
  id: number;
  signal_date: string;
  code: string;
  name: string;
  industry: string;
  ref_close: number;
  limit_price: number;
  stop_price: number;
  planned_shares: number;
  status: string;
  exec_date: string | null;
  exec_price: number | null;
  detail: string;
}

export interface ForwardETFHolding {
  code: string;
  name: string;
  shares: number;
  avg_price: number;
  current_price: number;
  market_value: number;
  unrealized_pnl: number;
  unrealized_pct: number;
}

export interface ForwardLedgerLog {
  id: number;
  exec_date: string;
  session: string;
  action: string;
  code: string;
  name: string;
  shares: number;
  price: number;
  fee_tax: number;
  detail: string;
}

export interface ForwardLive {
  inception_date: string;
  updated_at?: string;
  allocated_budget: number;
  peak_equity?: number;
  cash: number;
  etf_market_value?: number;
  stock_market_value?: number;
  market_value: number;
  equity: number;
  total_return: number;
  drawdown: number;
  defense: DefenseStatus;
  failure_attribution: FailureAttribution;
  stats: TradeStats;
  etf_holdings?: ForwardETFHolding[];
  active_positions: {
    id: number;
    code: string;
    name: string;
    industry: string;
    entry_date: string;
    entry_price: number;
    current_price: number;
    shares: number;
    current_stop: number;
    unrealized_pnl: number;
    unrealized_pct: number;
  }[];
  orders: ForwardOrder[];
  closed_trades: TradeRecord[];
  equity_curve: {
    trade_date: string;
    equity: number;
    cash: number;
    market_value: number;
    drawdown: number;
  }[];
  ledger_logs?: ForwardLedgerLog[];
  benchmark?: {
    taiex_start?: number;
    taiex_end?: number;
    taiex_return?: number | null;
    alpha_vs_taiex?: number | null;
    etf_006208_return?: number | null;
  };
}

export interface Snapshot {
  meta: {
    generated_at: string;
    trade_date: string;
    capital: number;
    disclaimer: string;
    mode?: string;
    stage?: string;
  };
  dashboard: {
    market: {
      bear: boolean;
      close: number;
      ma60: number;
      ma60_falling: boolean;
      ret20: number;
      allow_new_entries: boolean;
    };
    global_market: {
      score: number;
      regime: "BULLISH" | "NEUTRAL" | "CAUTION" | "INCOMPLETE";
      warnings: string[];
      data_complete: boolean;
      snapshot: {
        sp500_chg: number | null;
        nasdaq_chg: number | null;
        sox_chg: number | null;
        tsm_chg: number | null;
        vix_close: number | null;
        usdtwd_chg: number | null;
      };
    };
    funnel: { stage: string; count: number }[];
    candidates: Candidate[];
    rejected_candidates: Candidate[];
    resilient_candidates?: {
      code: string;
      name: string;
      industry: string;
      close: number;
      setup_type: string;
      ret20: number;
    }[];
    surge_radar?: SurgeRadarItem[];
    near_misses: NearMiss[];
  };
  watchlist_updates?: WatchlistDailyUpdate[];
  news_digests?: Record<string, StockNewsDigest>;
  regulatory_alerts?: Record<string, RegulatoryAlert>;
  etf: ETFPlan;
  forward_live: ForwardLive;
  evaluation: {
    is_historical_backtest: boolean;
    note: string;
    curve_stats: {
      initial_capital: number;
      final_equity: number;
      total_return: number;
      cagr: number;
      max_drawdown: number;
      sharpe: number;
      sortino: number;
      trading_days: number;
    };
    trade_stats: TradeStats;
    monte_carlo: {
      simulations: number;
      horizon_trades: number;
      equity_p05: number;
      equity_p50: number;
      equity_p95: number;
      mdd_p50: number;
      mdd_p95: number;
      prob_profit: number;
      sample_paths: number[][];
    };
    health: {
      overall: Light;
      lights: {
        key: string;
        label: string;
        light: Light;
        value: number;
        detail: string;
      }[];
    };
    failure_attribution: FailureAttribution;
    equity_curve: {
      date: string;
      equity: number;
      cash: number;
      market_value: number;
      drawdown: number;
      open_positions: number;
    }[];
    system_trades: TradeRecord[];
    blind_benchmark?: BlindBenchmarkReport;
  };
  charts: Record<string, ChartBar[]>;
  intraday_charts?: Record<string, IntradayBar[]>;
  stock_directory?: Record<string, string[]>;
  odd_lot_prices?: Record<string, OddLotQuote>;
  whale_radar?: WhaleRadarItem[];
  whale_ab_report?: WhaleABReport;
  sector_explorer?: SectorExplorerPayload;
}

export interface OddLotQuote {
  price: number;
  bid: number;
  ask: number;
  volume: number;
  time?: string;
  source: "TWSE_ODD_LIVE" | "FINMIND_ODD_EOD" | "ESTIMATED_SPREAD";
}

export interface BrokerFeeConfig {
  discount: number; // e.g. 0.28 for Cathay 2.8折
  minFeeBoard: number; // e.g. 1 or 20 for whole lots
  minFeeOdd: number; // e.g. 1 for odd lots
  enableSlippage: boolean;
  slippageTicks: number; // 0..2 ticks
}

export interface BestActionRecommendation {
  bias: "BULLISH" | "BEARISH" | "NEUTRAL";
  biasLabel: string;
  bestAction: "SWING_LONG" | "DAY_LONG" | "DAY_SHORT" | "INVERSE_HEDGE" | "WAIT";
  actionLabel: string;
  score: number; // 0..100
  tone: "buy" | "warn" | "sell" | "neutral";
  recommendedMode: TradeMode;
  recommendedSide: TradeSide;
  reason: string;
  scores: {
    swingLong: number;
    dayLong: number;
    dayShort: number;
  };
}

export interface SettlementEntry {
  id: string;
  tradeDate: string;
  settleDate: string; // T+2 trading day
  code: string;
  name: string;
  direction: "PAY" | "RECEIVE";
  amount: number;
  detail: string;
  settled?: boolean;
}

export interface SimEquityPoint {
  date: string;
  equity: number;
  cash: number;
  marketValue: number;
  drawdown: number;
  benchmarkClose?: number;
}

export interface DividendCreditRecord {
  id: string;
  exDate: string;
  code: string;
  name: string;
  shares: number;
  cashPerShare: number;
  totalCash: number;
}

export interface WhaleRadarItem {
  code: string;
  name: string;
  industry: string;
  close: number;
  day_ret: number;
  whale_pct_400: number;
  whale_delta_1w: number;
  whale_delta_4w: number;
  whale_pct_1000?: number;
  whale_delta_1w_1000?: number;
  consec_up_weeks: number;
  latest_date: string;
  ma20: number | null;
  volume: number;
  vol_ratio?: number;
}

export interface WhaleABVariantStats {
  label: string;
  total_return: number;
  cagr: number;
  max_drawdown: number;
  sharpe: number;
  win_rate: number;
  profit_factor: number;
  total_trades: number;
  avg_r: number;
  final_equity: number;
}

export interface WhaleABReport {
  as_of: string;
  tier_label: string;
  baseline: WhaleABVariantStats;
  hard_filter: WhaleABVariantStats;
  weighted_rank: WhaleABVariantStats;
  verdict: "IMPROVED" | "MIXED" | "NO_GAIN";
  summary: string;
  data_source: string;
}

export interface SectorStockItem {
  code: string;
  name: string;
  industry: string;
  themes: string[];
  close: number;
  day_ret: number;
  volume: number;
  vol_ratio: number;
  inst_net_5d: number;
  whale_delta_1w: number | null;
  ma20: number | null;
  ma60: number | null;
  atr14: number;
  bias: "BULLISH" | "BEARISH" | "NEUTRAL";
  best_action: string;
  reason: string;
  buy_score?: number;
  has_full_history?: boolean;
}

export interface SectorSummary {
  id: string;
  label: string;
  kind: "THEME" | "INDUSTRY";
  count: number;
  avg_ret: number;
  bullish_count: number;
  bearish_count: number;
}

export interface SectorExplorerPayload {
  sectors: SectorSummary[];
  stocks: SectorStockItem[];
}

export interface PositionLot {
  id: string;
  date: string;
  time?: string; // Taiwan HH:mm:ss
  action: "BUY" | "SELL" | "SHORT" | "COVER";
  price: number;
  shares: number;
  fee: number;
  note?: string;
}

export interface LocalPaperPosition {
  id: string;
  code: string;
  name: string;
  industry: string;
  entry_date: string;
  entry_time?: string; // Taiwan HH:mm:ss
  entry_ts?: number;
  entry_price: number;
  shares: number;
  initial_shares: number;
  initial_stop: number;
  current_stop: number;
  take_profit?: number;
  highest_price: number;
  lowest_price?: number;
  partial_exit_done: boolean;
  breakeven_done: boolean;
  note: string;
  session?: "PRE_OPEN" | "MIDDAY" | "INTRADAY";
  trade_mode?: TradeMode;
  side?: TradeSide;
  lots?: PositionLot[];
}

export type PendingOrderIntent = "OPEN" | "REDUCE" | "CLOSE" | "STOP_LOSS" | "TAKE_PROFIT";
export type PendingOrderPriceType = "LIMIT" | "MARKET" | "STOP_TRIGGER";
export type PendingOrderTif = "ROD" | "GTC";

export interface SimPendingOrder {
  id: string;
  createdAt: string;
  targetTradeDate: string;
  code: string;
  name: string;
  industry: string;
  tradeMode: TradeMode;
  side: TradeSide;
  orderIntent?: PendingOrderIntent; // default "OPEN"
  positionId?: string; // linked position for REDUCE / CLOSE / STOP_LOSS / TAKE_PROFIT
  ocoGroupId?: string; // linked OCO pair (STOP_LOSS + TAKE_PROFIT)
  priceType?: PendingOrderPriceType; // default "LIMIT"
  tif?: PendingOrderTif; // default "ROD"
  isOddLot?: boolean;
  limitPrice: number;
  stopPrice: number;
  takeProfitPrice?: number;
  shares: number;
  reservedCash: number;
  status: "PENDING" | "FILLED" | "CANCELLED" | "EXPIRED_GAP";
  execPrice?: number;
  execTime?: string;
  note: string;
}

export interface StopLossAlertEvent {
  id: string;
  triggeredAt: string;
  code: string;
  name: string;
  source: string;
  tradeMode: TradeMode;
  side: TradeSide;
  currentPrice: number;
  extremePrice: number;
  stopPrice: number;
  shares: number;
  telegramSent: boolean;
}

export type AllocationMode = "AI_AUTO" | "CUSTOM";

export interface AppSimPortfolio {
  accountId?: string;
  accountName?: string;
  inceptionDate: string;
  initialCapital: number;
  cash: number;
  shares006208: number;
  avg006208: number;
  shares00631L: number;
  avg00631L: number;
  stockPositions: LocalPaperPosition[];
  pendingOrders?: SimPendingOrder[];
  closedTrades: TradeRecord[];
  logs: string[];
  feeConfig?: BrokerFeeConfig;
  equityHistory?: SimEquityPoint[];
  settlementQueue?: SettlementEntry[];
  dividendCredits?: DividendCreditRecord[];
  capitalFlows?: CapitalFlow[];
}

export type AiSimStrategyMode = "BOTH" | "DAY_TRADE_ONLY" | "SWING_ONLY";

export interface AiDayTradeSimState {
  accountId?: string;
  accountName?: string;
  strategyMode?: AiSimStrategyMode; // default "BOTH": 5-min intraday swing + bidirectional day-trade
  enabled: boolean;
  initialCapital: number;
  cash: number;
  positions: LocalPaperPosition[];
  closedTrades: TradeRecord[];
  logs: string[];
  lastScanAt?: string;
  capitalFlows?: CapitalFlow[];
  autoPausedReason?: string;
}

export interface BlindStrategySummary {
  final_equity: number;
  total_return: number;
  cagr: number;
  max_drawdown: number;
  sharpe: number;
}

export interface WalkForwardSegment {
  segment: number;
  start_date: string;
  end_date: string;
  trading_days: number;
  benchmark_return: number;
  swing_return: number;
  dual_pool_return: number;
  swing_alpha: number;
  dual_pool_alpha: number;
  swing_beat_benchmark: boolean;
  dual_beat_benchmark: boolean;
}

export interface BlindBenchmarkReport {
  slippage_bps: number;
  limit_lock_pct: number;
  start_date: string;
  end_date: string;
  trading_days: number;
  benchmark: BlindStrategySummary;
  swing_blind: BlindStrategySummary;
  dual_pool_blind: BlindStrategySummary;
  swing_alpha: number;
  dual_pool_alpha: number;
  swing_trade_stats: TradeStats;
  blocked_limit_up_entries: number;
  deferred_limit_down_exits: number;
  walk_forward_segments: WalkForwardSegment[];
  curve: {
    date: string;
    benchmark_equity: number;
    swing_equity: number;
    dual_pool_equity: number;
    benchmark_dd: number;
    swing_dd: number;
    dual_pool_dd: number;
  }[];
  audit_notes: string[];
}

export interface WatchlistDailyUpdate {
  code: string;
  name: string;
  industry: string;
  trade_date: string;
  close: number;
  day_ret: number;
  ma10: number | null;
  ma20: number | null;
  ma60: number | null;
  atr14: number;
  limit_buy_price: number;
  stop_trigger_price: number;
  suggested_shares: number;
  est_cost: number;
  verdict_badge: string;
  verdict_tone: "buy" | "hold" | "warn" | "sell";
  action_plan: string;
}

export interface StockNewsHeadline {
  title: string;
  published_at: string;
  source: string;
  link: string;
  sentiment: "BULLISH" | "BEARISH" | "MIXED" | "NEUTRAL";
}

export interface StockNewsDigest {
  code: string;
  name: string;
  direction: "BULLISH" | "BEARISH" | "MIXED" | "NEUTRAL";
  direction_label: string;
  plain_summary: string;
  sources: string[];
  yahoo_url: string;
  moneylink_url: string;
  items: StockNewsHeadline[];
}

export interface RegulatoryAlert {
  code: string;
  name: string;
  market: "TWSE" | "TPEX" | string;
  level: "DISPOSITION" | "PENDING_DISPOSITION" | "ATTENTION";
  badge: string;
  period: string;
  reason: string;
  measures: string;
  attention_count: number;
  announced_date: string;
}

export interface UserBudgetSettings {
  existingCashBudget: number;
  monthlyNewBudget: number;
  allocatedForwardBudget: number;
  held006208Shares: number;
  avgCost006208: number;
  held00631LShares: number;
  avgCost00631L: number;
  allocationMode?: AllocationMode;
  customWeight00631L?: number; // e.g. 0.25 = 25%
  customWeightSwing?: number;  // e.g. 0.50 = 50% (006208 gets remainder)
}
