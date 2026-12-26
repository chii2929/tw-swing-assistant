"""JSON persistence. With NEXUS_PASSPHRASE set, files are gzip + AES-256-GCM (.enc) and safe on a public branch.

File layout: b"NX1" | 16-byte PBKDF2 salt | 12-byte nonce | ciphertext+tag. The app decrypts in the browser.
"""
from __future__ import annotations

import gzip
import json
import os
from functools import lru_cache

from .config import data_dir

MAGIC, ITERATIONS, MIN_LENGTH = b"NX1", 600_000, 12


class LockedError(RuntimeError):
    """Encrypted data exists but cannot be opened, or encryption is required and not configured."""


def passphrase() -> str:
    return os.getenv("NEXUS_PASSPHRASE", "").strip()


def on_public_host() -> bool:
    return os.getenv("GITHUB_ACTIONS") == "true"


def check() -> None:
    """Refuse to run where output is public unless it will be encrypted."""
    p = passphrase()
    if on_public_host() and not p:
        raise LockedError("尚未設定 NEXUS_PASSPHRASE，為避免交易紀錄公開，系統不會執行")
    if p and len(p) < MIN_LENGTH:
        raise LockedError(f"NEXUS_PASSPHRASE 至少需要 {MIN_LENGTH} 個字")


@lru_cache(4)
def _key(secret: str, salt: bytes):
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    from cryptography.hazmat.primitives.hashes import SHA256
    from cryptography.hazmat.primitives.kdf.pbkdf2 import PBKDF2HMAC
    return AESGCM(PBKDF2HMAC(SHA256(), 32, salt, ITERATIONS).derive(secret.encode()))


def _salt() -> bytes:
    """One salt per data folder, so the phone derives its key only once."""
    for f in sorted(data_dir().glob("*.enc")):
        b = f.read_bytes()
        if b[:3] == MAGIC:
            return b[3:19]
    return os.urandom(16)


def _dump(obj) -> bytes:
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode()


def seal(obj) -> bytes:
    salt, nonce = _salt(), os.urandom(12)
    return MAGIC + salt + nonce + _key(passphrase(), salt).encrypt(nonce, gzip.compress(_dump(obj), 6), MAGIC)


def unseal(b: bytes):
    return json.loads(gzip.decompress(_key(passphrase(), b[3:19]).decrypt(b[19:31], b[31:], MAGIC)))


def read(name: str, default):
    enc, plain = data_dir() / f"{name}.enc", data_dir() / f"{name}.json"
    if enc.exists():
        from cryptography.exceptions import InvalidTag
        b = enc.read_bytes()
        try:
            return unseal(b)
        except InvalidTag:
            raise LockedError("NEXUS_PASSPHRASE 與既有資料不符，已停止執行以保護帳戶紀錄") from None
    return json.loads(plain.read_text(encoding="utf-8")) if plain.exists() else default


def write(name: str, obj) -> None:
    if passphrase():
        raw, ext = seal(obj), "enc"
        (data_dir() / f"{name}.json").unlink(missing_ok=True)
    else:
        raw, ext = _dump(obj), "json"
    tmp = data_dir() / f"{name}.tmp"
    tmp.write_bytes(raw)
    tmp.replace(data_dir() / f"{name}.{ext}")
