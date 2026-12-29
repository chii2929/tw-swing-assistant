"""Read what the owner changed in the phone app, from a private gist that only their GitHub login can write.

The gist file is sealed with the same passphrase as all other data, so neither GitHub nor a leaked gist link shows
its content, and a stolen GitHub token alone cannot forge it. The engine only reads it, and only takes the watchlist
and the day-trade loss limit (inside fixed bounds): nothing in it can trade, resume trading or change other parameters. API keys synced between phones sit under `settings`
and are never used or logged here.
"""
from __future__ import annotations

import base64
import os

import requests

from . import store

FILE, KIND = "nexus-sync.enc", "nexus-sync"
API = "https://api.github.com/gists"


class SyncError(RuntimeError):
    pass


def token() -> str:
    return os.getenv("GIST_SYNC_TOKEN", "").strip()


def pull() -> dict | None:
    """The phone's latest data, or None when sync is not set up or nothing was saved yet."""
    if not token() or not store.passphrase():
        return None
    get = lambda url, **p: requests.get(url, params=p, timeout=15, headers={"Authorization": f"Bearer {token()}", "Accept": "application/vnd.github+json"})
    r = get(API, per_page=100)
    if r.status_code != 200:
        raise SyncError(f"GitHub 回應 {r.status_code}，請確認 GIST_SYNC_TOKEN 是否有效並有 gist 權限")
    mine = sorted((g for g in r.json() if FILE in g["files"]), key=lambda g: g["updated_at"])
    if not mine:
        return None
    r = get(f"{API}/{mine[-1]['id']}")
    if r.status_code != 200:
        raise SyncError(f"GitHub 回應 {r.status_code}")
    try:
        data = store.unseal(base64.b64decode(r.json()["files"][FILE]["content"]))
    except Exception:
        raise SyncError("手機同步檔無法解密，請在 App 重新登入") from None
    if not isinstance(data, dict) or data.get("kind") != KIND:      # another file sealed with the same passphrase
        raise SyncError("手機同步檔格式不符")
    return data
