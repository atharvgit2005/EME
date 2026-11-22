#!/usr/bin/env python3
"""Usage: portrait-runtime/python bin/eme-captions.py PROJECT PLAN OUTPUT RESOURCES"""
import sys,json
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'src'/'captions'))
from engine import render
project,plan,output,resources=sys.argv[1:]
print(json.dumps(render(json.loads(Path(project).read_text()),json.loads(Path(plan).read_text()),output,json.loads(Path(resources).read_text()))))
