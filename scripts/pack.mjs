// Empaqueta la extensión en dist/web-mcp-bridge.zip (lista para Chrome Web Store / GitHub Releases).
// Usa zip en Unix y un fallback Python equivalente en Windows, donde zip.exe no suele estar instalado.
import { mkdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

mkdirSync('dist', { recursive: true });
const output = 'dist/web-mcp-bridge.zip';
const include = ['manifest.json', 'background', 'content_scripts', 'popup', 'editor', 'welcome', 'shared', 'icons'];
let res = process.platform === 'win32'
  ? { error: { code: 'ENOENT' } }
  : spawnSync('zip', ['-r', output, ...include, '-x', '*.DS_Store'], { stdio: 'inherit' });

if (res.error?.code === 'ENOENT') {
  const script = String.raw`import sys
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
out = Path(sys.argv[1])
with ZipFile(out, 'w', ZIP_DEFLATED) as archive:
    for item in sys.argv[2:]:
        path = Path(item)
        files = [path] if path.is_file() else path.rglob('*')
        for file in files:
            if file.is_file() and file.name != '.DS_Store' and '__pycache__' not in file.parts:
                archive.write(file, file.as_posix())
with ZipFile(out) as archive:
    bad = archive.testzip()
    if bad:
        raise SystemExit(f'ZIP integrity check failed: {bad}')
print(f'Packed {len(archive.namelist())} files into {out}')`;
  res = spawnSync(process.env.PYTHON || 'python', ['-c', script, output, ...include], { stdio: 'inherit' });
}

if (res.error) console.error(`Could not create extension archive: ${res.error.message}`);
process.exit(res.status ?? 1);
