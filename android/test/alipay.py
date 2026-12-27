"""Run python3 -B android/test/alipay.py using a desktop JDK, without adb. Optional layoutlib checks JSON retention."""
import os
from pathlib import Path
import shutil
import subprocess
import tempfile


def main():
    android = Path(__file__).resolve().parents[1]
    home = Path(os.environ.get("JAVA_HOME", "/Applications/Android Studio.app/Contents/jbr/Contents/Home"))
    javac = home / "bin/javac" if home.is_dir() else shutil.which("javac")
    java = home / "bin/java" if home.is_dir() else shutil.which("java")
    if not javac or not java:
        raise SystemExit("请通过 JAVA_HOME 指定 JDK 17 或更高版本")
    with tempfile.TemporaryDirectory() as output:
        subprocess.run([javac, "--release", "8", "-Xlint:-options", "-encoding", "UTF-8", "-d", output,
                        android / "src/com/dsdoctor/ledger/AlipayParser.java",
                        android / "src/com/dsdoctor/ledger/PaymentParser.java",
                        android / "src/com/dsdoctor/ledger/PaymentWindow.java",
                        android / "test/PaymentWindowTest.java",
                        android / "test/AlipayParserTest.java"], check=True)
        subprocess.run([java, "-cp", output, "com.dsdoctor.ledger.AlipayParserTest"], check=True)
        subprocess.run([java, "-cp", output, "com.dsdoctor.ledger.PaymentWindowTest"], check=True)
        layoutlib = Path(os.environ.get("LAYOUTLIB_JAR",
            "/Applications/Android Studio.app/Contents/plugins/design-tools/lib/layoutlib.jar"))
        if layoutlib.is_file():
            cls = os.pathsep.join([output, str(layoutlib)])
            subprocess.run([javac, "--release", "8", "-Xlint:-options", "-encoding", "UTF-8",
                            "-cp", cls, "-d", output, android / "src/com/dsdoctor/ledger/PaymentNotice.java",
                            android / "test/PaymentNoticeTest.java"], check=True)
            subprocess.run([java, "-cp", cls, "com.dsdoctor.ledger.PaymentNoticeTest"], check=True)
        else:
            print("SKIP PaymentNoticeTest (set LAYOUTLIB_JAR to Android Studio layoutlib.jar)")


if __name__ == "__main__":
    main()
