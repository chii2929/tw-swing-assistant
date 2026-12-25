from __future__ import annotations

import os
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parent.parent


def load(path: str | Path | None = None) -> dict:
    with open(path or ROOT / "config.yaml", encoding="utf-8") as f:
        return yaml.safe_load(f)


def data_dir() -> Path:
    d = Path(os.getenv("DATA_DIR") or ROOT / "data")
    d.mkdir(parents=True, exist_ok=True)
    return d
