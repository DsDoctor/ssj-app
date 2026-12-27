"""Exercise the actual Java HTTPS client against a disposable Python ledger on loopback."""
from pathlib import Path
import os
import subprocess
import sys
import tempfile
import threading

android = Path(__file__).resolve().parents[1]
sys.dont_write_bytecode = True
sys.path.insert(0, str(android.parent / "server"))
import ledger_server as app

jdk = Path(os.environ.get("JAVA_HOME", "/Applications/Android Studio.app/Contents/jbr/Contents/Home")) / "bin"
with tempfile.TemporaryDirectory() as temp:
    root = Path(temp)
    subprocess.run([jdk / "javac", "-encoding", "UTF-8", "-d", root,
                    android / "src/com/dsdoctor/ledger/PinnedServer.java",
                    android / "test/PinnedServerTest.java"], check=True)
    app.private_ip = lambda ip: ip == "127.0.0.1"
    app.PORT = 0
    app.init(root / "store", "127.0.0.1")
    store = app.Store(root / "store")
    with app.Server(store) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            subprocess.run([jdk / "java", "-cp", root, "com.dsdoctor.ledger.PinnedServerTest",
                            str(server.server_address[1])], input=store.new_code() + "\n", text=True, check=True, timeout=30)
        finally:
            server.shutdown()
            thread.join()
