"""PRS-FC version string, shared by the firmware, the radios and the configurator.

VERSION holds the next release. A commit tagged v<VERSION> builds as "<VERSION>";
anything else builds as "<VERSION>-dev.<commits since last tag>+<hash>".
"""
import os
import subprocess

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def _git(*args):
    return subprocess.check_output(["git", *args], cwd=ROOT, text=True, stderr=subprocess.DEVNULL).strip()


def version():
    base = open(os.path.join(ROOT, "VERSION")).read().strip()
    try:
        sha = _git("rev-parse", "--short=7", "HEAD")
    except Exception:
        return f"{base}-dev"
    dirty = bool(_git("status", "--porcelain", "--untracked-files=no"))
    if f"v{base}" in _git("tag", "--points-at", "HEAD").split() and not dirty:
        return base
    try:
        last = _git("describe", "--tags", "--match", "v*", "--abbrev=0")
        n = _git("rev-list", "--count", f"{last}..HEAD")
    except Exception:
        n = _git("rev-list", "--count", "HEAD")
    return f"{base}-dev.{n}+{sha}{'.dirty' if dirty else ''}"


if __name__ == "__main__":
    print(version())
