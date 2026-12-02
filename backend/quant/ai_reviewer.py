"""Gemini Structured Output reviewer + hard safety guardrails (rules 21, 22, 23)."""
from __future__ import annotations

import json
import sqlite3
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Callable, Literal

from pydantic import BaseModel, Field

from .config import Config
from .news import NewsItem

Verdict = Literal["BUY", "WATCH", "REJECT"]


class AIReviewSchema(BaseModel):
    verdict: Verdict
    revenue_inflation_risk: bool = Field(description="營收灌水或通路塞貨疑慮")
    one_off_gain_risk: bool = Field(description="處分資產/匯兌等一次性業外收益推升")
    bearish_event_risk: bool = Field(description="法說會下修展望、掉單、訴訟或重大利空")
    summary: str = Field(min_length=1, description="繁體中文簡短排雷結論")


@dataclass(frozen=True)
class AIReviewRecord:
    trade_date: str
    code: str
    verdict: Verdict
    is_disposition: bool
    revenue_inflation_risk: bool
    one_off_gain_risk: bool
    bearish_event_risk: bool
    summary: str
    raw_json: str
    model: str


LLMCallable = Callable[[str], str | dict]


def build_review_prompt(
    code: str,
    name: str,
    revenue_yoy: float | None,
    is_disposition: bool,
    news_items: list[NewsItem],
) -> str:
    yoy_txt = f"{revenue_yoy:.1%}" if revenue_yoy is not None else "未知"
    news_lines = "\n".join(
        f"- [{n.published_at}] ({n.source}) {n.title}" for n in news_items
    ) or "- 近期無重大新聞"
    return (
        f"你是台股波段策略的風控排雷審查員，請審查候選股 {name} ({code})：\n"
        f"- 最新單月營收 YoY：{yoy_txt}\n"
        f"- 是否為處置股：{'是' if is_disposition else '否'}\n"
        f"- 近 7 日相關新聞：\n{news_lines}\n\n"
        "請嚴格檢查：(1) 處置股風險 (2) 營收灌水或一次性收益（如處分廠房/土地/業外認列）"
        " (3) 法說會保守/下修展望或重大利空。\n"
        "只能依據提供資訊判斷，不可編造數據；若有疑慮請降級為 WATCH 或 REJECT。"
    )


def make_mock_llm() -> LLMCallable:
    """Deterministic offline LLM simulator matching AIReviewSchema."""
    def _call(prompt: str) -> str:
        news_block = prompt.split("近 7 日相關新聞：\n")[-1].split("\n\n請嚴格檢查：")[0]
        has_one_off = any(k in news_block for k in ("一次性", "處分廠房", "處分不動產", "業外"))
        has_inflation = any(k in news_block for k in ("塞貨", "營收灌水", "作帳疑慮"))
        has_bearish = any(k in news_block for k in ("法說會釋保守", "下修", "掉單", "重大利空", "掏空"))
        is_disp = "是否為處置股：是" in prompt or "處置股" in news_block

        if is_disp or has_bearish:
            verdict: Verdict = "REJECT"
            summary = "偵測到處置股或重大法說利空風險，予以排雷剔除。"
        elif has_one_off or has_inflation:
            verdict = "WATCH"
            summary = "單月成長疑似受一次性業外或短期認列影響，降級觀察。"
        else:
            verdict = "BUY"
            summary = "本業營收動能正常且近期無重大利空，維持量化買進評級。"

        payload = {
            "verdict": verdict,
            "revenue_inflation_risk": has_inflation,
            "one_off_gain_risk": has_one_off,
            "bearish_event_risk": has_bearish,
            "summary": summary,
        }
        return json.dumps(payload, ensure_ascii=False)

    return _call


