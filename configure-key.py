#!/usr/bin/env python3
"""Configure the private quota-only key from a local interactive terminal."""
import getpass
import os
from pathlib import Path
import stat
import sys
import warnings

def main():
    if not sys.stdin.isatty():
        raise SystemExit("Run this command directly in a local terminal.")
    directory = Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config") / "opencode-unattended"
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    info = directory.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise SystemExit("Private configuration directory is unsafe; no key written.")
    destination = directory / "go-api-key"
    if os.path.lexists(destination):
        raise SystemExit("A quota key already exists; no changes made.")
    with warnings.catch_warnings():
        warnings.simplefilter("error", getpass.GetPassWarning)
        value = getpass.getpass("Paste your OpenCode Go quota key (hidden): ").strip()
    if not value or any(c.isspace() for c in value) or len(value.encode()) > 8191:
        raise SystemExit("Invalid key format; no key written.")
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW
    fd = os.open(destination, flags, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as file:
        file.write(value + "\n")
        file.flush()
        os.fsync(file.fileno())
    print("Private quota key configured successfully. The key was not displayed.")

if __name__ == "__main__":
    try:
        main()
    except (KeyboardInterrupt, EOFError, getpass.GetPassWarning):
        raise SystemExit("\nCancelled; no key entered.")
