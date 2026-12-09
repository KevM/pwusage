#!/usr/bin/env python3
"""Verify German strings in the source String Catalogs (Shared/Localizable.xcstrings + InfoPlist).

Deterministic, source-level companion to localization-audit.py and to the in-test
runtime plural checks in PWUsageTests/LocalizationTests.swift. Asserts:

- every catalog key has a `de` localization (and InfoPlist.xcstrings below does too);
- placeholder parity en <-> de per key: the logical specifier multiset matches.
  Plural keys are allow-listed by structure: an en plain `%lld`/`%@` may become a de
  `%#@argN@` substitution whose variations each carry `%N$lld` (the 27 German plural
  keys). Counting a substitution once, at its arg index with its formatSpecifier,
  makes en and de comparable; variations must reference only their driving arg;
- smartShift.forecast.* keys: when the English value has a first-sentence break
  (". " present), the German value must keep one; single-sentence keys are exempt;
- zero "!" in German values (voice rule: no exclamation);
- zero formal address (Sie/Ihnen/Ihr...) in German values — du-form only;
- zero literal `%arg`/`%N$arg` extraction tokens in German values: en.lproj omits
  those keys so en falls back to call-site formats, but de.lproj compiles the tokens
  verbatim and printf reads `%a` (hex float) — every such value garbles at runtime
  ("0x1,…p-1042rg"). German values need real specifiers (%@/%lld/…). En tokens are
  expected and not checked.

Usage (from the repository root):
    python3 cmd/ios-app/localization-verify.py

Exit code is non-zero when any check fails. Counts are printed either way.
"""

import json
import re
import sys
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CATALOGS = [
    ROOT / "cmd/ios-app/Shared/Localizable.xcstrings",
    ROOT / "cmd/ios-app/PWUsage/InfoPlist.xcstrings",
    ROOT / "cmd/ios-app/PWUsageWidgets/InfoPlist.xcstrings",
]
SPEC = re.compile(r"%(?:(\d+)\$)?(lld|ld|d|u|f|g|@|%)")
SUBSTITUTION = re.compile(r"%#@([^@]+)@")
FORMAL = re.compile(r"\b(Sie|Ihnen|Ihr|Ihre|Ihrem|Ihren|Ihrer)\b")
ARG_TOKEN = re.compile(r"%(\d+\$)?arg\b")


def values(loc: dict) -> list[str]:
    """Every human-readable value in one localization (unit + plural variations)."""
    found: list[str] = []
    if "stringUnit" in loc:
        found.append(loc["stringUnit"]["value"])
    for sub in loc.get("substitutions", {}).values():
        for variation in sub.get("variations", {}).get("plural", {}).values():
            found.append(variation["stringUnit"]["value"])
    return found


def logical_specifiers(loc: dict) -> Counter:
    """Specifier multiset with substitutions counted once at their arg index.

    `%#@arg1@` contributes (1, formatSpecifier) — "lld" for every current plural key —
    and the specifiers inside its variations are that same argument, not new ones.
    Bare specifiers take sequential positions, skipping none, matching call order.
    """
    specs: Counter = Counter()
    for name, sub in loc.get("substitutions", {}).items():
        match = re.fullmatch(r"arg(\d+)", name)
        index = int(match.group(1)) if match else 0
        specs[(index, sub.get("formatSpecifier", "?"))] += 1
    main = SUBSTITUTION.sub("", loc.get("stringUnit", {}).get("value", ""))
    bare = 0
    for match in SPEC.finditer(main):
        kind = match.group(2)
        if kind == "%":
            continue
        if match.group(1):
            index = int(match.group(1))
        else:
            bare += 1
            index = bare
        specs[(index, kind)] += 1
    return specs


