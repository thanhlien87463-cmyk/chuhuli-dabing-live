#!/bin/zsh
set -euo pipefail

sources="${0:A:h}"
extension_dir="${sources:h}/Chrome 扩展"
guide="${sources:h}/打开方式.html"
build_dir="$1"
product=$(/usr/bin/plutil -extract name raw "$extension_dir/manifest.json")
version=$(/usr/bin/plutil -extract version raw "$extension_dir/manifest.json")
app="$build_dir/$product.app"
mkdir -p "$build_dir"
identity="$build_dir/RecorderIdentity.swift"
extension_id=$(/usr/bin/python3 - "$extension_dir" "$identity" "$product" <<'PY_ID'
from hashlib import sha256
from pathlib import Path
import json
import sys

folder, target, name = sys.argv[1:]
digest = sha256(bytes(Path(folder).resolve())).hexdigest()[:32]
identifier = digest.translate(str.maketrans('0123456789abcdef', 'abcdefghijklmnop'))
print(identifier)
Path(target).write_text('enum RecorderIdentity {\n    static let name = ' +
    json.dumps(name, ensure_ascii=False) + '\n    static let extensionID = "' + identifier + '"\n}\n')
PY_ID
)
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources" "$app/Contents/Helpers"
mkdir -p "$build_dir/Pet.iconset"

swiftc -O -parse-as-library -module-cache-path "$build_dir/modules" \
  "$sources/RecorderPet.swift" "$sources/PetArtwork.swift" "$sources/PetStatus.swift" "$identity" \
  -o "$app/Contents/MacOS/RecorderPet"
swiftc -O -parse-as-library -module-cache-path "$build_dir/modules" \
  "$sources/ChromeBridge.swift" "$sources/PetStatus.swift" "$identity" \
  -o "$app/Contents/Helpers/ChromeBridge"

/usr/bin/python3 - "$app/Contents/Info.plist" "$guide" "$product" "$version" "$extension_id" <<'PY'
import plistlib
import sys

with open(sys.argv[1], 'wb') as output:
    plistlib.dump({
        'CFBundleName': sys.argv[3],
        'CFBundleDisplayName': sys.argv[3],
        'CFBundleIdentifier': 'com.live-recorder.desktop-pet',
        'CFBundleExecutable': 'RecorderPet',
        'CFBundlePackageType': 'APPL',
        'CFBundleShortVersionString': sys.argv[4],
        'CFBundleVersion': '3',
        'CFBundleURLTypes': [{
            'CFBundleURLName': 'com.live-recorder.desktop-pet.studio',
            'CFBundleURLSchemes': ['liverecorderpet'],
            'CFBundleTypeRole': 'Viewer',
        }],
        'CFBundleIconFile': 'Pet.icns',
        'LSMinimumSystemVersion': '13.0',
        'LSUIElement': True,
        'NSHighResolutionCapable': True,
        'LiveRecorderGuidePath': sys.argv[2],
        'LiveRecorderExtensionID': sys.argv[5],
    }, output)
PY

for pixels in 16 32 128 256 512; do
  base="$build_dir/Pet.iconset/icon_${pixels}x${pixels}"
  "$app/Contents/MacOS/RecorderPet" --make-icon "$pixels" "$base.png"
  "$app/Contents/MacOS/RecorderPet" --make-icon "$((pixels * 2))" "${base}@2x.png"
done

/usr/bin/python3 - "$build_dir/Pet.iconset" "$app/Contents/Resources/Pet.icns" <<'PY'
import struct
import sys
from pathlib import Path

source, destination = map(Path, sys.argv[1:])
types = {
    'icp4': '16x16', 'icp5': '32x32', 'icp6': '32x32@2x',
    'ic07': '128x128', 'ic08': '256x256', 'ic09': '512x512', 'ic10': '512x512@2x',
}
chunks = []
for file_type, dimension in types.items():
    png = (source / ('icon_' + dimension + '.png')).read_bytes()
    chunks.append(file_type.encode('ascii') + struct.pack('>I', len(png) + 8) + png)
data = b''.join(chunks)
destination.write_bytes(b'icns' + struct.pack('>I', len(data) + 8) + data)
PY
codesign --force --sign - "$app/Contents/Helpers/ChromeBridge"
codesign --force --sign - "$app"
codesign --verify --deep --strict "$app"
