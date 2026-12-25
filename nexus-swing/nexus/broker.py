"""Order execution. Both brokers expose execute() -> (filled_shares, avg_price)."""
from __future__ import annotations

import base64
import os
import tempfile
import time

from .market import ceil_tick, floor_tick, is_etf, tick


class PaperBroker:
    """Fills against the live order book: buys lift the ask, sells hit the bid, plus slippage."""
    live = False
    label = "模擬交易"

    def __init__(self, slippage_ticks: int = 1) -> None:
        self.slip = slippage_ticks

    def execute(self, side: str, code: str, shares: int, q: dict, limit: float | None = None) -> tuple[int, float]:
        etf = is_etf(code)
        t = tick(q["price"], etf) * self.slip
        has_book = bool(q["asks"] or q["bids"])
        if side == "buy":
            if (has_book and not q["asks"]) or (q["limit_up"] and q["price"] >= q["limit_up"]):
                return 0, 0.0                       # locked limit-up: nobody is selling
            px = ceil_tick((q["asks"][0][0] if q["asks"] else q["price"]) + t, etf)
            if limit is not None and px > limit:
                return 0, 0.0
        else:
            if (has_book and not q["bids"]) or (q["limit_down"] and q["price"] <= q["limit_down"]):
                return 0, 0.0                       # locked limit-down: cannot get out
            px = floor_tick((q["bids"][0][0] if q["bids"] else q["price"]) - t, etf)
        return shares, px


class ShioajiBroker:
    """SinoPac Shioaji adapter. Marketable limit orders; whatever is unfilled is cancelled.

    simulation=True talks to SinoPac's own test environment (needed to pass their API sign-off).
    """

    def __init__(self, simulation: bool, api=None, sdk=None, wait: float = 8.0) -> None:
        if sdk is None:
            import shioaji as sdk
        self.sj, self.wait, self.live = sdk, wait, not simulation
        self.label = "永豐金 " + ("實盤" if self.live else "測試環境")
        self.api = api or sdk.Shioaji(simulation=simulation)
        self.api.login(os.environ["SHIOAJI_API_KEY"], os.environ["SHIOAJI_SECRET_KEY"])
        if self.live:
            path = os.path.join(tempfile.mkdtemp(), "ca.pfx")
            with open(path, "wb") as f:
                f.write(base64.b64decode(os.environ["SHIOAJI_CA_BASE64"]))
            os.chmod(path, 0o600)
            self.api.activate_ca(ca_path=path, ca_passwd=os.environ["SHIOAJI_CA_PASSWORD"])

    def execute(self, side: str, code: str, shares: int, q: dict, limit: float | None = None) -> tuple[int, float]:
        lots, odd = divmod(shares, 1000)
        fills = [self._order(side, code, n, q, limit, is_odd) for n, is_odd in ((lots, False), (odd, True)) if n]
        total = sum(n for n, _ in fills)
        return total, (sum(n * p for n, p in fills) / total if total else 0.0)

    def reconcile(self, book: dict[str, int]) -> dict[str, tuple[int, int]]:
        """{code: (book, broker)} for engine-held codes the broker disagrees on."""
        real = {p.code: int(p.quantity) for p in self.api.list_positions(self.api.stock_account, unit=self.sj.constant.Unit.Share)}
        return {c: (n, real.get(c, 0)) for c, n in book.items() if real.get(c, 0) < n}

    def _order(self, side, code, qty, q, limit, odd) -> tuple[int, float]:
        c, etf = self.sj.constant, is_etf(code)
        if side == "buy":
            px = ceil_tick(q["price"] + 2 * tick(q["price"], etf), etf)
            px = min(px, limit or px, q["limit_up"] or px)
        else:
            px = floor_tick(q["price"] - 3 * tick(q["price"], etf), etf)
            px = max(px, q["limit_down"] or px)
        contract = self.api.Contracts.Stocks[code]
        order = self.api.Order(
            price=px, quantity=qty, action=c.Action.Buy if side == "buy" else c.Action.Sell,
            price_type=c.StockPriceType.LMT, order_type=c.OrderType.ROD,
            order_lot=c.StockOrderLot.IntradayOdd if odd else c.StockOrderLot.Common, account=self.api.stock_account)
        trade = self.api.place_order(contract, order)
        end = time.time() + self.wait
        while time.time() < end:
            self.api.update_status(self.api.stock_account)
            if sum(d.quantity for d in trade.status.deals) >= qty:
                break
            time.sleep(0.5)
        else:
            self.api.cancel_order(trade)
            time.sleep(1)
            self.api.update_status(self.api.stock_account)   # a fill may race the cancel
        deals = trade.status.deals
        n = sum(d.quantity for d in deals)
        return (n * (1 if odd else 1000), sum(d.quantity * d.price for d in deals) / n) if n else (0, 0.0)


def make(cfg: dict, gate_passed: bool):
    """Real money needs three independent locks; anything missing falls back to paper."""
    mode = os.getenv("TRADING_MODE", "paper").lower()
    if mode == "sandbox":
        return ShioajiBroker(simulation=True)
    if mode == "live" and os.getenv("LIVE_TRADING_CONFIRMED", "").lower() == "true" and gate_passed:
        return ShioajiBroker(simulation=False)
    return PaperBroker(cfg["daytrade"]["slippage_ticks"])
