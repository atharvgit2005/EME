"""Editable cinematic captions, with either screen or measured surface coordinates.

This v3 adapter leaves the frozen v2 renderer unchanged. Plans contain partial
style patches and stable word IDs; wording and approved cue timing are immutable.
Surface placement requires a source-bound track and a user-selected reference
quad. It is not automatic object discovery, occlusion recovery or a 3D solve.
"""
from copy import deepcopy
from pathlib import Path
import hashlib
import json
import subprocess

import cv2
import numpy as np
from PIL import Image

import kinetic
from kinetic import need, sha
from surface_track import project_points, validate_binding

STYLE_KEYS = (kinetic.KEYS - {'emphasis'}) | {'emphasis_word_ids'}


def word_table(cue):
    return [{'id': f"{cue['id']}:w{i}", 'text': word}
            for i, word in enumerate(cue['text'].split())]


def v2_design(cue):
    design = deepcopy(cue['style'])
    ids = [word['id'] for word in word_table(cue)]
    emphasis = design.pop('emphasis_word_ids')
    need(isinstance(emphasis, list) and all(isinstance(i, str) for i in emphasis), 'word IDs required')
    need(len(emphasis) == len(set(emphasis)) and all(i in ids for i in emphasis), 'unknown/duplicate word IDs')
    design['emphasis'] = [ids.index(i) for i in emphasis]
    return design


def apply_plan(project, plan):
    """Return a new project. Validate complete resulting states, not only patches."""
    need(isinstance(plan, dict) and set(plan) == {'schema_version', 'project_id', 'decision', 'operations', 'reason'}, 'plan fields')
    need(plan['schema_version'] == 'eme.caption-plan.v3' and plan['project_id'] == project['id'], 'project binding')
    need(plan['decision'] in {'edit', 'preserve', 'needs_input', 'requires_tool'}, 'decision')
    need(isinstance(plan['reason'], str) and bool(plan['reason'].strip()), 'reason')
    ops = plan['operations']
    need(isinstance(ops, list) and bool(ops) == (plan['decision'] == 'edit'), 'decision/operations')
    result = deepcopy(project)
    cues = {c['id']: c for c in result['cues']}
    need(len(cues) == len(result['cues']), 'duplicate cue IDs')
    seen = set()
    for op in ops:
        need(isinstance(op, dict) and op.get('cue_id') in cues, 'unknown cue')
        key = (op['cue_id'], op.get('op'))
        need(key not in seen, 'duplicate operation'); seen.add(key)
        cue = cues[op['cue_id']]
        need(not cue.get('protected'), 'protected cue')
        if op.get('op') == 'patch_style':
            need(set(op) == {'op', 'cue_id', 'set'}, 'style operation fields')
            patch = op['set']
            need(isinstance(patch, dict) and bool(patch) and set(patch) <= STYLE_KEYS, 'style patch fields')
            cue['style'].update(deepcopy(patch))
        elif op.get('op') == 'set_attachment':
            need(set(op) == {'op', 'cue_id', 'attachment'}, 'attachment operation fields')
            cue['attachment'] = deepcopy(op['attachment'])
        else:
            raise ValueError('unsupported operation')
    validate_state(result)
    return result


def validate_state(project):
    need(project.get('schema_version') == 'eme.caption-project.v3', 'project schema')
    need(len({c['id'] for c in project['cues']}) == len(project['cues']), 'duplicate cue IDs')
    for cue in project['cues']:
        need(isinstance(cue['text'], str) and bool(cue['text'].strip()), 'approved copy required')
        need(cue['kind'] in {'title', 'speech'}, 'cue kind')
        need(type(cue['start_frame']) == type(cue['end_frame']) == int and
             0 <= cue['start_frame'] < cue['end_frame'] <= project['frames'], 'cue timing')
        need(set(cue['style']) == STYLE_KEYS, 'complete initial style')
        design = v2_design(cue)
        # Validation of an existing protected cue is not permission to edit it.
        unprotected = dict(cue, protected=False)
        kinetic.validate(dict(project, cues=[unprotected]), {
            'schema_version': 'eme.caption-plan.v2', 'project_id': project['id'],
            'decision': 'edit', 'reason': 'Validate resulting style.',
            'operations': [{'op': 'compose_cue', 'cue_id': cue['id'], 'design': design}]})
        need(not design['occlusion'], 'v3 requires a separately implemented foreground-matte compositor')
        attachment = cue['attachment']
        need(isinstance(attachment, dict), 'attachment object')
        if attachment.get('mode') == 'screen':
            need(set(attachment) == {'mode'}, 'screen attachment fields')
        elif attachment.get('mode') == 'surface':
            need(set(attachment) == {'mode', 'track_id', 'reference_quad', 'lost_policy'}, 'surface attachment fields')
            need(attachment['track_id'] in project.get('tracks', {}), 'missing source-bound track')
            need(attachment['lost_policy'] in {'reject', 'hide'}, 'explicit lost policy required')
            need(cue['kind'] != 'speech' or attachment['lost_policy'] == 'reject', 'speech must not disappear on track loss')
            quad = np.float32(attachment['reference_quad'])
            need(quad.shape == (4, 2) and np.isfinite(quad).all() and cv2.isContourConvex(quad) and
                 abs(cv2.contourArea(quad)) > 16, 'convex reference quad')
            need((quad >= 0).all() and (quad[:, 0] < project['width']).all() and
                 (quad[:, 1] < project['height']).all(), 'reference quad bounds')
        else:
            raise ValueError('unknown attachment mode')


