#!/usr/bin/env python3
"""Compare two RiiMail builds signed with the same local identity."""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path


IDENTITY = os.environ.get(
    "RIIMAIL_SIGNING_IDENTITY", "RiiMail Self-Signed Code Signing"
)


def run(*args: str) -> str:
    result = subprocess.run(
        args, check=True, text=True, capture_output=True
    )
    return result.stdout + result.stderr


def certificate_fingerprint() -> str:
    certificate = subprocess.run(
        ["security", "find-certificate", "-c", IDENTITY, "-p"],
        check=True,
        text=True,
        capture_output=True,
    ).stdout
    result = subprocess.run(
        ["openssl", "x509", "-sha256", "-fingerprint", "-noout"],
        input=certificate,
        check=True,
        text=True,
        capture_output=True,
    ).stdout.strip()
    return result.removeprefix("sha256 Fingerprint=").strip()


def inspect_app(app: Path) -> tuple[str, str]:
    if not app.is_dir() or app.suffix != ".app":
        raise RuntimeError(f"not an app bundle: {app}")
    details = run("codesign", "-dv", "--verbose=4", str(app))
    if "Signature=adhoc" in details or "Authority=" not in details:
        raise RuntimeError(f"{app}: ad-hoc or unsigned signature")
    if f"Authority={IDENTITY}" not in details:
        raise RuntimeError(f"{app}: signed by an unexpected identity")

    run("codesign", "--verify", "--deep", "--strict", "--verbose=2", str(app))
    requirement = run("codesign", "-d", "-r-", str(app))
    designated = next(
        (
            line.strip()
            for line in requirement.splitlines()
            if line.strip().startswith("designated =>")
        ),
        "",
    )
    if not designated:
        raise RuntimeError(f"{app}: no designated requirement found")
    return details, designated


def main() -> int:
    if len(sys.argv) != 3:
        print(
            f"usage: {Path(sys.argv[0]).name} /path/RiiMail-A.app /path/RiiMail-B.app",
            file=sys.stderr,
        )
        return 2

    app_a = Path(sys.argv[1]).resolve()
    app_b = Path(sys.argv[2]).resolve()
    details_a, requirement_a = inspect_app(app_a)
    details_b, requirement_b = inspect_app(app_b)

    if requirement_a != requirement_b:
        raise RuntimeError(
            "designated requirements differ between builds:\n"
            f"A:\n{requirement_a}\nB:\n{requirement_b}"
        )
    fingerprint = certificate_fingerprint()
    print(f"Identity: {IDENTITY}")
    print(f"Certificate SHA-256 fingerprint: {fingerprint}")
    print("Designated requirement is identical:")
    print(requirement_a.strip())
    print(f"Verified: {app_a}")
    print(f"Verified: {app_b}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
