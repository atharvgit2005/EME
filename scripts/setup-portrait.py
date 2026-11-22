"""Install the optional local CPU body analyzer. No training or GPU required."""
from pathlib import Path
import argparse, hashlib, os, subprocess, sys, urllib.request, venv

MODEL_URL = 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task'
MODEL_SHA = '5134a3aad27a58b93da0088d431f366da362b44e3ccfbe3462b3827a839011b1'

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--runtime', type=Path, default=Path(__file__).resolve().parents[1] / '.eme/portrait-runtime')
    args = parser.parse_args()
    runtime = args.runtime.resolve()
    venv.EnvBuilder(with_pip=True).create(runtime)
    python = runtime / ('Scripts/python.exe' if os.name == 'nt' else 'bin/python')
    subprocess.run([str(python), '-m', 'pip', 'install', '-r', str(Path(__file__).resolve().parents[1] / 'requirements/portrait.txt')], check=True)
    model = runtime / 'pose_landmarker_full.task'
    if not model.exists() or hashlib.sha256(model.read_bytes()).hexdigest() != MODEL_SHA:
        temporary = model.with_suffix('.download')
        urllib.request.urlretrieve(MODEL_URL, temporary)
        if hashlib.sha256(temporary.read_bytes()).hexdigest() != MODEL_SHA:
            temporary.unlink()
            raise RuntimeError('Pose model checksum mismatch')
        temporary.replace(model)
    face = runtime / 'face_landmarker.task'
    face_sha = '64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff'
    if not face.exists() or hashlib.sha256(face.read_bytes()).hexdigest() != face_sha:
        temp = face.with_suffix('.download')
        urllib.request.urlretrieve('https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task', temp)
        if hashlib.sha256(temp.read_bytes()).hexdigest() != face_sha:
            temp.unlink(); raise RuntimeError('Face model checksum mismatch')
        temp.replace(face)
    print('Portrait runtime ready:', runtime)
