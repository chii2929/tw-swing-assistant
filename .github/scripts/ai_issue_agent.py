"""Cloud AI Coding Agent triggered by GitHub Issues / Issue Comments.

Workflow:
  1. Reads repository file tree, `.agent/rules/quant-rules.md`, and the GitHub Issue + comments.
  2. Pass 1 (Planner): asks Gemini whether this is a discussion/question ("reply") or code change
     ("edit"), and which repository files to read for context.
  3. Pass 2 (Editor): reads requested files, generates exact search/replace or new-file edits.
  4. Safety Guard: only allows edits inside `backend/` and `frontend/` (blocks `.github/` & traversal).
  5. Verification + Self-Repair Loop (up to 2 retries): runs `pytest -q` and `npm run build`;
     if either fails, sends error output back to Gemini to fix automatically.
  6. Writes `ai_summary.md` so the workflow can post a clean reply / PR description on the Issue.
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent.parent
ALLOWED_PREFIXES = ("backend/", "frontend/")
EXCLUDED_DIRS = {".git", "node_modules", "__pycache__", ".venv", "dist", "build", ".pytest_cache"}
MODELS = [
    "gemini-4-neon",
    "gemini-4-hydrogen",
    "gemini-3.8-flash",
    "gemini-3.7-flash",
]


def is_safe_repo_path(rel_path: str) -> bool:
    """Only allow modifying files inside backend/ or frontend/ with no path traversal."""
    norm = rel_path.replace("\\", "/").lstrip("./")
    if not norm or ".." in norm.split("/") or norm.startswith("/"):
        return False
    if not any(norm.startswith(p) for p in ALLOWED_PREFIXES):
        return False
    # Never overwrite large generated snapshot.json or lockfiles directly
    if norm in ("frontend/public/snapshot.json", "frontend/package-lock.json"):
        return False
    return True


def list_repo_files() -> list[str]:
    files: list[str] = []
    for p in sorted(ROOT.rglob("*")):
        if any(part in EXCLUDED_DIRS for part in p.parts):
            continue
        if p.is_file():
            rel = p.relative_to(ROOT).as_posix()
            if rel.startswith(("backend/", "frontend/", ".agent/")):
                if rel != "frontend/public/snapshot.json":
                    files.append(rel)
    return files


def apply_edits(edits: list[dict[str, Any]], root: Path = ROOT) -> tuple[list[str], list[str]]:
    """Apply structured search/replace or create edits safely. Returns (applied, errors)."""
    applied: list[str] = []
    errors: list[str] = []
    for idx, ed in enumerate(edits):
        rel = str(ed.get("path", "")).strip().replace("\\", "/")
        action = str(ed.get("action", "replace")).strip().lower()
        if not is_safe_repo_path(rel):
            errors.append(f"Edit #{idx + 1}: blocked unsafe or disallowed path '{rel}'")
            continue
        target_file = (root / rel).resolve()
        if not str(target_file).startswith(str(root.resolve())):
            errors.append(f"Edit #{idx + 1}: path escapes repository root '{rel}'")
            continue

        if action == "create":
            content = str(ed.get("content", ""))
            target_file.parent.mkdir(parents=True, exist_ok=True)
            target_file.write_text(content, encoding="utf-8")
            applied.append(f"CREATE {rel}")
        elif action == "replace":
            if not target_file.exists():
                errors.append(f"Edit #{idx + 1}: file not found '{rel}'")
                continue
            old = str(ed.get("old", ""))
            new = str(ed.get("new", ""))
            if not old:
                errors.append(f"Edit #{idx + 1}: empty 'old' target for '{rel}'")
                continue
            text = target_file.read_text(encoding="utf-8")
            if old not in text:
                errors.append(f"Edit #{idx + 1}: target snippet not found in '{rel}'")
                continue
            target_file.write_text(text.replace(old, new, 1), encoding="utf-8")
            applied.append(f"EDIT {rel}")
        else:
            errors.append(f"Edit #{idx + 1}: unknown action '{action}'")
    return applied, errors


def call_gemini_json(prompt: str, api_key: str) -> dict[str, Any]:
    from google import genai
    from google.genai import types

    client = genai.Client(api_key=api_key)
    last_err: Exception | None = None
    for model_name in MODELS:
        try:
            resp = client.models.generate_content(
                model=model_name,
                contents=prompt,
                config=types.GenerateContentConfig(
                    response_mime_type="application/json",
                    temperature=0.15,
                ),
            )
            raw = (resp.text or "").strip()
            return json.loads(raw)
        except Exception as exc:
            last_err = exc
            continue
    raise RuntimeError(f"All Gemini models failed: {last_err}")


def run_verification() -> tuple[bool, str]:
    """Run backend pytest and frontend TypeScript/Vite build."""
    logs: list[str] = []
    py_res = subprocess.run(
        [sys.executable, "-m", "pytest", "-q"],
        cwd=str(ROOT / "backend"),
        capture_output=True,
        text=True,
        timeout=180,
    )
    logs.append(f"### Backend pytest (exit={py_res.returncode})\n```\n{(py_res.stdout + py_res.stderr)[-2500:]}\n```")

    npm_cmd = "npm.cmd" if os.name == "nt" else "npm"
    fe_res = subprocess.run(
        [npm_cmd, "run", "build"],
        cwd=str(ROOT / "frontend"),
        capture_output=True,
        text=True,
        timeout=180,
    )
    logs.append(f"### Frontend build (exit={fe_res.returncode})\n```\n{(fe_res.stdout + fe_res.stderr)[-2500:]}\n```")

    ok = py_res.returncode == 0 and fe_res.returncode == 0
    return ok, "\n\n".join(logs)


def read_selected_files(paths: list[str], max_chars_per_file: int = 18000) -> str:
    blocks: list[str] = []
    for rel in paths[:10]:
        norm = rel.replace("\\", "/").lstrip("./")
        p = ROOT / norm
        if not p.exists() or not p.is_file():
            continue
        content = p.read_text(encoding="utf-8", errors="replace")
        if len(content) > max_chars_per_file:
            content = content[:max_chars_per_file] + "\n... [truncated]"
        blocks.append(f"=== FILE: {norm} ===\n{content}")
    return "\n\n".join(blocks)


def main() -> int:
    api_key = os.getenv("GEMINI_API_KEY", "").strip()
    if not api_key:
        Path("ai_summary.md").write_text(
            "❌ 找不到 `GEMINI_API_KEY` Secret，無法執行雲端 AI 開發助理。", encoding="utf-8"
        )
        return 1

    issue_title = os.getenv("ISSUE_TITLE", "").strip()
    issue_body = os.getenv("ISSUE_BODY", "").strip()
    issue_comments = os.getenv("ISSUE_COMMENTS", "").strip()
    rules_path = ROOT / ".agent" / "rules" / "quant-rules.md"
    quant_rules = rules_path.read_text(encoding="utf-8") if rules_path.exists() else ""
    repo_files = list_repo_files()

    # Pass 1: Plan & select files
    plan_prompt = f"""你是這個台股量化與 PWA 專案的雲端 AI 開發工程師。請先閱讀使用者從手機開的 GitHub Issue 需求，決定要「純回覆討論 (reply)」還是「修改程式碼並跑測試 (edit)」，並選出最多 8 個最相關的檔案來閱讀。

