"""Directory-only discovery, placeholder handling and trial-only DICOM grants."""
import hashlib
from pathlib import Path
import sys

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'tests'))
from cli import run
import dicom_stack
from dsh_large_fixture import add_series, add_peer, named_mask, populate
import ra_core
from scan import _probe_rows


def local(root, progress=None, **extra):
    return run(dict(op='scan', root=str(root), localIdentity=True, recordEvidence=True,
                    progress=bool(progress), layout={'caseLevel': 1}, **extra), progress=progress)


def test_compact_weights_keep_formats_and_empty_bins_separate():
    files = [(f'case/ct/{n}.dcm', 'DICOM') for n in range(8_017)]
    empty = {p for p, _ in files[:6_000]}
    files.extend([('case/mr/first.ima', 'DICOM'), ('case/ct/mask.nii', 'NIfTI')])
    rows = list(_probe_rows(files, empty, True))
    assert [r.get('instances') for r in rows] == [6_000, 2_017, 1, None]
    assert rows[0]['zeroByte'] and not any(r.get('zeroByte') for r in rows[1:])
    assert sum(r.get('instances', 1) for r in rows) == len(files)
    assert len(list(_probe_rows(files, empty, False))) == len(files)


def test_probe_does_not_open_named_dicom_or_empty_files_and_stamps_each_entry(tmp_path, monkeypatch):
    directory = tmp_path / 'case'
    directory.mkdir()
    slice_file = directory / 'A.IMA'
    slice_file.write_bytes(bytes(132))
    (directory / 'B.dcm').write_bytes(bytes(200))
    zero = directory / 'blank.dcm'
    zero.touch()
    (directory / 'mask.nii.gz').touch()
    layout = dict(op='layout', root=str(tmp_path), compactDicom=True)
    with monkeypatch.context() as ctx:
        ctx.setattr(Path, 'open', lambda *a, **k: pytest.fail('opened a slice during discovery'))
        result = run(layout)
    assert sum(1 for r in result['files'] if r.get('zeroByte')) == 2
    zero.write_bytes(b'new' * 80)
    assert run(layout)['layoutHash'] != result['layoutHash']
    with pytest.raises(ValueError):
        local(tmp_path, expectedLayoutHash=result['layoutHash'])


def test_late_companions_consistent_in_scan_and_strong_index(tmp_path):
    folder = add_series(tmp_path, 7, 'aligned_mask.nii.gz')
    auxiliary = folder / 'renamed.dcm'
    payload = bytes.fromhex('0005160700020000') + bytes(16) + b'\x00\x01' + bytes(2048)
    auxiliary.write_bytes(payload)
    layout = run(dict(op='layout', root=str(tmp_path)))
    scan = local(tmp_path, expectedLayoutHash=layout['layoutHash'])
    assert scan['fileCount'] == 4 and scan['sidecars']['dicom'] == 1
    case, = scan['cases']
    assert case['sidecarCount'] == 1 and '_companions' not in case and not case.get('fileProblems')
    assert case['images'][0]['usable'] and case['masks'][0]['dicomImage']
    request = dict(op='sourceIndex', sources=[dict(root=str(tmp_path), id='s1', kind='initial')])
    index = run(request)
    assert index['evidence'][0]['layoutHash'] == scan['inventoryHash']
    item, = [i for i in index['files'] if i.get('sidecar')]
    assert item['sha256'] == hashlib.sha256(payload).hexdigest()
    assert run({**request, 'prior': index['files']}) == index


def test_pulse_counts_and_zero_file_cannot_make_a_complete_stack(tmp_path):
    populate(tmp_path, 27)
    events = []
    result = local(tmp_path, lambda done, total, **fields: events.append((done, total, fields)))
    assert (0, 4, dict(phase='checking', files=41, emptyFiles=29,
                       zeroOnlyGroups=1, partialZeroGroups=1)) in events
    assert events[-1][:2] == (4, 4)
    ok, other, partial, missing = result['cases']
    assert ok['images'][0]['usable'] and other['images'][0]['usable']
    image, = partial['images']
    assert image['unreadableMembers'] == 1 and image['previewable'] and not image['usable']
    assert not partial['masks'][0].get('dicomImage')
    assert not missing['images'] and not missing['masks']
    assert missing['fileProblems']['emptyDicom'] == 27


