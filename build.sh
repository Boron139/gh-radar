#!/bin/bash
set -e
cd "$(dirname "$0")"

SDK=/home/user/tools/android-sdk
BT=$SDK/build-tools/34.0.0
AJ=$SDK/platforms/android-34/android.jar
KS="${KEYSTORE:-/home/user/.config/.android/debug.keystore}"
KSP="${KS_PASS:-android}"
ALIAS="${KS_ALIAS:-androiddebugkey}"

rm -rf build && mkdir -p build/gen build/classes build/dex

echo "== aapt2 compile =="
$BT/aapt2 compile --dir res -o build/resources.flata

echo "== aapt2 link =="
$BT/aapt2 link -o build/base.apk -I "$AJ" \
  --manifest AndroidManifest.xml -A assets \
  --java build/gen -R build/resources.flata --auto-add-overlay

echo "== javac =="
find src build/gen -name "*.java" > build/sources.txt
if ! /home/user/tools/jdk-17.0.21+9/bin/javac -source 11 -target 11 -encoding UTF-8 -classpath "$AJ" \
  -d build/classes @build/sources.txt > build/javac.log 2>&1; then
  grep -v "bootstrap class path" build/javac.log
  echo "!! javac 失败"
  exit 1
fi

echo "== d8 =="
find build/classes -name "*.class" > build/classes.txt
$BT/d8 --output build/dex --lib "$AJ" --min-api 21 @build/classes.txt

echo "== package =="
cp build/base.apk build/unsigned.apk
cd build && zip -q unsigned.apk dex/classes.dex && cd ..
python3 - <<'EOF'
import zipfile, shutil, os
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
$BT/zipalign -f 4 build/merged.apk build/aligned.apk
$BT/apksigner sign --ks "$KS" --ks-pass "pass:$KSP" --key-pass "pass:$KSP" \
  --ks-key-alias "$ALIAS" --out gh-radar.apk build/aligned.apk

$BT/apksigner verify --print-certs gh-radar.apk | head -4
ls -lh gh-radar.apk
