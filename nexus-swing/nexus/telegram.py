from __future__ import annotations

import html
import os
import re

import requests


class Rich(str):
    """Text with Telegram HTML tags. Everything that is not a tag must already be escaped."""


class Command(str):
    """A command line plus when the owner sent it (epoch seconds)."""
    at: float | None = None


MENU = {"status": "帳戶與持股", "day": "當沖名單與價位", "multi": "長短線掛單", "plan": "追蹤清單價位", "advice": "波段建議", "scan": "全市場與熱門分類", "trades": "最近交易",
        "watch": "追蹤清單", "risk": "當沖單日停損上限", "pause": "暫停買進（停損照常）", "resume": "恢復自動交易", "flat": "全部平倉（會再確認）", "stop": "完全停機（會再確認）",
        "review": "AI 覆盤", "help": "所有指令"}


class Bot:
    def __init__(self) -> None:
        self.token = os.getenv("TELEGRAM_BOT_TOKEN", "").strip()
        self.chat = os.getenv("TELEGRAM_CHAT_ID", "").strip()

    @property
    def id(self) -> str:
        """Public bot id (the part before the colon), not a secret."""
        return self.token.partition(":")[0]

    def username(self) -> str | None:
        """Public @name, so the app can open this chat with a command filled in."""
        return (self._call("getMe").get("result") or {}).get("username")

    @property
    def ready(self) -> bool:
        return bool(self.token and self.chat)

    def _call(self, method: str, **body) -> dict:
        # Never let the exception text escape: request URLs contain the token.
        try:
            return requests.post(f"https://api.telegram.org/bot{self.token}/{method}", json=body, timeout=12).json()
        except Exception as e:
            return {"ok": False, "description": type(e).__name__}

    @staticmethod
    def parts(text: str, most: int = 4000) -> list[str]:
        """Telegram's size limit, cut between lines so that no number is split."""
        out = []
        while len(text) > most:
            i = text.rfind("\n", 0, most + 1)
            out.append(text[:i] if i > 0 else text[:most])
            text = text[i + 1:] if i > 0 else text[most:]
        return [*out, text]

    def send(self, text: str) -> bool:
        if not self.ready:
            print("[telegram 未設定]", flush=True)
            return False
        put = lambda x, **k: self._call("sendMessage", chat_id=self.chat, text=x, disable_web_page_preview=True, **k).get("ok")
        rich = isinstance(text, Rich)
        ok = all([put(x, parse_mode="HTML") or put(html.unescape(re.sub(r"</?\w+>", "", x))) if rich else put(x) for x in self.parts(text)])
        if not ok:
            print("[telegram 傳送失敗]", flush=True)
        return ok

    def menu(self) -> bool:
        """The list behind Telegram's menu button."""
        return bool(self.ready and self._call("setMyCommands", commands=[{"command": k, "description": v} for k, v in MENU.items()]).get("ok"))

    def commands(self, offset: int) -> tuple[list[str], int]:
        """New commands (with their arguments) from the owner's chat only."""
        if not self.ready:
            return [], offset
        out = []
        for u in self._call("getUpdates", offset=offset, timeout=0).get("result") or []:
            offset = max(offset, u["update_id"] + 1)
            m = u.get("message") or {}
            if str((m.get("chat") or {}).get("id")) == self.chat and str(m.get("text", "")).startswith("/"):
                head, *args = m["text"].split()
                out.append(c := Command(" ".join([head.split("@")[0].lower(), *args])))
                c.at = m.get("date")
        return out, offset