def load_tracks(project, source):
    tracks = {}
    active = {c['attachment']['track_id'] for c in project['cues'] if c['attachment']['mode'] == 'surface'}
    for tid in active:
        descriptor = project['tracks'][tid]
        need(sha(descriptor['path']) == descriptor['sha256'], 'track file changed')
        doc = json.loads(Path(descriptor['path']).read_text())
        need(doc['id'] == tid, 'track ID binding')
        validate_binding(doc, source, project['width'], project['height'], project['frames'], project['fps'])
        tracks[tid] = doc
    for cue in project['cues']:
        attachment = cue['attachment']
        if attachment['mode'] != 'surface': continue
        doc = tracks[attachment['track_id']]
        # The title must lie within measured reference support, not elsewhere in
        # the frame where a planar extrapolation may describe a different depth.
        support = np.float32(doc['reference_polygon'])
        need(all(cv2.pointPolygonTest(support, tuple(map(float, p)), False) >= 0
                 for p in attachment['reference_quad']), 'caption outside reference support')
        if attachment['lost_policy'] == 'reject':
            need(all(r['observed'] for r in doc['records'][cue['start_frame']:cue['end_frame']]), 'track loss within cue')
    return tracks


def render(project, plan, output, fonts):
    state = apply_plan(project, plan)
    source = Path(state['source']['path'])
    need(sha(source) == state['source']['sha256'], 'source changed')
    cap = cv2.VideoCapture(str(source))
    w, h, n = (int(cap.get(k)) for k in [cv2.CAP_PROP_FRAME_WIDTH, cv2.CAP_PROP_FRAME_HEIGHT, cv2.CAP_PROP_FRAME_COUNT])
    fps = cap.get(cv2.CAP_PROP_FPS)
    need((w, h, n) == (state['width'], state['height'], state['frames']) and abs(fps-state['fps']) < 1e-5, 'source geometry/timing')
    tracks = load_tracks(state, source)
    designs = {c['id']: v2_design(c) for c in state['cues']}
    plates = {c['id']: kinetic.prepare(c, designs[c['id']], w, fonts) for c in state['cues']}
    output = Path(output); output.mkdir(parents=True, exist_ok=False)
    enc = subprocess.Popen(['ffmpeg', '-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24',
        '-s', f'{w}x{h}', '-r', str(fps), '-i', '-', '-i', str(source), '-map', '0:v:0',
        '-map', '1:a?', '-c:v', 'libx264', '-crf', '18', '-preset', 'veryfast', '-pix_fmt',
        'yuv420p', '-c:a', 'copy', '-movflags', '+faststart', str(output/'render.mp4')], stdin=subprocess.PIPE)
    records = []
    try:
        for i in range(n):
            ok, bgr = cap.read(); need(ok, 'incomplete source decode')
            rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
            base = Image.fromarray(rgb).convert('RGBA'); active = []
            for cue in state['cues']:
                if not cue['start_frame'] <= i < cue['end_frame']: continue
                cid = cue['id']; d = designs[cid]; a = cue['attachment']
                age = i-cue['start_frame']; length = cue['end_frame']-cue['start_frame']
                if a['mode'] == 'surface':
                    record = tracks[a['track_id']]['records'][i]
                    if not record['observed']:
                        need(a['lost_policy'] == 'hide', 'track loss')
                        active.append({'cue': cid, 'hidden': True, 'reason': record['reason']}); continue
                word_plates = plates[cid]; plate = Image.new('RGBA', word_plates[0].size)
                for j, word in enumerate(word_plates):
                    alpha = max(0, min(1, (age-j*d['stagger_frames']+1)/4)) if d['stagger_frames'] else 1
                    q = word.copy(); q.putalpha(q.getchannel('A').point(lambda v: round(v*alpha)))
                    plate = Image.alpha_composite(plate, q)
                raw_size = plate.size
                plate, dx, dy = kinetic.transform(plate, d, age, length)
                if a['mode'] == 'screen':
                    layer = Image.new('RGBA', (w, h))
                    layer.alpha_composite(plate, (round(d['center'][0]*w-plate.width/2+dx), round(d['center'][1]*h-plate.height/2+dy)))
                    need(np.asarray(layer.getchannel('A')).sum() >= np.asarray(plate.getchannel('A')).sum()*.995, 'caption clipped at canvas edge')
                    info = {'mode': 'screen'}
                else:
                    # Fixed local canvas retains authored motion inside the
                    # surface instead of canceling it by fitting each frame.
                    pw, ph = raw_size; local = Image.new('RGBA', (pw+56, ph+56))
                    local.alpha_composite(plate, (round((local.width-plate.width)/2+dx), round((local.height-plate.height)/2+dy)))
                    need(np.asarray(local.getchannel('A')).sum() >= np.asarray(plate.getchannel('A')).sum()*.995, 'local caption clipped')
                    corners = np.float32([[0,0],[local.width-1,0],[local.width-1,local.height-1],[0,local.height-1]])
                    local_to_reference = cv2.getPerspectiveTransform(corners, np.float32(a['reference_quad']))
                    matrix = np.float64(record['homography']) @ local_to_reference
                    quad = project_points(corners, matrix)
                    need((quad[:,0] >= 0).all() and (quad[:,0] < w).all() and (quad[:,1] >= 0).all() and (quad[:,1] < h).all(), 'attached caption outside canvas')
                    layer = Image.fromarray(cv2.warpPerspective(np.asarray(local), matrix, (w,h), flags=cv2.INTER_CUBIC))
                    info = {'mode': 'surface', 'projected_quad': quad.tolist(), 'track_observed': True}
                need(layer.getbbox() is not None, 'empty caption')
                base = Image.alpha_composite(base, layer)
                active.append(dict(info, cue=cid, hidden=False, bbox=layer.getbbox()))
            out = np.asarray(base.convert('RGB')); enc.stdin.write(out.tobytes())
            records.append({'frame': i, 'active': active, 'unchanged_before_encoding': bool(np.array_equal(out,rgb))})
            if i % 10 == 0 or i == n-1: base.convert('RGB').save(output/f'frame-{i:04d}.jpg', quality=94)
        enc.stdin.close(); need(enc.wait(timeout=60) == 0, 'encoding failure')
    except BaseException:
        enc.kill(); enc.wait(); raise
    finally:
        cap.release()
    frames = json.loads(subprocess.check_output(['ffprobe','-v','error','-select_streams','v:0','-show_frames',
        '-show_entries','frame=best_effort_timestamp_time','-of','json',str(output/'render.mp4')]))['frames']
    pts = [float(f['best_effort_timestamp_time']) for f in frames]
    need(len(pts) == n and max(abs(t-j/fps) for j,t in enumerate(pts)) < 1e-5, 'output timing mismatch')
    subprocess.run(['ffmpeg','-v','error','-i',str(output/'render.mp4'),'-f','null','-'],check=True,timeout=60)
    def audio(path):
        streams=json.loads(subprocess.check_output(['ffprobe','-v','error','-select_streams','a',
            '-show_entries','stream=index','-of','json',str(path)]))['streams']
        return [hashlib.sha256(subprocess.check_output(['ffmpeg','-v','error','-i',str(path),'-map',f'0:{s["index"]}',
            '-c','copy','-f','data','-'])).hexdigest() for s in streams]
    need(audio(source) == audio(output/'render.mp4'), 'audio changed')
    report = {'passed': True, 'frames': n, 'output_pts_checked': True, 'audio_packets_unchanged': True,
        'source_framing_unchanged': True, 'source_sha256': sha(source), 'render_sha256': sha(output/'render.mp4'),
        'visual_review': 'pending', 'automatic_surface_discovery': False, 'camera_solve': False}
    for name, value in [('project.json',project),('plan.json',plan),('result-state.json',state),('frames.json',records),('validation.json',report)]:
        (output/name).write_text(json.dumps(value,indent=2))
    return report
