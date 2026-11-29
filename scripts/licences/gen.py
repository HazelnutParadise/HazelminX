#!/usr/bin/env python3
"""Writes NOTICE, THIRD_PARTY_LICENSES.md and web/src/legal/third-party.gen.json (ticket 095, T-123).

What ships is read from the lock files, not typed by hand:

  Go    modules compiled into hazelminx-core for linux/amd64 and linux/arm64
        (`go list -deps`), licence read from the module's own licence file
  Rust  packages of the agent workspace that come from a registry
        (`cargo metadata --locked`), licence as each package declares it
  npm   packages of web/package-lock.json that are not development-only,
        licence as each package declares it

Upstream projects HazelminX is built from are listed in upstream.json next to this script.

    python3 scripts/licences/gen.py           write the three files
    python3 scripts/licences/gen.py --check   exit 1 when a file is out of date

A licence that is not in ALLOWED fails the run, so a dependency under terms nobody looked at
cannot arrive unnoticed. Add a licence to ALLOWED only after reading it.
"""

import json
import os
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
HERE = Path(__file__).resolve().parent

# Licences compatible with distributing HazelminX under the GPL, version 3.
ALLOWED = {
    "MIT",
    "MIT-0",
    "Apache-2.0",
    "Apache-2.0 WITH LLVM-exception",
    "BSD-2-Clause",
    "BSD-3-Clause",
    "ISC",
    "MPL-2.0",
    "Unlicense",
    "Zlib",
    "0BSD",
    "CC0-1.0",
    "Unicode-3.0",
    "Unicode-DFS-2016",
    "BlueOak-1.0.0",
    "CDLA-Permissive-2.0",
    "BSL-1.0",
    "OFL-1.1",
    "Python-2.0",
    "GPL-3.0-only",
    "GPL-3.0-or-later",
    "LGPL-3.0-or-later",
    "CC-BY-4.0",
}

GO_TARGETS = [("linux", "amd64"), ("linux", "arm64")]


def run(cmd, cwd, env=None):
    out = subprocess.run(cmd, cwd=cwd, env=env, check=True, stdout=subprocess.PIPE)
    return out.stdout.decode("utf-8")


def licence_of_text(text):
    """The SPDX expression of a licence file, from the wording that sets each licence apart.

    A file that carries two licences (one for the project, one for a part taken from elsewhere) gives both,
    joined with AND.
    """
    t = re.sub(r"\s+", " ", text)
    found = []
    if "Apache License" in t and "Version 2.0" in t:
        found.append("Apache-2.0")
    if "Mozilla Public License" in t and "2.0" in t:
        found.append("MPL-2.0")
    if "GNU GENERAL PUBLIC LICENSE" in t and "Version 3" in t:
        found.append("GPL-3.0-or-later")
    if "Permission is hereby granted, free of charge" in t and "without restriction" in t:
        found.append("MIT")
    if "Redistribution and use in source and binary forms" in t:
        if "Neither the name" in t or "nor the names of" in t or "may not be used to endorse" in t:
            found.append("BSD-3-Clause")
        else:
            found.append("BSD-2-Clause")
    if (
        "Permission to use, copy, modify, and/or distribute this software" in t
        or "Permission to use, copy, modify, and distribute this software" in t
    ):
        found.append("ISC")
    if "This is free and unencumbered software released into the public domain" in t:
        found.append("Unlicense")
    if "CC0 1.0 Universal" in t:
        found.append("CC0-1.0")
    return " AND ".join(found)


def licence_file(directory):
    for name in sorted(os.listdir(directory)):
        if re.match(r"(?i)^(licen[cs]e|copying)(\.|-|$)", name) and os.path.isfile(os.path.join(directory, name)):
            return os.path.join(directory, name)
    return ""


def go_modules():
    core = ROOT / "core"
    main = run(["go", "list", "-m"], core).strip()
    mods = {}
    for goos, goarch in GO_TARGETS:
        env = dict(os.environ, GOOS=goos, GOARCH=goarch, CGO_ENABLED="0", GOFLAGS="-mod=readonly")
        out = run(
            ["go", "list", "-deps", "-f", "{{with .Module}}{{.Path}}\t{{.Version}}\t{{.Dir}}{{end}}", "./..."],
            core,
            env,
        )
        for line in out.splitlines():
            parts = line.split("\t")
            if len(parts) != 3 or parts[0] == main or not parts[1]:
                continue
            mods[parts[0]] = (parts[1], parts[2])
    rows = []
    for path in sorted(mods):
        version, directory = mods[path]
        lf = licence_file(directory) if directory else ""
        with open(lf, encoding="utf-8", errors="replace") as f:
            spdx = licence_of_text(f.read()) if lf else ""
        rows.append({"name": path, "version": version, "licence": spdx})
    return rows


