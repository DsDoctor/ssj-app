"""Exercise the packaged app's DOM and SQLite bridge on an Android emulator.

Run python3 tests/ui_android.py --clear-preview with a disposable emulator-5586.
The test temporarily replaces the preview APK, clears only its data, and installs
a clean preview build afterwards. No app files in the repository are changed.
"""
import argparse
import html
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
PACKAGE = "com.dsdoctor.ledger.preview"
COMPONENT = PACKAGE + "/com.dsdoctor.ledger.MainActivity"
PHASES = [
    "记账、编辑、自定义分类、搜索、收支汇总、统计下钻、公司账隔离",
    "进程重启、全部分类可选、放弃修改、删除及流水转移",
    "再次重启、删除持久化、两本账余额、转场清理与快速连续操作",
]


def build(folder, probe):
    web = folder / "web"
    if probe:
        # The production HTML, JS and CSS run unchanged apart from one additional deferred script.
        index = web / "index.html"
        text = index.read_text(encoding="utf-8")
        if text.count("</head>") != 1:
            raise RuntimeError("无法定位测试脚本插入位置")
        index.write_text(text.replace("</head>", '<script defer src="ui-probe.js"></script></head>'),
                         encoding="utf-8")
        shutil.copyfile(ROOT / "tests/ui_probe.js", web / "ui-probe.js")
    subprocess.run(["./android/build.sh"], cwd=folder, check=True, stdout=subprocess.DEVNULL,
                   env=dict(os.environ, TEST_APP="1", WEB_DIR=str(web)))
    apk = folder / "build/ledger-preview.apk"
    sdk = Path(os.environ.get("ANDROID_HOME") or os.environ.get("ANDROID_SDK_ROOT")
               or Path.home() / "Library/Android/sdk")
    aapt = sdk / "build-tools" / os.environ.get("BUILD_TOOLS_VERSION", "37.0.0") / "aapt"
    info = subprocess.check_output([aapt, "dump", "badging", apk], text=True)
    if not info.startswith(f"package: name='{PACKAGE}' "):
        raise RuntimeError("仅允许安装预览包")
    return apk.rename(folder / ("probe.apk" if probe else "clean.apk"))


def run(serial, clean, probe):
    if not re.fullmatch(r"emulator-[0-9]+", serial):
        raise ValueError("仅允许指定 Android 模拟器")

    def adb(*args):
        return subprocess.check_output(["adb", "-s", serial, *args], text=True, timeout=45).strip()

    if adb("shell", "getprop", "ro.kernel.qemu") != "1":
        raise RuntimeError("目标不是模拟器，停止测试")

    def install(apk):
        if "Success" not in adb("install", "-r", str(apk)):
            raise RuntimeError("预览包安装失败")

    def clear():
        if adb("shell", "pm", "clear", PACKAGE) != "Success":
            raise RuntimeError("预览包清理失败")

    install(probe)
    try:
        clear()
        for phase, label in enumerate(PHASES, 1):
            adb("shell", "am", "force-stop", PACKAGE)
            adb("shell", "am", "start", "-W", "-n", COMPONENT)
            deadline = time.monotonic() + 35
            while time.monotonic() < deadline:
                time.sleep(0.25)
                # Keep the dump in memory. Only the synthetic probe's result is emitted.
                try:
                    xml = adb("shell", "-tt", "uiautomator", "dump", "/dev/tty")
                except subprocess.CalledProcessError as error:
                    # Android can reclaim the separate uiautomator process. Retry only the dump.
                    if error.returncode == 137:
                        continue
                    raise
                result = re.search(r'LedgerUI:(PASS[1-3]|FAIL[^"]*)', xml)
                if result:
                    status = html.unescape(result.group(1))
                    if status != f"PASS{phase}":
                        raise RuntimeError(f"阶段 {phase} 失败，{status}")
                    print(f"通过 {phase} · {label}", flush=True)
                    break
            else:
                raise RuntimeError(f"阶段 {phase} 未收到页面测试结果")
    finally:
        clear()
        install(clean)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--clear-preview", action="store_true", required=True,
                        help="确认在模拟器中清空测试包及其数据")
    parser.add_argument("--serial", default="emulator-5586")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as temp:
        folder = Path(temp)
        for name in ("android", "web"):
            shutil.copytree(ROOT / name, folder / name)
        clean = build(folder, False)
        probe = build(folder, True)
        run(args.serial, clean, probe)


if __name__ == "__main__":
    main()
