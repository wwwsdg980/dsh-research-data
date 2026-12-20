"""Candidate DICOM overlays are temporary local previews, never confirmed relations."""
from pathlib import Path
import shutil
import sys

import nibabel as nib
import numpy as np
import pydicom
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'tests'))
import dicom_stack
import ra_core
from cli import run
from dsh_dicom_fixture import write_series


def make_case(root, phase='动脉期', uid='1.2.3.4.5', uid_folder=False, shifted=False):
    parent = root / 'P001' / phase
    folder = parent / uid
    write_series(folder, "1", "CT", shifted=shifted)
    for path in folder.glob('*.dcm'):
        ds = pydicom.dcmread(path)
        ds.PatientID, ds.StudyDate = 'P001', '20240101'
        ds.save_as(path)
        if not uid_folder:
            path.rename(parent / path.name)
    source = next(folder.glob('*.nii.gz'))
    target = folder if uid_folder else parent
    proposal = target / (phase + '_瘤体.nii.gz')
    source.rename(proposal)
    return proposal


def scan(root, **rules):
    row, = run(dict(op='scan', root=str(root), layout=dict(caseLevel=1, **rules), reviewable=True))['cases']
    return row


def preview(root, series, proposal, **params):
    args = dict(op='preview', root=str(root), image=series['path'], stackKey=series['stackKey'],
                mask=proposal['path'], dicomKey=proposal['dicomKey'])
    return run({**args, **params})


def save_mask(path, data, affine):
    mask = nib.Nifti1Image(data, affine)
    mask.header.set_xyzt_units('mm')
    nib.save(mask, path)


@pytest.mark.parametrize('uid_folder', [False, True])
@pytest.mark.parametrize('streamed', [False, True])
def test_candidate_previews_are_independent_and_read_only(tmp_path, monkeypatch, uid_folder, streamed):
    source = make_case(tmp_path, uid_folder=uid_folder)
    obj = nib.load(source)
    data = np.asanyarray(obj.dataobj).copy()
    for z, name in [(0, '瘤周5mm'), (2, '瘤周10mm')]:
        sparse = np.zeros_like(data)
        sparse[:, :, z] = data[:, :, z]
        save_mask(source.with_name(f'动脉期_{name}.nii.gz'), sparse, obj.affine)
    if streamed:
        monkeypatch.setattr(ra_core, 'MAX_VOXELS', 12)
    files = {p: p.read_bytes() for p in source.parent.iterdir() if p.is_file()}
    row = scan(tmp_path)
    series, = [im for im in row['images'] if im['format'] == 'DICOM']
    candidates = [im for im in row['images'] if im.get('maskCandidate')]
    assert len(candidates) == 3 and not row['masks'] and 'reviewSource' not in row
    assert len({m['dicomKey'] for m in candidates}) == 3
    dicom_stack._STACKS.clear()
    seen = set()
    for candidate in candidates:
        assert candidate['candidateBasis'] == 'both' and candidate['candidateNonzero']
        assert bool(candidate.get('overLimit')) == streamed
        assert candidate['dicomImage'] == candidate['dicomFolderHint'] == series['path']
        assert not candidate['usable']
        assert not {'state', 'studyKey', 'manual', 'image', 'labels', 'nonzero'}.intersection(candidate)
        frame = preview(tmp_path, series, candidate)
        assert frame['overlay'] and frame['foreground'] and not frame['overlayIssue']
        seen.add(tuple(frame['markedIndices']))
    assert seen == {(0,), (2,), (0, 1, 2)}
    with pytest.raises(ValueError, match='已变化'):
        preview(tmp_path, series, candidates[0], dicomKey=candidates[1]['dicomKey'])
    assert scan(tmp_path) == row
    assert all(p.read_bytes() == data for p, data in files.items())
    source.write_bytes(source.read_bytes() + b'replaced')
    changed = next(im for im in candidates if im['path'].endswith(source.name))
    with pytest.raises(ValueError, match='已变化'):
        preview(tmp_path, series, changed)


