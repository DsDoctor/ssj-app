#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
export JAVA_HOME="${JAVA_HOME:-/Applications/Android Studio.app/Contents/jbr/Contents/Home}"
export PATH="$JAVA_HOME/bin:$PATH"
sdk="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Library/Android/sdk}}"
bt="$sdk/build-tools/${BUILD_TOOLS_VERSION:-37.0.0}"
platform="$sdk/platforms/${ANDROID_PLATFORM:-android-37.0}/android.jar"
web="${WEB_DIR:-../web}"
output=../build/ledger.apk
app_id=com.dsdoctor.ledger
if [[ "${TEST_APP:-0}" == 1 ]]; then
  app_id="$app_id.preview"
  output=../build/ledger-preview.apk
fi
[[ -x "$bt/aapt2" && -f "$platform" && -x "$JAVA_HOME/bin/javac" ]] || {
  echo '请检查 JAVA_HOME、ANDROID_HOME、BUILD_TOOLS_VERSION 和 ANDROID_PLATFORM。' >&2
  exit 1
}
[[ -f "$web/index.html" ]] || { echo "找不到 $web/index.html" >&2; exit 1; }
work=$(mktemp -d "${TMPDIR:-/tmp}/ledger-build.XXXXXXXX")
trap 'rm -r "$work"' EXIT
mkdir -p "$work/classes" "$work/dex" ../build
python3 widget_icons.py ../web/assets/icons "$work/icons/drawable"
"$bt/aapt2" compile --dir "$work/icons" -o "$work/icons.zip"
"$bt/aapt2" compile --dir res -o "$work/res.zip"
"$bt/aapt2" link -I "$platform" -o "$work/base.apk" --manifest AndroidManifest.xml \
  --rename-manifest-package "$app_id" --java "$work/generated" -A "$web" "$work/res.zip" "$work/icons.zip"
javac --release 8 -Xlint:-options -encoding UTF-8 -classpath "$platform" -d "$work/classes" \
  "$work/generated"/com/dsdoctor/ledger/R.java src/com/dsdoctor/ledger/*.java
jar cf "$work/classes.jar" -C "$work/classes" .
"$bt/d8" --release --min-api 26 --lib "$platform" --output "$work/dex" "$work/classes.jar"
zip -qj "$work/base.apk" "$work"/dex/*.dex
"$bt/zipalign" -f 4 "$work/base.apk" "$work/aligned.apk"

# Keep the same signer for in-place app updates, and keep secrets out of the repository.
keys="$HOME/.local/share/com.dsdoctor.ledger"
ks="$keys/release.p12"
pass="$keys/release.pass"
(
  umask 077
  mkdir -p "$keys"
  chmod 700 "$keys"
  if [[ ! -e "$ks" && ! -e "$pass" ]]; then
    openssl rand -hex 32 > "$pass"
    keytool -genkeypair -alias ledger -storetype PKCS12 -keystore "$ks" \
      -storepass:file "$pass" -keyalg RSA -keysize 3072 -validity 36500 \
      -dname 'CN=Ledger, O=Personal'
  fi
  [[ -s "$ks" && -s "$pass" ]] || { echo "请还原 $keys 下的签名文件。" >&2; exit 1; }
)
"$bt/apksigner" -J-enable-native-access=ALL-UNNAMED sign --ks "$ks" --ks-key-alias ledger --ks-pass "file:$pass" \
   --v4-signing-enabled false --out "$work/ledger.apk" "$work/aligned.apk"
"$bt/apksigner" -J-enable-native-access=ALL-UNNAMED verify --verbose "$work/ledger.apk"
mv -f "$work/ledger.apk" "$output"
shasum -a 256 "$output"