def main() -> int:
    violations: list[str] = []
    total_keys = de_keys = plural_keys = 0
    bang_keys: list[str] = []
    formal_keys: list[str] = []
    forecast_multi = forecast_checked = 0

    for catalog in CATALOGS:
        strings = json.loads(catalog.read_text())["strings"]
        plural_in_catalog = 0
        for key, entry in sorted(strings.items()):
            total_keys += 1
            localizations = entry.get("localizations", {})
            en = localizations.get("en", {})
            de = localizations.get("de")
            if de is None:
                violations.append(f"{catalog.name}: {key}: missing de localization")
                continue
            de_keys += 1

            if "substitutions" in de or "substitutions" in en:
                plural_keys += 1
                plural_in_catalog += 1
                # Each de variation may reference its driving arg and positional args
                # the en variations already reference (panelGroups displays %2$@
                # spelled-out while %1$lld selects the case) — nothing else.
                allowed_refs = set(logical_specifiers(en)) | set(logical_specifiers(de))
                for en_value in values(en):
                    for m in SPEC.finditer(en_value):
                        if m.group(2) != "%":
                            allowed_refs.add((int(m.group(1)) if m.group(1) else None, m.group(2)))
                for name, sub in de.get("substitutions", {}).items():
                    for case, variation in sub.get("variations", {}).get("plural", {}).items():
                        text = variation["stringUnit"]["value"]
                        refs = {
                            (int(m.group(1)) if m.group(1) else None, m.group(2))
                            for m in SPEC.finditer(text)
                            if m.group(2) != "%"
                        }
                        if not refs or not refs <= allowed_refs:
                            violations.append(
                                f"{key}: de variation {name}/{case} references {sorted(refs, key=str)}, "
                                f"outside en-sanctioned {sorted(allowed_refs, key=str)}"
                            )
                    cases = sub.get("variations", {}).get("plural", {})
                    if "one" not in cases or "other" not in cases:
                        violations.append(f"{key}: de substitution {name} lacks one/other cases")

            if logical_specifiers(en) != logical_specifiers(de):
                violations.append(
                    f"{key}: placeholder parity en {dict(logical_specifiers(en))} "
                    f"!= de {dict(logical_specifiers(de))}"
                )

            de_values = values(de)
            if any("!" in value for value in de_values):
                bang_keys.append(key)
            if any(FORMAL.search(value) for value in de_values):
                formal_keys.append(key)
            if any(ARG_TOKEN.search(value) for value in de_values):
                violations.append(f"{key}: de value carries a literal %arg extraction token")

            if key.startswith("smartShift.forecast."):
                en_values = values(en)
                en_text = en_values[0] if en_values else ""
                if ". " in en_text:
                    forecast_multi += 1
                    forecast_checked += 1
                    de_text = de_values[0] if de_values else ""
                    # The de main value may be a substitution shell; fall back to any value.
                    if ". " not in de_text and not any(". " in v for v in de_values):
                        violations.append(f"{key}: de lost the first-sentence '. ' break")
        print(
            f"{catalog.relative_to(ROOT)}: {len(strings)} keys, "
            f"{plural_in_catalog} plural/substitution keys"
        )

    arg_token_keys = sum(1 for v in violations if "literal %arg extraction token" in v)
    print(f"German values with literal %arg tokens: {arg_token_keys}")
    if bang_keys:
        violations.append(f"German values containing '!': {bang_keys}")
    if formal_keys:
        violations.append(f"German values with formal address (Sie/Ihnen/...): {formal_keys}")

    print(f"Total source keys: {total_keys}")
    print(f"Keys with de: {de_keys}")
    print(f"Plural keys (en or de substitutions): {plural_keys}")
    print(f"smartShift.forecast.* multi-sentence keys checked for '. ' break: {forecast_checked}")
    print(f"German values containing '!': {len(bang_keys)}")
    print(f"German values with formal address: {len(formal_keys)}")
    print(f"Violations: {len(violations)}")
    for violation in violations:
        print(f"  {violation}")
    return 1 if violations else 0


if __name__ == "__main__":
    sys.exit(main())
