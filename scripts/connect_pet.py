#!/usr/bin/env python3
"""Check or register the native messaging host for a built desktop pet."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import plistlib
import re
import subprocess
import tempfile


def replace_bytes(target, data, mode):
    target.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=target.parent, delete=False) as temp:
        name = Path(temp.name)
        try:
            temp.write(data)
            temp.flush()
            os.fchmod(temp.fileno(), mode)
        except BaseException:
            name.unlink(missing_ok=True)
            raise
    try:
        os.replace(name, target)
    finally:
        name.unlink(missing_ok=True)


def register(app, support, install):
    with (app / 'Contents/Info.plist').open('rb') as source:
        info = plistlib.load(source)
    identifier = info['LiveRecorderExtensionID']
    if info['CFBundleIdentifier'] != 'com.live-recorder.desktop-pet' or not re.fullmatch('[a-p]{32}', identifier):
        raise ValueError('这不是本平台构建的桌宠。')
    subprocess.run(['codesign', '--verify', '--deep', '--strict', str(app)], check=True)
    helper = support / 'Live Recording Pet/ChromeBridge'
    host = support / 'Google/Chrome/NativeMessagingHosts/com.live_recorder.desktop_pet.json'
    manifest = {
        'name': 'com.live_recorder.desktop_pet',
        'description': info['CFBundleDisplayName'],
        'path': str(helper), 'type': 'stdio',
        'allowed_origins': ['chrome-extension://' + identifier + '/'],
    }
    binary = (app / 'Contents/Helpers/ChromeBridge').read_bytes()
    if install:
        replace_bytes(helper, binary, 0o700)
        replace_bytes(host, (json.dumps(manifest, ensure_ascii=False, indent=2) + '\n').encode(), 0o600)
    registered = json.loads(host.read_text()) if host.is_file() else {}
    matches = all(registered.get(k) == manifest[k] for k in ('name', 'path', 'type', 'allowed_origins'))
    return matches and os.access(helper, os.X_OK) and hashlib.sha256(helper.read_bytes()).digest() == hashlib.sha256(binary).digest()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('app', type=Path, help='已构建或已安装的桌宠 .app')
    parser.add_argument('--install', action='store_true', help='注册当前 Mac 用户的桌宠连接')
    args = parser.parse_args()
    try:
        ok = register(args.app, Path.home() / 'Library/Application Support', args.install)
    except (OSError, ValueError, KeyError, subprocess.CalledProcessError) as error:
        parser.exit(1, f'桌宠连接检查失败：{error}\n')
    print('桌宠连接已配置' if ok else '桌宠连接尚未与此版本同步')
    raise SystemExit(0 if ok else 1)
