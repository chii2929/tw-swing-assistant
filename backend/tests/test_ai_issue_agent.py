"""Unit tests for the GitHub Actions Cloud AI Issue Agent guardrails & workflow YAML."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
import importlib.util
from pathlib import Path

import yaml

from quant.run_daily import is_stage_within_tw_window

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
AGENT_PATH = REPO_ROOT / ".github" / "scripts" / "ai_issue_agent.py"
WORKFLOW_PATH = REPO_ROOT / ".github" / "workflows" / "ai-issue-dev.yml"
DAILY_WORKFLOW_PATH = REPO_ROOT / ".github" / "workflows" / "daily.yml"


def _load_agent_module():
    spec = importlib.util.spec_from_file_location("ai_issue_agent", AGENT_PATH)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_workflow_yaml_is_valid_and_owner_guarded():
    data = yaml.safe_load(WORKFLOW_PATH.read_text(encoding="utf-8"))
    assert data["name"]
    on_block = data.get("on") or data.get(True)
    assert "issues" in on_block and "issue_comment" in on_block
    job = data["jobs"]["ai-dev"]
    assert "github.repository_owner" in job["if"]


def test_is_safe_repo_path_guardrails():
    agent = _load_agent_module()
    assert agent.is_safe_repo_path("backend/quant/config.py") is True
    assert agent.is_safe_repo_path("frontend/src/App.tsx") is True

    # Must block workflows, traversal, absolute paths, and generated snapshot/lockfile
    assert agent.is_safe_repo_path(".github/workflows/daily.yml") is False
    assert agent.is_safe_repo_path("../outside.py") is False
    assert agent.is_safe_repo_path("backend/../../secret.txt") is False
    assert agent.is_safe_repo_path("/etc/passwd") is False
    assert agent.is_safe_repo_path("frontend/public/snapshot.json") is False
    assert agent.is_safe_repo_path("frontend/package-lock.json") is False


def test_apply_edits_create_replace_and_error_handling(tmp_path):
    agent = _load_agent_module()
    applied, errors = agent.apply_edits(
        [
            {"action": "create", "path": "backend/sample.txt", "content": "hello world\n"},
            {"action": "replace", "path": "backend/sample.txt", "old": "world", "new": "quant"},
            {"action": "replace", "path": ".github/workflows/evil.yml", "old": "a", "new": "b"},
            {"action": "replace", "path": "backend/sample.txt", "old": "missing", "new": "x"},
        ],
        root=tmp_path,
    )
    assert applied == ["CREATE backend/sample.txt", "EDIT backend/sample.txt"]
    assert len(errors) == 2
    assert (tmp_path / "backend" / "sample.txt").read_text(encoding="utf-8") == "hello quant\n"


def test_taiwan_stage_window_guard_and_daily_yaml():
    tw = timezone(timedelta(hours=8))
    # Morning only valid 07:30-09:15 TW
    assert is_stage_within_tw_window("morning", datetime(2026, 12, 7, 8, 25, tzinfo=tw))[0] is True
    assert is_stage_within_tw_window("morning", datetime(2026, 12, 7, 14, 10, tzinfo=tw))[0] is False

    # Midday only valid 09:00-13:35 TW (blocks 22:30 delayed push!)
    assert is_stage_within_tw_window("midday", datetime(2026, 12, 7, 12, 51, tzinfo=tw))[0] is True
    assert is_stage_within_tw_window("midday", datetime(2026, 12, 7, 22, 30, tzinfo=tw))[0] is False

    # Final valid >= 15:00 TW
    assert is_stage_within_tw_window("final", datetime(2026, 12, 7, 18, 26, tzinfo=tw))[0] is True
    assert is_stage_within_tw_window("final", datetime(2026, 12, 7, 10, 0, tzinfo=tw))[0] is False

    # Validate daily.yml YAML syntax & cancel-in-progress
    daily_cfg = yaml.safe_load(DAILY_WORKFLOW_PATH.read_text(encoding="utf-8"))
    assert daily_cfg["concurrency"]["cancel-in-progress"] is True

