import pytest

from nexus import __main__ as M, store


def test_encrypted_round_trip(tmp_path, monkeypatch):
    monkeypatch.setenv("NEXUS_PASSPHRASE", "correct horse battery")
    store.write("state", {"現金": 100})
    store.write("dashboard", {"a": 1})
    a, b = (tmp_path / "state.enc").read_bytes(), (tmp_path / "dashboard.enc").read_bytes()
    assert store.read("state", None) == {"現金": 100} and a[3:19] == b[3:19] and a[19:31] != b[19:31]
    assert not list(tmp_path.glob("*.json"))
    monkeypatch.setenv("NEXUS_PASSPHRASE", "wrong wrong wrong")
    with pytest.raises(store.LockedError):          # must never look like an empty account
        store.read("state", {})


def test_refuses_to_run_in_public_without_encryption(tmp_path, monkeypatch, capsys):
    monkeypatch.setenv("GITHUB_ACTIONS", "true")
    monkeypatch.setattr(M.sys, "argv", ["nexus", "auto"])
    assert M.main() == 1 and not list(tmp_path.iterdir())
    monkeypatch.setenv("NEXUS_PASSPHRASE", "short")
    assert M.main() == 1 and not list(tmp_path.iterdir())


def test_public_logs_carry_no_account_detail(cfg, monkeypatch, capsys):
    from nexus.engine import Engine
    monkeypatch.setenv("GITHUB_ACTIONS", "true")
    e = Engine(cfg)
    e.log("買進", "秘密內容 123", True)
    assert "秘密" not in capsys.readouterr().out