def test_distance_qualified_word_preserves_scope_and_exact_match(tmp_path):
    names = ['瘤周', '瘤周2MM', '瘤周10mm', '瘤周7毫米', '瘤周2mm备注', '瘤周七', '非瘤周5mm', '其他']
    for i, phase in enumerate(('动脉期', '静脉期')):
        original = make_case(tmp_path, phase, uid=f'1.2.3.4.{i}')
        for name in names:
            shutil.copyfile(original, original.with_name(f'{phase}_{name}.nii.gz'))
    before = scan(tmp_path)
    assert not before['masks']
    candidates = [im for im in before['images'] if im.get('maskCandidate')]
    assert len(candidates) == 18 and all(im.get('dicomImage') for im in candidates)
    assert sum(im['candidateBasis'] == 'both' for im in candidates) == 10
    rule = dict(word='瘤周', role='mask', phase='arterial')
    scoped = scan(tmp_path, roleRules=[rule])
    assert len(scoped['masks']) == 4
    assert all(m['state'] == 'dicom' and m['phase'] == 'arterial' and m['roleConfirmed'] for m in scoped['masks'])
    assert sum(bool(im.get('dicomImage')) for im in scoped['images']) == 14
    exact, = scan(tmp_path, roleRules=[dict(rule, word='瘤周2mm')])['masks']
    assert exact['path'].endswith('瘤周2MM.nii.gz')
    assert len(scan(tmp_path, maskTokens=['瘤周'])['masks']) == 8
    assert len(scan(tmp_path, maskTokens=['瘤周10mm'])['masks']) == 2
    with pytest.raises(ValueError, match='冲突'):
        scan(tmp_path, roleRules=[rule, dict(rule, word='瘤周10mm', role='image')])
    assert scan(tmp_path) == before


@pytest.mark.parametrize('problem', [
    'phase', 'date', 'subject', 'modality', 'unknown', 'second_series', 'other_image', 'images_subdir',
    'empty', 'constant', 'fractional', 'multilabel', 'invalid', 'partial', 'gap', 'shift',
])
def test_ambiguous_unsupported_or_unsafe_candidate_has_no_grant(tmp_path, problem):
    source = make_case(tmp_path, shifted=problem == 'shift', uid_folder=problem == 'subject')
    folder = source.parent
    if problem in ('phase', 'date', 'subject', 'modality'):
        prefix = dict(phase='静脉期', date='20240103', subject='P002', modality='MR')[problem]
        source.rename(source.with_name(prefix + '_瘤体.nii.gz'))
    elif problem == 'second_series':
        other = folder / '1.2.3.4.9'
        write_series(other, '2', 'CT', shifted=False)
        for file in other.glob('*.dcm'):
            ds = pydicom.dcmread(file)
            ds.PatientID, ds.StudyDate = 'P001', '20240101'
            ds.save_as(folder / ('other' + file.name))
            file.unlink()
        (other / 'aligned_mask.nii.gz').unlink()
    elif problem == 'other_image':
        shutil.copyfile(source, folder / 'CT.nii.gz')
    elif problem == 'images_subdir':
        (folder / 'images').mkdir()
        shutil.copyfile(source, folder / 'images/CT.nii.gz')
    elif problem in ('empty', 'constant', 'fractional', 'multilabel'):
        original = nib.load(source)
        data = np.asanyarray(original.dataobj).copy().astype('float32')
        if problem in ('empty', 'constant'):
            data.fill(int(problem == 'constant'))
        else:
            data[0, 0, 0] = 0.5 if problem == 'fractional' else 2
        save_mask(source, data, original.affine)
    elif problem == 'invalid':
        source.write_bytes(source.read_bytes()[:-20])
    elif problem == 'gap':
        (folder / 'slice2.dcm').unlink()
    elif problem == 'partial':
        file = folder / 'slice1.dcm'
        file.write_bytes(file.read_bytes()[:-64])
    elif problem == 'unknown':
        source.rename(folder / '未知.nii.gz')
        # No role or binary signal: a continuous volume cannot be previewed as a candidate.
        data = np.arange(64 * 48 * 3, dtype='uint16').reshape(64, 48, 3)
        path = folder / '未知.nii.gz'
        save_mask(path, data, nib.load(path).affine)
    row = scan(tmp_path)
    assert not row['masks'] and not row.get('reviewSource')
    assert all(not im.get('dicomImage') and not im.get('dicomKey') for im in row['images'])
    if problem in ('shift', 'partial', 'gap'):
        candidate, = [im for im in row['images'] if im.get('maskCandidate')]
        assert candidate['dicomFolderHint'] and candidate['dicomReason']


def test_candidate_word_inside_subject_id_does_not_truncate_the_identifier():
    for suffix in ('01', '02'):
        subject = 'PT-lesion-' + suffix
        assert ra_core.filename_id(subject + '_CT') == subject
        assert ra_core.filename_id(subject + '_瘤周8mm') == subject


def test_sibling_phase_with_another_base_does_not_block_preview(tmp_path):
    source = make_case(tmp_path)
    source = source.rename(source.with_name('P001_瘤周8mm.nii.gz'))
    other = tmp_path / 'P001' / '静脉期'
    other.mkdir()
    shutil.copyfile(source, other / 'CT.nii.gz')
    row = scan(tmp_path)
    candidate, = [im for im in row['images'] if im.get('maskCandidate')]
    assert candidate['dicomImage'].startswith('P001/动脉期/')
    assert candidate['candidateBasis'] == 'both'
    confirmed, = scan(tmp_path, roleRules=[dict(word='瘤周', role='mask', phase='arterial')])['masks']
    assert confirmed['dicomImage'] == candidate['dicomImage']
