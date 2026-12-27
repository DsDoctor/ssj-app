"""Check widget intents through MainActivity, WebView and SQLite on a disposable emulator.

Run python3 -B tests/widget_android.py --clear-preview. This replaces and clears only
the preview package, then reinstalls its clean build. It does not pin a widget or
test launcher rendering. The explicit intents match EntryWidget.open().
"""
import argparse
import html
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import time

from ui_android import COMPONENT, PACKAGE, ROOT, build


PHASES = [
    ("p-out-car-taxi", "冷启动预选打车，输入草稿"),
    ("p-in-moneybag-base", "热启动保留原草稿，完成支出并切到公司账"),
    ("p-in-moneybag-base", "从公司账直接打开个人收入并保存"),
    ("", "通用入口打开个人支出"),
    ("p-out-shopping-cart", "确认放弃草稿后只选一级分类"),
    ("p-out-bowl-chopsticks-drink", "分类已删除时要求重选"),
    ("c-in-briefcase", "拒绝公司分类入口"),
    ("p-out-bowl-chopsticks-meal", "正餐直达餐饮下的二级分类"),
    ("p-out-car-parking", "停车直达交通下的二级分类"),
    ("p-out-ticket", "娱乐保留一级未细分"),
    ("p-out-bolt", "充电直达交通下的二级分类"),
    (None, "普通重启不重复打开入口，已保存的两笔个人流水仍在"),
]


def run(serial, clean, probe):
    if not re.fullmatch(r"emulator-[0-9]+", serial):
        raise ValueError("仅允许指定 Android 模拟器")

    def adb(*args):
        return subprocess.check_output(["adb", "-s", serial, *args], text=True, timeout=45).strip()

    if adb("shell", "getprop", "ro.kernel.qemu") != "1":
        raise RuntimeError("目标不是模拟器")

    def install(apk):
        if "Success" not in adb("install", "-r", str(apk)):
            raise RuntimeError("预览包安装失败")

    def clear():
        if adb("shell", "pm", "clear", PACKAGE) != "Success":
            raise RuntimeError("未能清空预览包")

    install(probe)
    try:
        clear()
        for phase, (category, label) in enumerate(PHASES, 1):
            args = ["shell", "am", "start", "-W", "-n", COMPONENT]
            if category is None:
                adb("shell", "am", "force-stop", PACKAGE)
                args.extend(["-a", "android.intent.action.MAIN", "-c", "android.intent.category.LAUNCHER"])
            else:
                # Extra fields must never supply a transaction amount or trigger a save.
                args.extend(["-a", "com.dsdoctor.ledger.OPEN_ENTRY", "-f", "0x30000000",
                             "-d", f"ledger-entry://{PACKAGE}/add/{category}",
                             "--ei", "amount", "999", "--ez", "save", "true"])
            adb(*args)
            deadline = time.monotonic() + 30
            while time.monotonic() < deadline:
                time.sleep(0.25)
                try:
                    xml = adb("shell", "-tt", "uiautomator", "dump", "/dev/tty")
                except subprocess.CalledProcessError as error:
                    if error.returncode == 137:
                        continue
                    raise
                result = re.search(r'LedgerWidget:(PASS[0-9]+|FAIL[^"]*)', xml)
                if not result or result.group(1) == f"PASS{phase - 1}":
                    continue
                if result.group(1) != f"PASS{phase}":
                    raise RuntimeError(f"阶段 {phase} 失败，{html.unescape(result.group(1))}")
                print(f"通过 {phase} · {label}", flush=True)
                break
            else:
                raise RuntimeError(f"阶段 {phase} 未收到页面测试结果，{label}")
    finally:
        clear()
        install(clean)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--clear-preview", action="store_true", required=True,
                        help="确认清空模拟器上的预览包测试数据")
    parser.add_argument("--serial", default="emulator-5586")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as temp:
        folder = Path(temp)
        for name in ("android", "web"):
            shutil.copytree(ROOT / name, folder / name)
        # Use ui_android's preview-only build and package-name check for both APKs.
        clean = build(folder, False).rename(folder / "normal.apk")
        index = folder / "web/index.html"
        source = index.read_text(encoding="utf-8")
        if source.count("</head>") != 1:
            raise RuntimeError("无法定位测试脚本插入位置")
        index.write_text(source.replace("</head>", '<script defer src="widget-probe.js"></script></head>'),
                         encoding="utf-8")
        shutil.copyfile(ROOT / "tests/widget_probe.js", folder / "web/widget-probe.js")
        run(args.serial, clean, build(folder, False))


if __name__ == "__main__":
    main()
