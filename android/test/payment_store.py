"""Run SQLite and sync policy tests via temporary DEX on emulator-5586, without installing an APK."""
from pathlib import Path
import os
import subprocess
import tempfile

android = Path(__file__).resolve().parents[1]
src = android / 'src/com/dsdoctor/ledger'
jdk = Path(os.getenv('JAVA_HOME') or '/Applications/Android Studio.app/Contents/jbr/Contents/Home')
sdk = Path(os.getenv('ANDROID_HOME') or Path.home() / 'Library/Android/sdk')
api = sdk / 'platforms' / os.getenv('ANDROID_PLATFORM','android-37.0') / 'android.jar'
d8 = sdk / 'build-tools' / os.getenv('BUILD_TOOLS_VERSION','37.0.0') / 'd8'
env = dict(os.environ, JAVA_HOME=str(jdk), PATH=str(jdk / 'bin') + ':' + os.environ['PATH'])

def adb(*cmd):
    return subprocess.check_output(['adb','-s','emulator-5586', *cmd], text=True, timeout=30).strip()

if adb('shell','getprop','ro.kernel.qemu') != '1':
    raise RuntimeError('Emulator required')
with tempfile.TemporaryDirectory() as work:
    subprocess.run(['javac','--release','8','-Xlint:-options','-encoding','UTF-8','-classpath', api,
                    '-d', work, src / 'LedgerStore.java', src / 'DeltaQueue.java',
                    src / 'SyncPolicy.java', android / 'test/PaymentStoreProbe.java',
                    android / 'test/DeltaQueueProbe.java', android / 'test/SyncPolicyTest.java'], env=env,check=True)
    subprocess.run([d8,'--min-api','26','--lib',api,'--output',work,
                    *Path(work).rglob('*.class')],env=env,check=True)
    remote=adb('shell','mktemp','-d','/data/local/tmp/payment_test.XXXXXXXX')
    if not remote.startswith('/data/local/tmp/payment_test.') or '/' in remote[16:]:
        raise RuntimeError('Unexpected test folder')
    try:
        dex=remote+'/classes.dex'
        adb('push',str(Path(work)/'classes.dex'),dex)
        adb('shell','chmod','444',dex)
        for probe in ('PaymentStoreProbe','DeltaQueueProbe','SyncPolicyTest'):
            print(adb('shell','CLASSPATH='+dex,'app_process','/system/bin',
                      'com.dsdoctor.ledger.'+probe,remote))
    finally:
        adb('shell','rm','-r',remote)
