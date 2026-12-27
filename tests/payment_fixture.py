"""在 emulator-5586 安装预览版和离线的「测试通知」，清空两者的测试数据。

python3 -B tests/payment_fixture.py --clear-preview
adb -s emulator-5586 shell am start -n com.dsdoctor.ledger.fixture/.PostActivity
adb -s emulator-5586 shell am start -n com.dsdoctor.ledger.fixture/.PostActivity --ei id 9 --ez summary true

默认模拟支付宝「交易提醒」，正文为「你有一笔26.80元的支出，点击领5元流量红包。」
用 --es title 指定标题，--es text 改正文，--es group fixture 指定分组。
测试去重时，取一次模拟器当前时间，再重复执行下面的发送命令。

stamp=$(adb -s emulator-5586 shell date +%s)000
adb -s emulator-5586 shell am start -n com.dsdoctor.ledger.fixture/.PostActivity --ei id 8 --el when "$stamp"

加 --wechat 重新安装并清空测试数据，让预览版把同一个测试通知包识别为微信。

python3 -B tests/payment_fixture.py --clear-preview --wechat
adb -s emulator-5586 shell am start -n com.dsdoctor.ledger.fixture/.PostActivity --es title 微信支付 --es text 支付成功，支付金额：￥31.20
adb -s emulator-5586 shell am start -n com.dsdoctor.ledger.fixture/.PostActivity --ei id 2 --es title 微信支付 --es text 退款到账，退款金额：￥3.40

只撤下测试通知包发出的提醒，保留预览版中的日志、提醒和待确认项。

adb -s emulator-5586 shell am start -n com.dsdoctor.ledger.fixture/.PostActivity --ez clear true

脚本不发送通知，结束后保留两个测试应用和预览版的通知监听权限。
"""
import argparse
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
from zipfile import ZipFile

from ui_android import COMPONENT, PACKAGE, ROOT, build

SERIAL = "emulator-5586"
FIXTURE = "com.dsdoctor.ledger.fixture"
LISTENER = PACKAGE + "/com.dsdoctor.ledger.AlipayListener"


def build_fixture(folder):
    source = ROOT / "tests/fixture"
    sdk = Path(os.environ.get("ANDROID_HOME") or os.environ.get("ANDROID_SDK_ROOT")
               or Path.home() / "Library/Android/sdk")
    tools = sdk / "build-tools" / os.environ.get("BUILD_TOOLS_VERSION", "37.0.0")
    platform = sdk / "platforms" / os.environ.get("ANDROID_PLATFORM", "android-37.0") / "android.jar"
    java = Path(os.environ.get("JAVA_HOME") or "/Applications/Android Studio.app/Contents/jbr/Contents/Home")
    env = dict(os.environ, JAVA_HOME=str(java), PATH=str(java / "bin") + os.pathsep + os.environ["PATH"])

    def run(*cmd):
        subprocess.run(cmd, cwd=folder, env=env, check=True)

    run(tools / "aapt2", "compile", "--dir", source / "res", "-o", "res.zip")
    run(tools / "aapt2", "link", "-I", platform, "--manifest", source / "AndroidManifest.xml",
        "-o", "base.apk", "res.zip")
    run("javac", "--release", "8", "-Xlint:-options", "-encoding", "UTF-8", "-classpath", platform,
        "-d", ".", source / "PostActivity.java")
    run(tools / "d8", "--min-api", "26", "--lib", platform, "--output", ".",
        "com/dsdoctor/ledger/fixture/PostActivity.class")
    with ZipFile(folder / "base.apk", "a") as apk:
        apk.write(folder / "classes.dex", "classes.dex")
    run(tools / "zipalign", "-f", "4", "base.apk", "aligned.apk")

    # Reuse a fixture-only debug signer so install -r also works on the next run.
    key = Path.home() / ".android/ledger-fixture-debug.p12"
    if not key.exists():
        key.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        run("keytool", "-genkeypair", "-keystore", key, "-storetype", "PKCS12", "-storepass", "android",
            "-alias", "fixture", "-keyalg", "RSA", "-validity", "3650", "-dname", "CN=Ledger Fixture Debug")
    output = folder / "fixture.apk"
    signer = (tools / "apksigner", "-J-enable-native-access=ALL-UNNAMED")
    run(*signer, "sign", "--ks", key, "--ks-pass", "pass:android", "--out", output, "aligned.apk")
    run(*signer, "verify", output)
    info = subprocess.check_output([tools / "aapt", "dump", "badging", output], text=True)
    if not info.startswith(f"package: name='{FIXTURE}' ") or "android.permission.INTERNET" in info:
        raise RuntimeError("测试通知包名或权限异常")
    return output


def build_preview(folder, wechat=False):
    for name in ("android", "web"):
        shutil.copytree(ROOT / name, folder / name)
    # Only the temporary preview may read synthetic notifications. Disable the other
    # provider too, so neither mode matches a real payment app on the emulator.
    sources = (("AlipayParser.java", "com.eg.android.AlipayGphone", not wechat),
               ("PaymentParser.java", "com.tencent.mm", wechat))
    for name, package, active in sources:
        parser = folder / "android/src/com/dsdoctor/ledger" / name
        code = parser.read_text(encoding="utf-8")
        original = f'"{package}"'
        if code.count(original) != 1:
            raise RuntimeError(f"无法唯一定位 {name} 中的通知来源包名")
        replacement = FIXTURE if active else ""
        parser.write_text(code.replace(original, f'"{replacement}"'), encoding="utf-8")
    return build(folder, False)


def main():
    args = argparse.ArgumentParser(description=__doc__, allow_abbrev=False,
                                   formatter_class=argparse.RawDescriptionHelpFormatter)
    args.add_argument("--clear-preview", action="store_true", required=True,
                      help="清空指定模拟器的预览和测试通知数据，授权预览版监听通知")
    args.add_argument("--wechat", action="store_true", help="切换到模拟微信通知，默认模拟支付宝")
    options = args.parse_args()

    def adb(*cmd):
        output = subprocess.check_output(["adb", "-s", SERIAL, *cmd], timeout=45, text=True).strip()
        if "Error:" in output:
            raise RuntimeError(output)
        return output

    if SERIAL != "emulator-5586" or adb("shell", "getprop", "ro.kernel.qemu") != "1":
        raise RuntimeError("只允许使用 emulator-5586 模拟器")
    user = str(int(adb("shell", "am", "get-current-user")))
    post = int(adb("shell", "getprop", "ro.build.version.sdk")) >= 33
    with tempfile.TemporaryDirectory() as tmp:
        folder = Path(tmp)
        preview = build_preview(folder, options.wechat)
        fixture = build_fixture(folder)
        for package, apk in ((FIXTURE, fixture), (PACKAGE, preview)):
            if "Success" not in adb("install", "--user", user, "-r", str(apk)):
                raise RuntimeError(f"{package} 安装失败")
            if adb("shell", "pm", "clear", "--user", user, package) != "Success":
                raise RuntimeError(f"{package} 清理失败")
            if post:
                adb("shell", "pm", "grant", "--user", user, package, "android.permission.POST_NOTIFICATIONS")
    adb("shell", "cmd", "notification", "allow_listener", LISTENER, user)
    print(adb("shell", "am", "start", "--user", user, "-W", "-n", COMPONENT))
    example = " --es title 微信支付 --es text 支付成功，支付金额：￥31.20" if options.wechat else ""
    print(f"发送虚构交易提醒：adb -s {SERIAL} shell am start -n {FIXTURE}/.PostActivity{example}")


if __name__ == "__main__":
    main()