def rust_packages():
    out = run(["cargo", "metadata", "--format-version", "1", "--locked"], ROOT / "agent")
    rows = []
    for p in json.loads(out)["packages"]:
        if not p.get("source"):
            continue  # a crate of this workspace
        rows.append({"name": p["name"], "version": p["version"], "licence": p.get("license") or ""})
    return sorted(rows, key=lambda r: (r["name"], r["version"]))


def npm_packages():
    with open(ROOT / "web" / "package-lock.json", encoding="utf-8") as f:
        lock = json.load(f)
    rows = {}
    for path, p in lock["packages"].items():
        if not path or p.get("dev") or p.get("link"):
            continue
        name = path.split("node_modules/")[-1]
        rows[(name, p.get("version", ""))] = {"name": name, "version": p.get("version", ""), "licence": p.get("license") or ""}
    return [rows[k] for k in sorted(rows)]


def terms(expr):
    """The licence identifiers of an SPDX expression: "MIT OR Apache-2.0" -> one list per alternative."""
    expr = expr.replace("(", " ").replace(")", " ").replace("/", " OR ")
    alternatives = []
    for alt in re.split(r"\s+OR\s+", expr.strip()):
        alternatives.append([x.strip() for x in re.split(r"\s+AND\s+", alt) if x.strip()])
    return alternatives


def permitted(expr):
    """True when at least one alternative of the expression is made only of allowed licences."""
    if not expr:
        return False
    return any(all(x in ALLOWED for x in alt) for alt in terms(expr))


def table(rows):
    lines = ["| Name | Version | Licence |", "|---|---|---|"]
    for r in rows:
        lines.append("| %s | %s | %s |" % (r["name"], r["version"], r["licence"]))
    return "\n".join(lines)


def render():
    with open(HERE / "upstream.json", encoding="utf-8") as f:
        upstream = json.load(f)
    parts = {"go": go_modules(), "rust": rust_packages(), "npm": npm_packages()}

    problems = []
    for eco, rows in parts.items():
        for r in rows:
            if not permitted(r["licence"]):
                problems.append("%s %s %s: %r" % (eco, r["name"], r["version"], r["licence"]))
    if problems:
        sys.stderr.write("licences that are missing or not in ALLOWED (scripts/licences/gen.py):\n")
        for p in problems:
            sys.stderr.write("  " + p + "\n")
        sys.exit(2)

    own = upstream["hazelminx"]
    notice = [
        "HazelminX",
        "",
        own["notice"],
        "",
        "Licence: %s" % own["licence"],
        own["licenceNote"],
        "",
        "HazelminX is built from these projects:",
        "",
    ]
    for u in upstream["sources"]:
        notice += [
            "  %s %s" % (u["name"], u["version"]),
            "    %s" % u["url"],
            "    Licence: %s" % u["licence"],
            "    %s" % u["use"],
            "",
        ]
    notice += [
        "Third-party packages distributed with HazelminX and their licences are listed in",
        "THIRD_PARTY_LICENSES.md. This file and that list are generated by scripts/licences/gen.py.",
        "",
    ]

    md = [
        "# Third-party licences",
        "",
        "Generated by `scripts/licences/gen.py` from the lock files; do not edit by hand.",
        "",
        "## Go modules in hazelminx-core (%d)" % len(parts["go"]),
        "",
        "Modules compiled into the binary for linux/amd64 and linux/arm64. The licence is read from each module's own licence file.",
        "",
        table(parts["go"]),
        "",
        "## Rust packages of the agent workspace (%d)" % len(parts["rust"]),
        "",
        "Every registry package in `agent/Cargo.lock`, including ones used only for some platforms or for tests. The licence is the one each package declares.",
        "",
        table(parts["rust"]),
        "",
        "## npm packages in the web interface (%d)" % len(parts["npm"]),
        "",
        "Packages of `web/package-lock.json` that are not development-only. The licence is the one each package declares.",
        "",
        table(parts["npm"]),
        "",
    ]

    web = {
        "hazelminx": {k: own[k] for k in ("licence", "licenceNote", "licenceNoteZh")},
        "sources": upstream["sources"],
        "packages": parts,
    }
    return {
        ROOT / "NOTICE": "\n".join(notice),
        ROOT / "THIRD_PARTY_LICENSES.md": "\n".join(md),
        ROOT / "web" / "src" / "legal" / "third-party.gen.json": json.dumps(web, ensure_ascii=False, indent=2) + "\n",
    }


def main():
    check = "--check" in sys.argv[1:]
    stale = []
    for path, text in render().items():
        if check:
            old = path.read_text(encoding="utf-8") if path.exists() else None
            if old != text:
                stale.append(str(path.relative_to(ROOT)))
        else:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text, encoding="utf-8")
            print("wrote", path.relative_to(ROOT))
    if stale:
        sys.stderr.write("out of date: %s\nrun: python3 scripts/licences/gen.py\n" % ", ".join(stale))
        sys.exit(1)
    if check:
        print("NOTICE, THIRD_PARTY_LICENSES.md and third-party.gen.json are up to date")


if __name__ == "__main__":
    main()
