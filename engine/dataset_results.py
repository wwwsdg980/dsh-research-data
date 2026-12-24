"""Propose external masks without assigning them to any experiment."""
import numpy as np

from annotation_names import annotate
from dicom_overlay import bind_mask
from dicom_stack import recover_stack
from layout import Layout
from preflight import binary_fingerprint
from ra_core import check_grid, labels_of, load_volume, member, series_scope


def _check_one(root, item, rows, rules):
    rel = item['logical']
    proposal = dict(path=rel, originalPath=item['path'], source=item['source'],
                    candidates=[], labels=[], nonzero=0, state='pending')
    try:
        (cid, mod, _, _), subject = rules.describe(rel)
    except ValueError:
        return dict(proposal, state='unmatched', reason='无法按现有规则确定病例或访视。')
    row = rows.get(cid)
    if not row or cid == '未分组' or row.get('absent') or row.get('identityConflict') or row.get('sourceConflict'):
        return dict(proposal, state='unmatched', reason='没有唯一可核对的原始病例。')
    proposal.update(caseId=cid, modality=mod, phase=rules.phase(rel))
    try:
        vol, pixels = load_volume(member(root, rel))
        proposal.update(vol.metadata(), labels=labels_of(pixels), nonzero=int(np.count_nonzero(pixels)))
        annotate(proposal, vol)
        if not proposal['labels']:
            return dict(proposal, state='empty', reason='标注没有前景。')
        fingerprint = binary_fingerprint(pixels)
        del pixels
    except ValueError:
        return dict(proposal, state='invalid', reason='标注不可读取、超限或含非整数标签。')
    scope = rules.pair_scope(rel, cid)
    reason = '病例、模态、访视或期相不匹配。'
    for image in row['images']:
        if not image.get('usable') or (mod and image.get('modality') and mod != image['modality']):
            continue
        phase = proposal['phase']
        if phase == 'conflict' or (phase and image.get('phase') and image['phase'] != phase):
            continue
        target = image['path']
        grant = dict(image=target)
        if image['format'] == 'DICOM':
            if series_scope(rel) and series_scope(rel) != series_scope(target):
                continue
            stack = recover_stack(root, target, image['stackKey'])
            if not rules.dicom_compatible(rel, cid, stack.frames[0][1].study_date, row.get('patientId')):
                continue
            layer = dict(path=rel)
            bind_mask(root, stack, target, layer)
            if 'dicomKey' not in layer:
                reason = '与原始序列的物理空间不一致。'
                continue
            grant.update(dicomKey=layer['dicomKey'])
        else:
            if scope is None or rules.pair_scope(target, cid) != scope or rules.describe(target)[1] != subject:
                continue
            try:
                original, data = load_volume(member(root, target))
                check_grid(original, vol)
                if fingerprint and binary_fingerprint(data) == fingerprint:
                    reason = '与底图二值内容相同，需核实用途。'
                    continue
                del data
            except ValueError:
                reason = '与原始影像的物理空间不一致或无法验证。'
                continue
        proposal['candidates'].append(grant)
    if not proposal['candidates']:
        return dict(proposal, state='unmatched', reason=reason)
    return proposal


def inspect_results(root, arg):
    rules = Layout(arg.get('layout') or {})
    rows = {row['id']: row for row in arg['cases']}
    return [_check_one(root, item, rows, rules) for item in root.members.values()
            if item.get('status') == 'result']
