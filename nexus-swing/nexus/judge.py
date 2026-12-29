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

IDS = {"paper": "nexus-swing", "paper_scan": "nexus-scan", "paper_dt": "nexus-daytrade-2",
       "paper_dt_v1": "nexus-daytrade"}     # never rename; new rules need a new id
RULES = {"paper_dt": 2}     # rule version of an account; a higher number closes its record and opens the next one


def ledger(state: dict, key: str, book: dict, day: str) -> dict | None:
    """The account's permanent record. It can only start from an untouched, all-cash account."""
    if key not in IDS or key.endswith("_v1"):
        return None
    all_, rule = state.setdefault("judge", {}).setdefault("books", {}), RULES.get(key, 1)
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
        meta = {"id": IDS[key], "author": cfg["judge"]["author"], "trials": trials, "initial_capital": L["initial"], "start_date": L["start"], "end_date": end}
        out |= {f"{IDS[key]}/meta.json": json.dumps(meta, indent=2).encode(),
                f"{IDS[key]}/trades.csv": _csv(["timestamp", "code", "side", "shares", "price"], [t for t in L["trades"] if t[0][:10] <= end]),
                f"{IDS[key]}/nav.csv": _csv(["date", "nav", "cash"], [[d, f"{n:.2f}", f"{c:.2f}"] for d, n, c in L["nav"]])}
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
