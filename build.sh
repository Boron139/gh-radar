#!/bin/bash
# 一键构建脚本（无 Gradle，直接调用 Android SDK 命令行工具）
# 依赖：Android SDK（build-tools 34.0.0 + platforms/android-34）、JDK 11+、python3、zip
# 用法：./build.sh
set -e
cd "$(dirname "$0")"

# ---------- 可覆盖的环境变量 ----------
SDK="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/tools/android-sdk}}"
BT="${BUILD_TOOLS:-$SDK/build-tools/34.0.0}"
AJ="${ANDROID_JAR:-$SDK/platforms/android-34/android.jar}"
JAVA_HOME="${JAVA_HOME:-}"
JAVAC="${JAVAC:-${JAVA_HOME:+$JAVA_HOME/bin/}javac}"
KS="${KEYSTORE:-$HOME/.android/debug.keystore}"
KS_PASS="${KS_PASS:-android}"
KS_ALIAS="${KS_ALIAS:-androiddebugkey}"
OUT="${OUT:-gh-radar.apk}"

for f in "$BT/aapt2" "$BT/d8" "$BT/zipalign" "$BT/apksigner" "$AJ"; do
  [ -e "$f" ] || { echo "缺少文件: $f"; echo "请设置 ANDROID_HOME 指向 Android SDK 根目录"; exit 1; }
done
command -v "$JAVAC" >/dev/null || { echo "找不到 javac，请安装 JDK 11+ 或设置 JAVA_HOME"; exit 1; }

# 首次构建如果没有调试签名，自动生成一个
if [ ! -f "$KS" ]; then
  echo "== 生成调试签名 =="
  mkdir -p "$(dirname "$KS")"
  keytool -genkeypair -keystore "$KS" -storepass "$KS_PASS" -keypass "$KS_PASS" \
    -alias "$KS_ALIAS" -keyalg RSA -keysize 2048 -validity 10000 \
    -dname "CN=Android Debug,O=Android,C=US" >/dev/null 2>&1
fi

rm -rf build && mkdir -p build/gen build/classes build/dex

echo "== aapt2 compile =="
"$BT/aapt2" compile --dir res -o build/resources.flata

echo "== aapt2 link =="
"$BT/aapt2" link -o build/base.apk -I "$AJ" \
  --manifest AndroidManifest.xml -A assets \
  --java build/gen -R build/resources.flata --auto-add-overlay

echo "== javac =="
find src build/gen -name "*.java" > build/sources.txt
if ! "$JAVAC" -source 11 -target 11 -encoding UTF-8 -classpath "$AJ" \
  -d build/classes @build/sources.txt > build/javac.log 2>&1; then
  grep -v "bootstrap class path" build/javac.log
  echo "!! javac 失败"
  exit 1
fi

echo "== d8 =="
find build/classes -name "*.class" > build/classes.txt
"$BT/d8" --output build/dex --lib "$AJ" --min-api 21 @build/classes.txt

echo "== package =="
cp build/base.apk build/unsigned.apk
python3 - <<'EOF'
import zipfile, os
src = 'build/unsigned.apk'
dst = 'build/merged.apk'
zin = zipfile.ZipFile(src, 'r')
zout = zipfile.ZipFile(dst, 'w', zipfile.ZIP_DEFLATED)
for item in zin.infolist():
    if item.filename.startswith('dex/'):
        continue
    zout.writestr(item, zin.read(item.filename))
with open('build/dex/classes.dex', 'rb') as f:
    zout.writestr('classes.dex', f.read())
zout.close(); zin.close()
os.remove(src)
print('merged ok', os.path.getsize(dst))
EOF

echo "== zipalign / sign =="
"$BT/zipalign" -f 4 build/merged.apk build/aligned.apk
"$BT/apksigner" sign --ks "$KS" --ks-pass "pass:$KS_PASS" --key-pass "pass:$KS_PASS" \
  --ks-key-alias "$KS_ALIAS" --out "$OUT" build/aligned.apk

"$BT/apksigner" verify --print-certs "$OUT" | head -4
ls -lh "$OUT"