def make_gemini_callable(
    api_key: str,
    model: str,
    fallback_models: list[str] | None = None,
) -> LLMCallable:
    """Production google-genai Structured Output adapter with fast model fallback."""
    candidates = list(dict.fromkeys([model, *(fallback_models or [])]))
    disabled_for_run: set[str] = set()

    def _call(prompt: str) -> str:
        import time
        from google import genai
        from google.genai import types

        client = genai.Client(
            api_key=api_key,
            http_options=types.HttpOptions(
                timeout=20_000,
                retry_options=types.HttpRetryOptions(attempts=1),
            ),
        )
        last_err: Exception | None = None
        for m in candidates:
            if m in disabled_for_run:
                continue
            try:
                resp = client.models.generate_content(
                    model=m,
                    contents=prompt,
                    config=types.GenerateContentConfig(
                        response_mime_type="application/json",
                        response_schema=AIReviewSchema,
                        temperature=0.1,
                    ),
                )
                if resp.text:
                    return resp.text
            except Exception as exc:
                last_err = exc
                msg = str(exc)
                if "429" in msg and "limit: 0" in msg:
                    disabled_for_run.add(m)
                continue
        time.sleep(1.0)
        if last_err is not None:
            raise last_err
        return ""

    return _call


def review_candidate(
    trade_date: str,
    code: str,
    name: str,
    revenue_yoy: float | None,
    is_disposition: bool,
    news_items: list[NewsItem],
    cfg: Config,
    llm: LLMCallable | None = None,
    quant_passed: bool = True,
    model_name: str | None = None,
) -> AIReviewRecord:
    client = llm or make_mock_llm()
    used_model = model_name or ("mock-gemini" if llm is None else cfg.ai.model)
    prompt = build_review_prompt(code, name, revenue_yoy, is_disposition, news_items)

    parsed: AIReviewSchema | None = None
    raw_str = "{}"
    for _ in range(cfg.ai.max_retries + 1):
        try:
            res = client(prompt)
            if isinstance(res, dict):
                raw_str = json.dumps(res, ensure_ascii=False)
                parsed = AIReviewSchema.model_validate(res)
            else:
                raw_str = str(res)
                parsed = AIReviewSchema.model_validate_json(raw_str)
            break
        except Exception:
            parsed = None

    # Rule 23: Schema validation / LLM failure -> downgrade to WATCH
    if parsed is None:
        verdict: Verdict = "WATCH"
        rev_inf = False
        one_off = False
        bearish = False
        summary = "AI 審查失敗（Schema 驗證或連線異常，自動降級為觀察）"
        used_model = f"{used_model}:fallback"
    else:
        verdict = parsed.verdict
        rev_inf = parsed.revenue_inflation_risk
        one_off = parsed.one_off_gain_risk
        bearish = parsed.bearish_event_risk
        summary = parsed.summary

        # Consistency guard: flagged qualitative risk cannot stay BUY
        if (rev_inf or one_off or bearish) and verdict == "BUY":
            verdict = "WATCH"

    # Rule 22: AI/News may NEVER upgrade a non-passed stock to BUY
    if not quant_passed and verdict == "BUY":
        verdict = "WATCH"
        summary = f"[量化未全過僅供觀察] {summary}"

    # Rule 21: Hard backend override for disposition stocks (never trust LLM)
    if is_disposition:
        verdict = "REJECT"
        if "[處置股強制排雷]" not in summary:
            summary = f"[處置股強制排雷] {summary}"

    return AIReviewRecord(
        trade_date=trade_date,
        code=code,
        verdict=verdict,
        is_disposition=is_disposition,
        revenue_inflation_risk=rev_inf,
        one_off_gain_risk=one_off,
        bearish_event_risk=bearish,
        summary=summary,
        raw_json=raw_str,
        model=used_model,
    )


def save_ai_review(conn: sqlite3.Connection, rec: AIReviewRecord) -> None:
    now = datetime.now(timezone.utc).isoformat()
    conn.execute(
        """INSERT INTO ai_reviews(
               trade_date, code, verdict, is_disposition,
               revenue_inflation_risk, one_off_gain_risk, bearish_event_risk,
               summary, raw_json, model, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(trade_date, code) DO UPDATE SET
               verdict=excluded.verdict,
               is_disposition=excluded.is_disposition,
               revenue_inflation_risk=excluded.revenue_inflation_risk,
               one_off_gain_risk=excluded.one_off_gain_risk,
               bearish_event_risk=excluded.bearish_event_risk,
               summary=excluded.summary,
               raw_json=excluded.raw_json,
               model=excluded.model,
               created_at=excluded.created_at""",
        (rec.trade_date, rec.code, rec.verdict, int(rec.is_disposition),
         int(rec.revenue_inflation_risk), int(rec.one_off_gain_risk),
         int(rec.bearish_event_risk), rec.summary, rec.raw_json, rec.model, now),
    )
    conn.commit()
