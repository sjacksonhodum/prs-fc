# Stamps the PRS-FC version (scripts/version.py) into the firmware as
# PRS_LORA_FW and, after a build, writes firmware-merged.bin: bootloader +
# partitions + app in one image that the web flasher writes at offset 0.
import os
import subprocess
import sys
Import("env")

sys.path.insert(0, os.path.join(env.subst("$PROJECT_DIR"), "..", "scripts"))
try:
    from version import version
    ver = version()
except Exception:
    ver = "dev"
env.Append(CPPDEFINES=[("PRS_LORA_FW", env.StringifyMacro(ver))])


def merge(source, target, env):
    build = env.subst("$BUILD_DIR")
    images = [(addr, path) for addr, path in env.get("FLASH_EXTRA_IMAGES", [])]
    images.append((env.subst("$ESP32_APP_OFFSET"), f"{build}/firmware.bin"))
    args = [env.subst("$PYTHONEXE"), env.subst("$OBJCOPY"), "--chip", env.BoardConfig().get("build.mcu"), "merge_bin",
            "-o", f"{build}/firmware-merged.bin", "--flash_mode", "dio", "--flash_size", "8MB"]
    for addr, path in images:
        args += [env.subst(addr), env.subst(path)]
    subprocess.check_call(args)
    print("Merged image:", f"{build}/firmware-merged.bin")


env.AddPostAction("$BUILD_DIR/${PROGNAME}.bin", merge)