## 硬性開發規則 (.agent/rules/quant-rules.md)
{quant_rules}

## 專案檔案清單
{chr(10).join(repo_files)}

## 使用者 Issue
標題：{issue_title}
內容：
{issue_body}

## 歷史留言
{issue_comments or "（無）"}

請只回傳 JSON：
{{
  "mode": "reply" 或 "edit",
  "files_to_read": ["相對於專案根目錄的路徑", ...],
  "reply_if_no_edit": "若 mode 為 reply，請用繁體中文給出完整清楚的討論與建議；若為 edit 可留空"
}}"""

    plan = call_gemini_json(plan_prompt, api_key)
    mode = str(plan.get("mode", "reply")).lower()
    files_to_read = [str(f) for f in (plan.get("files_to_read") or [])]

    if mode != "edit":
        reply_text = str(plan.get("reply_if_no_edit") or "已收到你的想法，請再補充希望修改的具體功能或頁面。")
        Path("ai_summary.md").write_text(
            f"🤖 **雲端 AI 討論回覆**\n\n{reply_text}\n\n---\n💡 若確認要我直接修改程式碼並開 PR，請在下方留言 `/ai 照這個方向實作`。",
            encoding="utf-8",
        )
        return 0

    # Pass 2: Generate edits + Verify + Retry loop (up to 2 repair attempts)
    all_applied: list[str] = []
    verify_ok = False
    verify_logs = ""
    final_explanation = ""

    for attempt in range(1, 4):
        file_context = read_selected_files(files_to_read)
        err_feedback = (
            f"\n## 上一次嘗試的驗證錯誤（請務必修正）\n{verify_logs}\n"
            if attempt > 1
            else ""
        )
        edit_prompt = f"""你是這個台股量化與 PWA 專案的資深全端工程師。請根據使用者 Issue 與專案檔案內容，產出精確的程式碼修改。

## 硬性開發規則（違反視為 bug）
{quant_rules}

## 使用者需求
標題：{issue_title}
內容：{issue_body}
歷史留言：{issue_comments or "（無）"}
{err_feedback}
## 相關檔案內容
{file_context}

## 嚴格要求
1. 只能修改 `backend/` 或 `frontend/` 底下的檔案（不可修改 `.github/` 或 `snapshot.json`）。
2. `action="replace"` 時，`old` 必須與原檔文字**完全一字不差（含縮排）**。
3. 請同時確保 Python 型別/pytest 與 TypeScript (`tsc -b && vite build`) 都能通過。

請只回傳 JSON：
{{
  "summary": "繁體中文條列說明你做了哪些修改與原因",
  "edits": [
    {{"action": "replace", "path": "frontend/src/...", "old": "原始完整片段", "new": "替換後完整片段"}},
    {{"action": "create", "path": "backend/tests/...", "content": "新檔案完整內容"}}
  ]
}}"""

        res = call_gemini_json(edit_prompt, api_key)
        final_explanation = str(res.get("summary") or "已完成程式碼修改。")
        edits = res.get("edits") or []
        applied, edit_errors = apply_edits(edits)
        all_applied.extend(applied)

        if edit_errors:
            verify_ok = False
            verify_logs = "### 套用修改失敗\n" + "\n".join(f"- {e}" for e in edit_errors)
            continue

        verify_ok, verify_logs = run_verification()
        if verify_ok:
            break

    status_banner = (
        "✅ **雲端 AI 已完成修改並通過全部測試（pytest + 前端 build）**"
        if verify_ok
        else "⚠️ **雲端 AI 已嘗試修改，但部分測試尚未通過（已保留紀錄供檢視）**"
    )
    changes_md = "\n".join(f"- `{c}`" for c in dict.fromkeys(all_applied)) or "- （無檔案變更）"
    summary_md = (
        f"{status_banner}\n\n"
        f"### 修改摘要\n{final_explanation}\n\n"
        f"### 異動檔案\n{changes_md}\n\n"
        f"<details><summary>點此展開自動測試結果</summary>\n\n{verify_logs}\n\n</details>"
    )
    Path("ai_summary.md").write_text(summary_md, encoding="utf-8")
    return 0 if verify_ok else 2


if __name__ == "__main__":
    raise SystemExit(main())
