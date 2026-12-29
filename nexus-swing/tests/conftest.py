import sys
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from nexus import config, universe as U


@pytest.fixture
def cfg():
    return config.load()


@pytest.fixture(autouse=True)
def _data(tmp_path, monkeypatch):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    for k in ("TELEGRAM_BOT_TOKEN", "GEMINI_API_KEY", "FUGLE_API_KEY", "TRADING_MODE", "NEXUS_GIT", "NEXUS_PASSPHRASE", "GITHUB_ACTIONS", "ANTHROPIC_API_KEY", "CLAUDE_MODEL"):
        monkeypatch.delenv(k, raising=False)


@pytest.fixture(autouse=True)
def _offline(monkeypatch):
    """Tests must never depend on, or slow down for, a real site."""
    def refuse(*a, **k):
        raise OSError("network disabled in tests")
    monkeypatch.setattr("requests.sessions.Session.request", refuse)


def make_hist(n=300, end="2026-12-23", drift=0.0008, seed=1, noise=0.018):
    rng = np.random.default_rng(seed)
    idx = pd.bdate_range(end=end, periods=n)
    out = {}
    for i, c in enumerate([U.INDEX, U.BENCHMARK, *U.CODES, *U.ANCHORS]):
        vol = 0.006 if c in (U.INDEX, U.BENCHMARK) else noise
        r = rng.normal(drift, vol, n)
        close = (25 + i % 40) * np.exp(np.cumsum(r))
        o = close * (1 + rng.normal(0, vol / 3, n))
        h, l = np.maximum(o, close) * (1 + rng.random(n) * vol / 2), np.minimum(o, close) * (1 - rng.random(n) * vol / 2)
        d = pd.DataFrame({"open": o, "high": h, "low": l, "close": close, "volume": rng.integers(5e6, 2e7, n).astype(float)}, index=idx)
        for k in ("open", "high", "low", "close"):
            d[f"raw_{k}"] = d[k]
        out[c] = d
    return out


@pytest.fixture(scope="session")
def hist():
    return make_hist()
