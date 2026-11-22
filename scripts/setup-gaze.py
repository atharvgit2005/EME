"""Install optional CPU inference runtime and checksum-pinned pretrained weights."""
from pathlib import Path
import hashlib,json,subprocess,sys,urllib.request,venv,zipfile
ROOT=Path(__file__).resolve().parents[1];runtime=ROOT/'.eme/gaze-runtime'
venv.EnvBuilder(with_pip=True).create(runtime)
python=runtime/('Scripts/python.exe' if sys.platform=='win32' else 'bin/python')
subprocess.run([str(python),'-m','pip','install','--timeout','120','-r',str(ROOT/'requirements/gaze.txt')],check=True)
manifest=json.loads((ROOT/'src/portrait/gaze-model.json').read_text());archive=runtime/'weights.zip'
if not archive.exists():urllib.request.urlretrieve(manifest['url'],archive)
if hashlib.sha256(archive.read_bytes()).hexdigest()!=manifest['sha256']:raise ValueError('GAZE_WEIGHT_CHECKSUM_MISMATCH')
with zipfile.ZipFile(archive) as z:
 for name in z.namelist():
  if not (runtime/name).resolve().is_relative_to(runtime.resolve()):raise ValueError('UNSAFE_ARCHIVE')
 z.extractall(runtime)
print('Optional gaze-preview inference runtime ready. No training performed.')
