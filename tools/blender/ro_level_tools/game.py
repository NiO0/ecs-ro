"""Running the game from Blender: play a level, or check the game's content (`--validate`).

The game is started the way the project builds it (see .cargo/config.toml): `cargo run
--features dev` with incremental compilation off. A running game rebuilds a level when its
files change, so exporting again while it runs shows the changes at once.
"""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
from pathlib import Path

_running: subprocess.Popen | None = None


def cargo() -> str:
    found = shutil.which("cargo")
    if found:
        return found
    home = Path.home() / ".cargo" / "bin" / ("cargo.exe" if sys.platform == "win32" else "cargo")
    if home.is_file():
        return str(home)
    raise RuntimeError("cargo not found: install Rust (rustup.rs) or add it to PATH")


def _env() -> dict:
    env = dict(os.environ)
    env["CARGO_INCREMENTAL"] = "0"
    return env


def running() -> bool:
    return _running is not None and _running.poll() is None


def play(project: Path, level: str, at: tuple[int, int] | None = None) -> None:
    """Starts the game on `level` (an asset path), in its own console window."""
    global _running
    args = [cargo(), "run", "--features", "dev", "--", "--level", level]
    if at is not None:
        args += ["--at", f"{at[0]},{at[1]}"]
    flags = subprocess.CREATE_NEW_CONSOLE if sys.platform == "win32" else 0
    _running = subprocess.Popen(args, cwd=project, env=_env(), creationflags=flags)


def stop() -> None:
    if running():
        _running.terminate()


def validate(project: Path, timeout: float = 900.0) -> tuple[bool, list[str]]:
    """Runs the game's content check; whether it passed and its report lines."""
    result = subprocess.run(
        [cargo(), "run", "--features", "dev", "--", "--validate"],
        cwd=project,
        env=_env(),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout,
        creationflags=subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0,
    )
    # Cargo's own progress goes to stderr; keep the game's report.
    lines = [l for l in result.stdout.splitlines() if l.strip()]
    if result.returncode != 0 and not lines:
        lines = [l for l in result.stderr.splitlines() if l.strip()][-20:]
    return result.returncode == 0, lines
