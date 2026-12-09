#!/usr/bin/env python3
"""Audit every String(localized:) call site in PWUsage/ and Shared/.

Purpose: prove each presentation-layer site uses a stable dotted key with an English
defaultValue, so the String Catalogs can be filled by key. Run after any edit that
adds String(localized:) sites; source-catalog parity (placeholder/en-de completeness)
is localization-verify.py's job.

Usage (from the repository root):
    python3 cmd/ios-app/localization-audit.py

Call sites are parsed with paren balancing (string literals and interpolations are
skipped correctly). A site is a violation when its literal key has no dot, contains a
space, or the call has no defaultValue:. Non-literal sites (a LocalizedStringResource
passed through, e.g. the Battery Hold headline) are listed, not flagged. Exit code is
non-zero when any violation is found. SwiftUI Text literals are out of scope here:
they were extracted into the catalogs by xcstringstool and filled in Task 11, so
they arrive already keyed; this audit covers only explicit String(localized:) sites.
"""

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCAN_DIRS = [ROOT / "cmd/ios-app/PWUsage", ROOT / "cmd/ios-app/Shared"]
SITE = re.compile(r"String\(localized:")


def skip_string(text: str, start: int) -> int:
    """Index just past the string literal that opens at `start` (a quote)."""
    if text.startswith('"""', start):
        end = text.find('"""', start + 3)
        return len(text) if end < 0 else end + 3
    i = start + 1
    while i < len(text):
        if text[i] == "\\" and i + 1 < len(text):
            if text[i + 1] == "(":
                i = skip_balanced(text, i + 1)
            else:
                i += 2
            continue
        if text[i] == '"':
            return i + 1
        i += 1
    return len(text)


def skip_balanced(text: str, start: int) -> int:
    """Index just past the closing paren matching the '(' at `start`."""
    depth = 0
    i = start
    while i < len(text):
        char = text[i]
        if char == '"':
            i = skip_string(text, i)
            continue
        if char == "(":
            depth += 1
        elif char == ")":
            depth -= 1
            if depth == 0:
                return i + 1
        i += 1
    return len(text)


def literal_key(call: str) -> str | None:
    """The key template of a literal-key call ('%@' per interpolation), else None."""
    match = re.match(r'String\(localized:\s*"', call)
    if not match:
        return None
    start = match.end() - 1  # the opening quote
    pieces: list[str] = []
    i = start + 1
    while i < len(call):
        if call[i] == "\\" and i + 1 < len(call):
            if call[i + 1] == "(":
                pieces.append("%@")
                i = skip_balanced(call, i + 1)
            else:
                pieces.append(call[i : i + 2])
                i += 2
            continue
        if call[i] == '"':
            break
        pieces.append(call[i])
        i += 1
    return "".join(pieces)


def main() -> int:
    total = literal = 0
    passthrough: list[str] = []
    violations: list[str] = []
    for directory in SCAN_DIRS:
        for path in sorted(directory.rglob("*.swift")):
            text = path.read_text()
            for match in SITE.finditer(text):
                total += 1
                line = text.count("\n", 0, match.start()) + 1
                where = f"{path.relative_to(ROOT)}:{line}"
                call = text[match.start() : skip_balanced(text, text.index("(", match.start()))]
                key = literal_key(call)
                if key is None:
                    passthrough.append(f"{where} — {call.splitlines()[0].strip()}")
                    continue
                literal += 1
                if "." not in key:
                    violations.append(f"{where}: key has no dot: {key!r}")
                if " " in key:
                    violations.append(f"{where}: key contains a space: {key!r}")
                if "defaultValue:" not in call:
                    violations.append(f"{where}: literal key without defaultValue:: {key!r}")
    print("String(localized:) audit — PWUsage/ + Shared/")
    print(f"Total sites: {total}")
    print(f"Literal-key sites: {literal}")
    print(f"Passthrough sites (non-literal key): {len(passthrough)}")
    for site in passthrough:
        print(f"  {site}")
    print(f"Violations: {len(violations)}")
    for violation in violations:
        print(f"  {violation}")
    return 1 if violations else 0


if __name__ == "__main__":
    sys.exit(main())
