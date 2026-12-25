"""Read-only trial overlays for repeated, numbered ROI export conventions.

An ordinal-looking filename alone is never a patient link or a research pair.
Only explicit ROI-code corrections can resolve a name, never a conflicting study.
"""
from collections import defaultdict
from pathlib import PurePosixPath
import re

from dicom_overlay import bind_mask, bind_partial
from ra_core import MODALITIES, series_scope


# A short class/ordinal, followed by one ROI index or a chain of split
# indices. Exclude free text, dates, general compound IDs and bare patient IDs.
_NUMBERED = re.compile(
    r'([a-z]\d{1,2})_(?:\d{1,3}|split_\d{1,3}(?:_\d{1,3})*)_(?:mask|roi|seg)\.nii(?:\.gz)?',
    re.I | re.ASCII)


def ordinal_code(rel):
    """Return a possible ROI code only for a complete numbered Mask basename."""
    match = _NUMBERED.fullmatch(PurePosixPath(rel).name)
    return match[1].casefold() if match and match[1].upper() not in MODALITIES else ''


def check_numbered_layer(root, mask, series, stack, patient, rules, cid):
    """Collect local evidence only. No viewer grant until batch corroboration."""
    partial = series.get('partialPreview', False)
    if (not stack or not patient or not (series.get('usable') or series.get('isolatedPreview') or partial)
            or not series.get('studyUidKey')
            or mask.get('maskCandidate') or mask.get('state') in ('invalid', 'empty')
            or mask.get('modality') or rules.pending):
        return
    code = ordinal_code(mask['path'])
    if not code:
        return
    confirmed = rules.role(mask['path']) == 'roi_code'
    if partial and (not confirmed or not mask.get('roiCode') or mask.get('overLimit')
                    or not mask.get('nonzero') or not mask.get('labels')):
        return
    # Require both UIDs from the actual header at their respective folder
    # boundaries, a unique local series, and the usual dated-visit checks.
    folder = series_scope(mask['path'])
    first = stack.frames[0][1]
    study = first.context[1]
    if (not folder or folder.name != stack.uid or not study or
            folder.parent.name.split('_', 1)[0] != study or
            not rules.dicom_compatible((folder / 'mask.nii').as_posix(), cid, first.study_date, patient)):
        return
    probe = {'path': mask['path']}
    if partial:
        bind_partial(root, stack, probe)
    else:
        bind_mask(root, stack, series['path'], probe)
    mask.update({k: probe[k] for k in ('spacing', 'shape', 'unit') if k in probe})
    mask['_numbered'] = dict(code=code, study=series['studyUidKey'], image=series['path'],
                             key=probe.get('dicomKey'), reason=probe.get('dicomReason'),
                             confirmed=confirmed, studyKey=series.get('studyKey'),
                             partial=probe.get('partialReview'))


def _identity(text):
    return re.sub(r'[- ._]+', '_', text.strip().casefold())


def finish_numbered_layers(cases, previous=None):
    """Do not accept a token that names a real patient, even in another case."""
    patients, studies = defaultdict(set), defaultdict(set)
    ids = set()
    for case in cases:
        ids.update(_identity(part) for part in case['id'].split('/'))
        patient = _identity(case.get('patientId', ''))
        if patient:
            ids.add(patient)
        for layer in case['masks']:
            # Incomplete series cannot corroborate an unconfirmed convention.
            evidence = layer.get('_numbered')
            if patient and evidence and evidence['key'] and not evidence['partial']:
                code, study = evidence['code'], evidence['study']
                patients[code].add(patient)
                studies[code].add(study)
    for case in cases:
        for layer in case['masks']:
            candidate = layer.pop('_numbered', None)
            if not candidate:
                continue
            code, image, key = candidate['code'], candidate['image'], candidate['key']
            confirmed, study_key, partial = candidate['confirmed'], candidate['studyKey'], candidate['partial']
            stem = PurePosixPath(layer['path']).name.casefold().split('.')[0].rsplit('_', 1)[0]
            parts = stem.split('_')
            if not case.get('patientId'):
                continue
            if any('_'.join(parts[:end]) in ids for end in range(1, len(parts) + 1)):
                if confirmed:
                    layer['dicomReason'] = '标注编号与已有病例标识重合，请核实归属。'
                continue
            if previous is not None:
                # A one-case NIfTI recheck cannot infer a cohort convention.
                # Retain only prior grants, bound to the exact mask and stack.
                if not key or previous.get(layer['path']) != key:
                    continue
            elif not confirmed and (len(patients[code]) < 2 or len(studies[code]) < 2):
                continue
            layer['dicomFolderHint'] = image
            if not key:
                layer['dicomReason'] = candidate['reason'] or '无法核实标注空间。'
                continue
            layer['dicomKey'] = key
            if confirmed and study_key and not partial:
                # Explicit vocabulary never settles a conflicting date. A
                # verified pair also requires an actual foreground below.
                layer.update(dicomImage=image, studyKey=study_key)
                if not layer.get('overLimit'):
                    layer['state'] = 'dicom'
                case['issues'][:] = [i for i in case['issues']
                                     if i.get('file') != layer['path'] or i['code'] != 'unmatched_mask']
                continue
            # Resolving a name cannot resolve dates or restore absent CT planes.
            layer['dicomTrial'] = image
            if not study_key:
                layer['studyDateConflict'] = True
            if partial:
                layer['partialReview'] = partial
                dates = '同一检查号下的序列日期不同。' if not study_key else ''
                layer['dicomReason'] = (f"序列不完整。标注共 {partial['total']} 层有前景，"
                                        f"其中 {partial['visible']} 层可在原图核对。{dates}未计入配对。")
            elif not study_key:
                layer['dicomReason'] = '本序列空间核对通过，但同一检查号下的序列日期不同。仅供查看，未计入配对。'
            else:
                layer['dicomReason'] = '多个病例重复使用此类编号，空间核对通过。请核对标注归属，未计入配对。'
            for issue in case['issues']:
                if issue.get('file') == layer['path'] and issue['code'] == 'unmatched_mask':
                    issue['message'] = layer['dicomReason']