def test_numbered_trial_never_promotes_or_crosses_series_and_cold_preview_revalidates(tmp_path):
    folder = add_series(tmp_path, 1)
    add_series(tmp_path, 2, 'H5_12_mask.nii.gz')
    one, two = local(tmp_path)['cases']
    m, = one['masks']
    image, = one['images']
    assert m['dicomTrial'] == image['path'] and m['state'] == 'unmatched'
    assert not m.get('dicomImage') and not m.get('studyKey') and not m['eligible']
    assert all('_numbered' not in row['masks'][0] for row in (one, two))
    request = dict(op='preview', root=str(tmp_path), mask=m['path'], dicomKey=m['dicomKey'],
                   image=m['dicomTrial'], stackKey=image['stackKey'])
    dicom_stack._STACKS.clear()
    frame = run(request)
    assert frame['overlay'] and frame['png']
    foreign = two['images'][0]
    with pytest.raises(ValueError):
        run({**request, 'stackKey': foreign['stackKey'], 'image': foreign['path']})
    (folder / 'slice1.dcm').write_bytes(b'invalid')
    dicom_stack._STACKS.clear()
    with pytest.raises(ValueError):
        run(request)


@pytest.mark.parametrize('condition', [
    'one', 'different_code', 'patient_code', 'patient_prefix', 'same_patient', 'shifted',
    'wrong_study', 'date', 'unreadable', 'patient_conflict', 'plain_folder', 'no_local_identity'
])
def test_weak_or_contradictory_evidence_cannot_authorize_trial(tmp_path, condition):
    folder = add_series(tmp_path, 1)
    second = dict(different_code={'name': 'L6_2_mask.nii.gz'}, same_patient={'patient': 'SYNTHETIC-1'},
                  shifted={'shifted': True}, wrong_study={'study': '1.2.8.5.3'},
                  date={'name': 'H5_20230915_mask.nii.gz'}).get(condition, {})
    if condition != 'one':
        add_series(tmp_path, 2, **second)
    if condition in ('patient_code', 'patient_prefix'):
        add_series(tmp_path, 3, 'aligned_mask.nii.gz', patient='H5' if condition == 'patient_code' else 'H5_split_2')
    if condition == 'unreadable':
        (folder / 'damaged.dcm').write_bytes(b'not a dicom')
    if condition == 'patient_conflict':
        import pydicom
        file = folder / 'slice1.dcm'
        frame = pydicom.dcmread(file)
        frame.PatientID = 'DIFFERENT'
        frame.save_as(file, enforce_file_format=True)
    if condition == 'plain_folder':
        folder.parent.rename(tmp_path / 'P100')
    result = (run(dict(op='scan', root=str(tmp_path))) if condition == 'no_local_identity'
              else local(tmp_path))
    for row in result['cases']:
        for mask in row['masks']:
            assert not mask.get('dicomTrial') and '_numbered' not in mask
            if 'H5_' in mask['path']:
                assert not mask.get('dicomImage') and not mask.get('dicomKey')


def numbered(root, *codes):
    return run(dict(op='scan', root=str(root), recordEvidence=True, localIdentity=True,
                    layout=dict(caseLevel=1, roleRules=[dict(role='roi_code', word=word) for word in codes])))


def test_explicit_codes_read_large_labels_without_changing_normal_volume_budget(tmp_path, monkeypatch):
    add_series(tmp_path, 1)
    add_series(tmp_path, 2, 'Q7_3_mask.nii.gz')
    monkeypatch.setattr(ra_core, 'MAX_VOXELS', 99)
    confirmed, untouched = numbered(tmp_path, 'H5')['cases']
    m, = confirmed['masks']
    assert m['state'] == 'dicom' and m['streamChecked'] and m['labels'] == [1]
    assert m['nonzero'] == 172 and m['annotationName'] == 'H5_split_2_1'
    assert m['nameSource'] == 'roi_code' and not m.get('overLimit')
    assert not any(i['code'] in ('unmatched_mask', 'volume_limit') for i in confirmed['issues'])
    other, = untouched['masks']
    assert other['state'] == 'limit' and not other.get('roiCode') and not other.get('dicomImage')


