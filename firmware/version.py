# Stamps the PRS-FC version (scripts/version.py) into the firmware as PRS_VERSION.
import os
import sys
Import("env")

sys.path.insert(0, os.path.join(env.subst("$PROJECT_DIR"), "..", "scripts"))
try:
    from version import version
    ver = version()
except Exception:
    ver = "dev"
env.Append(CPPDEFINES=[("PRS_VERSION", env.StringifyMacro(ver))])
