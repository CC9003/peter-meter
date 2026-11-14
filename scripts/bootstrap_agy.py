"""Download the unmodified official Windows CLI; verify Google's manifest SHA512.

No installer execution, PATH edits, sign-in, or global configuration changes.
Release manifest source matches https://antigravity.google/cli/install.ps1.
"""

import hashlib
import json
from pathlib import Path
import platform
import urllib.request


def main():
    if platform.system() != 'Windows':
        raise SystemExit('Use the official Antigravity CLI installation for your OS.')
    architecture = {'amd64': 'amd64', 'arm64': 'arm64'}.get(platform.machine().lower())
    if architecture is None:
        raise SystemExit('Unsupported Windows architecture')
    url = ('https://antigravity-cli-auto-updater-974169037036.us-central1.run.app'
           f'/manifests/windows_{architecture}.json')
    with urllib.request.urlopen(url, timeout=30) as response:
        manifest = json.load(response)
    if not manifest['url'].startswith('https://'):
        raise SystemExit('Manifest download URL is not HTTPS')
    target = Path(__file__).resolve().parent.parent / '.tools/agy.exe'
    target.parent.mkdir(exist_ok=True)
    with urllib.request.urlopen(manifest['url'], timeout=60) as response:
        data = response.read()
    digest = hashlib.sha512(data).hexdigest()
    if digest.lower() != manifest['sha512'].lower():
        raise SystemExit('SHA512 mismatch; refusing to write executable')
    target.write_bytes(data)
    receipt = {'version': manifest['version'], 'sha512': digest, 'manifestUrl': url}
    target.with_suffix('.receipt.json').write_text(json.dumps(receipt, indent=2)+'\n', encoding='utf-8')
    print(f'Verified official Antigravity CLI {manifest["version"]}: {target}')


if __name__ == '__main__':
    main()