def test_separate_dates_allow_only_series_local_review_never_a_pair(tmp_path, monkeypatch):
    folder = add_series(tmp_path, 1)
    add_peer(folder)
    monkeypatch.setattr(ra_core, 'MAX_VOXELS', 100)
    row, = numbered(tmp_path, 'H5', 'Q7')['cases']
    assert len(row['images']) == 2 and all(i['studyDateConflict'] for i in row['images'])
    assert all(not i['usable'] and 'studyKey' not in i for i in row['images'])
    for image, layer in zip(row['images'], row['masks']):
        assert layer['dicomTrial'] == image['path'] and layer['studyDateConflict']
        assert not layer.get('dicomImage') and not layer.get('studyKey')
        assert layer['state'] == 'unmatched' and layer['streamChecked'] and layer['nonzero'] == 172
        assert layer['labels'] == [1] and layer['roiCode']
        view = run(dict(op='preview', root=str(tmp_path), image=image['path'], stackKey=image['stackKey'],
                        mask=layer['path'], dicomKey=layer['dicomKey']))
        assert view['overlay'] and len(view['markedIndices']) == 3


@pytest.mark.parametrize('condition', ['shifted', 'damaged', 'empty', 'conflict', 'blank', 'fractional', 'cropped'])
def test_explicit_numbering_is_not_an_override_for_content_or_geometry(tmp_path, monkeypatch, condition):
    import nibabel as nib
    import numpy as np
    folder = add_series(tmp_path, 1, shifted=condition == 'shifted')
    add_peer(folder)
    path = next(folder.glob('*.nii.gz'))
    if condition == 'damaged':
        path.write_bytes(path.read_bytes()[:-20])
    if condition == 'empty':
        (folder / 'slice4.dcm').touch()
    if condition == 'conflict':
        add_series(tmp_path, 2, 'other_mask.nii.gz', patient='H5')
    if condition in ('blank', 'fractional', 'cropped'):
        volume = nib.load(path)
        pixels = np.asarray(volume.dataobj, dtype=np.float32).copy()
        if condition == 'cropped':
            pixels = pixels[:-1]
        else:
            pixels *= 0 if condition == 'blank' else .5
        modified = nib.Nifti1Image(pixels, volume.affine)
        modified.header.set_xyzt_units('mm')
        nib.save(modified, path)
    monkeypatch.setattr(ra_core, 'MAX_VOXELS', 60)
    row = numbered(tmp_path, 'H5', 'Q7')['cases'][0]
    bad, good = row['masks']
    assert not bad.get('dicomImage') and not bad.get('dicomTrial') and not bad.get('dicomKey')
    assert good.get('dicomTrial') and 'dicomImage' not in good
    if condition in ('damaged', 'fractional'):
        assert bad['state'] == 'invalid'
    if condition == 'blank':
        assert bad['state'] == 'empty'


def test_label_table_retains_only_measured_nonzero_values_and_names_are_local(tmp_path):
    folder = add_series(tmp_path, 9, 'liver_mask.nii.gz')
    named_mask(folder / 'liver_mask.nii.gz', folder / 'organs_mask.nii.gz')
    liver, organs = local(tmp_path)['cases'][0]['masks']
    assert liver['nameSource'] == 'filename' and liver['annotationName'] == 'liver_mask'
    assert liver['labels'] == [1] and 'labelNames' not in liver
    assert organs['labelNames'] == [dict(value=1, name='spleen'), dict(value=6, name='liver')]
    assert organs['labels'] == [1, 6] and organs['state'] == 'dicom'
    assert 'liver' not in str([r for r in organs['labelNames'] if r['value'] == 1])


@pytest.mark.parametrize('body', [
    b'<Label Key="1">liver</Label><Label Key="1">other</Label>',
    b'<Label Key="6">../outside</Label>', b'<Label Key="1">bad\x00name</Label>',
    b'<Label Key="6">"' + b'a' * 257 * 1024 + b'</Label>', b'<!DOCTYPE x><Label Key="1">x</Label>',
    b'<Label Key="untrusted">any</Label>', b'<Label Key="6">broken'
], ids=['duplicate', 'path', 'nul', 'oversized', 'doctype', 'not_numeric', 'malformed'])
def test_bad_label_extension_is_ignored_without_granting_or_losing_layers(tmp_path, body):
    folder = add_series(tmp_path, 2, 'liver_mask.nii.gz')
    xml = b'<CaretExtension><VolumeInformation><LabelTable>' + body + b'</LabelTable></VolumeInformation></CaretExtension>'
    named_mask(folder / 'liver_mask.nii.gz', folder / 'organs_mask.nii.gz', xml)
    layer = local(tmp_path)['cases'][0]['masks'][1]
    assert 'labelNames' not in layer and layer['labels'] == [1, 6] and layer['dicomImage']
