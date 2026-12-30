"""Weekly export for the independent referee (its input spec v2): full history, append-only, sealed with age.

Only the referee's public key is here, so nobody else can open the files, this program included. Plain text never
touches the disk. The ledger is separate from the app's lists, which are trimmed.
"""
from __future__ import annotations

import csv
import io
import json
import os
from datetime import datetime
from pathlib import Path

IDS = {"paper": "nexus-swing", "paper_scan": "nexus-scan", "paper_dt": "nexus-daytrade", "paper_ms": "nexus-multi"}     # never rename; new rules need a new id


def record_id(key: str, rule: int) -> str:
    """nexus-daytrade: breakout rule. -2: APEX fixed rules. -3: Claude choosing among them (never ran).
    -4: APEX rules on at most six stocks, one direction each, fixed before the open. -5: Claude choosing among those."""
    return IDS[key.split("_v")[0]] + (f"-{rule}" if rule > 1 else "")


def ledger(state: dict, key: str, book: dict, day: str, rule: int = 1) -> dict | None:
    """The account's permanent record. It can only start from an untouched, all-cash account."""
    if key not in IDS:
        return None
    all_ = state.setdefault("judge", {}).setdefault("books", {})
    if key in all_ and all_[key].get("rule", 1) < rule and not book["positions"]:       # same account, new record from today's cash
        all_[f"{key}_v{all_[key].get('rule', 1)}"] = all_[key]
        all_[key] = {"start": day, "initial": round(book["cash"], 2), "trades": [], "nav": [], "rule": rule}
    if key not in all_:
        if book["positions"] or book["fills"] or book["cash"] != book["initial"]:
            return None
        all_[key] = {"start": day, "initial": book["initial"], "trades": [], "nav": [], "rule": rule}
    return all_[key]


def due(state: dict, t: datetime) -> str | None:
    """Friday after the report until Saturday noon, once a week."""
    day, hhmm, done = t.strftime("%Y-%m-%d"), t.strftime("%H:%M"), state.get("done", {})
    ready = (t.weekday() == 4 and "report" in done.get(day, [])) or (t.weekday() == 5 and hhmm < "12:00")
    week = f"{t:%G-%V}"
    return week if ready and week not in done.get("judge", []) else None


def _csv(head: list[str], rows: list[list]) -> bytes:
    f = io.StringIO()
    csv.writer(f, lineterminator="\n").writerows([head, *rows])
    return f.getvalue().encode()


def files(state: dict, cfg: dict) -> dict[str, bytes]:
    """{path: plain bytes}. Kept in memory; `export` seals them."""
    out = {}
    trials = cfg["judge"]["prior_trials"] + state.get("judge", {}).get("trials", 0)
    for key, L in state.get("judge", {}).get("books", {}).items():
        if len(L["nav"]) < 2:       # the spec wants an end date after the start date
            continue
        end = L["nav"][-1][0]
        name = record_id(key, L.get("rule", 1))
        meta = {"id": name, "author": cfg["judge"]["author"], "trials": trials, "initial_capital": L["initial"], "start_date": L["start"], "end_date": end}
        out |= {f"{name}/meta.json": json.dumps(meta, indent=2).encode(),
                f"{name}/trades.csv": _csv(["timestamp", "code", "side", "shares", "price"], [t for t in L["trades"] if t[0][:10] <= end]),
                f"{name}/nav.csv": _csv(["date", "nav", "cash"], [[d, f"{n:.2f}", f"{c:.2f}"] for d, n, c in L["nav"]])}
    return out


def export(state: dict, cfg: dict) -> int:
    """Write sealed files to JUDGE_DIR; the workflow commits them together. Returns the number of files."""
    if not (root := os.getenv("JUDGE_DIR")):
        return 0
    import pyrage
    to = [pyrage.x25519.Recipient.from_str(cfg["judge"]["recipient"])]
    sealed = {p: pyrage.encrypt(b, to) for p, b in files(state, cfg).items()}
    for p, b in sealed.items():
        f = Path(root) / f"{p}.age"
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_bytes(b)
    return len(sealed)
