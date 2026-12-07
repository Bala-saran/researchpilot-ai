"""Safe storage for discovery data: atomic writes, one-generation backups, recovery and append-only guards."""
from __future__ import annotations

import json
import os
import shutil
import tempfile
from pathlib import Path

from ..common import log, repo_root

DIR = "data/discovery"
FILES = {"status": "status.json", "runs": "runs.json", "generated": "generated.json", "updates": "updates.json",
         "rejected": "rejected.json", "evidence": "evidence.json"}
DEFAULTS = {"status": {}, "runs": [], "generated": [], "updates": [], "rejected": [], "evidence": []}
APPEND_ONLY = ("generated", "updates", "runs", "rejected")  # these may grow, never shrink


class StoreError(RuntimeError):
    pass


def path(name) -> Path:
    return repo_root() / DIR / FILES[name]


def _backup(p: Path) -> Path:
    return p.with_name(p.name + ".bak")


def read(p: Path, default):
    """Missing -> default. Corrupt -> restore from the backup. Both corrupt -> raise (never start empty)."""
    p = Path(p)
    if not p.exists():
        return default
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except ValueError:
        bak = _backup(p)
        if bak.exists():
            try:
                value = json.loads(bak.read_text(encoding="utf-8"))
            except ValueError:
                value = None
            else:
                log.error("%s was corrupt; restored from backup", p.name)
                shutil.copyfile(bak, p)
                return value
        raise StoreError(f"{p.name} is corrupt and no valid backup exists; stopped to protect history") from None


def load(name):
    return read(path(name), DEFAULTS[name] if not isinstance(DEFAULTS[name], (list, dict)) else type(DEFAULTS[name])())


def load_all():
    return {name: load(name) for name in FILES}


def _write_tmp(p: Path, value) -> str:
    p.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(value, indent=1, ensure_ascii=False) + "\n"
    json.loads(text)  # must round-trip before it can replace anything
    fd, tmp = tempfile.mkstemp(dir=p.parent, suffix=".tmp")
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        fh.write(text)
        fh.flush()
        os.fsync(fh.fileno())
    os.chmod(tmp, 0o644)
    return tmp


def commit(values: dict):
    """Write several files all-or-nothing. A failure part-way restores the files already replaced."""
    current = load_all()
    for name, value in values.items():
        if name in APPEND_ONLY:
            old = {r.get("id") for r in current[name]}
            if not old <= {r.get("id") for r in value}:
                raise StoreError(f"{name}: refusing to write fewer records than exist")
    staged = {name: _write_tmp(path(name), value) for name, value in values.items()}
    done = []
    try:
        for name, tmp in staged.items():
            p = path(name)
            if p.exists():
                shutil.copyfile(p, _backup(p))
            os.replace(tmp, p)
            done.append(name)
    except Exception:
        for name in done:
            p, bak = path(name), _backup(path(name))
            if bak.exists():
                shutil.copyfile(bak, p)
            else:
                p.unlink(missing_ok=True)
        raise
    finally:
        for tmp in staged.values():
            Path(tmp).unlink(missing_ok=True)
