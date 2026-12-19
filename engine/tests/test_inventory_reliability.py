"""Synthetic reproductions of the independent inventory review, with positive controls."""
from pathlib import Path
import shutil
import sys

import nibabel as nib
import numpy as np
import pydicom
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "tests"))
from cli import run
from dsh_dicom_fixture import write_series


def request(root, op='scan', **options):
    return run(dict(root=str(root), op=op, reviewable=True, **options))


def put(root, name, data=None):
    path = root / name
    path.parent.mkdir(exist_ok=True, parents=True)
    if data is None:
        data = np.arange(60, dtype=np.int16).reshape(5, 4, 3)
    vol = nib.Nifti1Image(data, np.eye(4))
    vol.header.set_xyzt_units('mm')
    nib.save(vol, path)
    return name


def blocked(root, image, mask, layout):
    rows = request(root, layout=layout)['cases']
    assert not any(r.get('reviewSource') for r in rows)
    roi, = [m for row in rows for m in row['masks']]
    assert roi['state'] == 'unmatched' and not roi['eligible'] and not roi['image']
    with pytest.raises(ValueError, match="人工对应"):
        request(root, layout=layout, choices={mask: image})
    with pytest.raises(ValueError):
        request(root, "preview", layout=layout, image=image, mask=mask)
    return rows


@pytest.mark.parametrize("layout", [None, {"caseLevel": -1}])
@pytest.mark.parametrize("first,second", [("PT-001", "PT-002"), ("Q_902", "Q_903"), ("site-A-91", "site-B-91")])
def test_full_ids_not_first_tokens(tmp_path, layout, first, second):
    image = put(tmp_path, first + "_T2.nii.gz")
    mask = put(tmp_path, second + "_T2_mask.nii.gz")
    rows = blocked(tmp_path, image, mask, layout)
    assert [r['id'] for r in rows] == [first, second]
    good = put(tmp_path, first + "_T2_mask.nii.gz")
    first_row = request(tmp_path, layout=layout)['cases'][0]
    assert first_row['masks'][0]['state'] == 'ok'
    assert request(tmp_path, "preview", layout=layout, image=image, mask=good)['overlay']


@pytest.mark.parametrize('layout', [None, {'caseLevel': 1}])
@pytest.mark.parametrize('left,right', [
    ('P001_preop_T2', 'P001_postop_T2'), ('T2_术前', 'T2_术后'),
    ('T2_PT-003', 'T2_PT-004'), ('T2_visit1', 'T2_visit2'),
    ('preop/T2', 'postop/T2'), ('P001_20250102_T2', 'P001_20241212_T2'),
    ('T2_2025-01-02', 'T2_2025-03-09'), ('T2_ses-01', 'T2'),
])
def test_all_pairing_paths_respect_identity_and_visit(tmp_path, layout, left, right):
    image = put(tmp_path, f"P001/{left}.nii")
    mask = put(tmp_path, f"P001/{right}_mask.nii")
    blocked(tmp_path, image, mask, layout)


def test_manual_review_in_one_visit_cannot_select_another(tmp_path):
    image = put(tmp_path, 'P001/P001_preop_20250203_T2_a.nii')
    other = put(tmp_path, 'P001/P001_preop_20250203_T2_b.nii')
    away = put(tmp_path, 'P001/P001_postop_20250303_T2.nii')
    mask = put(tmp_path, 'P001/P001_preop_20250203_T2_mask.nii')
    layout = {'caseLevel': 1}
    row, = request(tmp_path, layout=layout)['cases']
    assert row['reviewSource']['candidates'] == {mask: [image, other]}
    args = dict(snapshot=row['reviewSource'], layout=layout, required=[], maskFor='')
    with pytest.raises(ValueError, match="候选"):
        request(tmp_path, 'reviewPreview', **args, image=away, mask=mask)
    with pytest.raises(ValueError, match="候选"):
        request(tmp_path, 'review', **args, choices={mask: away})
    assert request(tmp_path, 'reviewPreview', **args, image=other, mask=mask)['overlay']
    chosen = request(tmp_path, 'review', **args, choices={mask: other})
    assert chosen['masks'][0]['manual'] and chosen['masks'][0]['state'] == 'ok'


def modify(path, **changes):
    ds = pydicom.dcmread(path)
    for key, value in changes.items():
        if value is None:
            del ds[key]
        else:
            setattr(ds, key, value)
    ds.save_as(path)


@pytest.mark.parametrize('pixels', [True, False])
def test_unrelated_dicom_never_upgrades_nifti_study(tmp_path, pixels):
    folder = tmp_path / 'P001'
    for phase in ('arterial', 'venous'):
        put(folder, f'CT_{phase}.nii')
        put(folder, f'CT_{phase}_mask.nii')
    before, = request(tmp_path, layout={'caseLevel': 1})['cases']
    source = tmp_path / '1.2.3.4.5'
    write_series(source, "1", "plain", shifted=False)
    for f in source.glob("*.dcm"):
        if not pixels:
            modify(f, PixelData=None)
        f.rename(folder / f.name)
    (source / "aligned_mask.nii.gz").unlink()
    row, = request(tmp_path, layout={'caseLevel': 1})['cases']
    assert row['images'][-1]['usable'] is pixels
    assert row['images'][:-1] == before['images']
    assert row['masks'] == before['masks']
    assert all(m['state'] == 'ok' and 'studyKey' not in m for m in row['masks'])
    assert all('studyKey' not in i for i in row['images'][:-1])


@pytest.mark.parametrize('kind,high', [('float32', 1), ('uint8', 255), ('uint8', 1), ('uint8', 0), ('float32', None)])
def test_auxiliary_is_not_an_image_just_because_it_is_readable(tmp_path, kind, high):
    data = np.arange(60, dtype=kind).reshape(5, 4, 3)
    if high is not None:
        data = (data % 2) * high
    image = put(tmp_path, 'P012/venous/aux.nii', data)
    mask = put(tmp_path, 'P012/venous/mask.nii')
    layout = {'caseLevel': 1}
    row, = blocked(tmp_path, image, mask, layout)
    im, = row['images']
    assert im['headerReadable'] and not im['usable'] and im['roleUnknown']
    if high is not None:
        assert im['candidateLabels'] == ([high] if high else [])
        assert im['candidateNonzero'] == (30 if high else 0)
    else:
        assert not im.get('maskCandidate')
    if high:
        rules = dict(layout, roleRules=[dict(word='aux', role='image', phase='venous')])
        confirmed, = request(tmp_path, layout=rules)['cases']
        assert confirmed['images'][0]['usable'] and confirmed['masks'][0]['state'] == 'ok'
        assert request(tmp_path, 'preview', layout=rules, image=image, mask=mask)['overlay']
        assert request(tmp_path, layout=layout)['cases'] == [row]
    elif high == 0:
        confirmed = dict(layout, roleRules=[dict(word='aux', role='image')])
        empty, = blocked(tmp_path, image, mask, confirmed)
        assert not empty['images'][0]['usable'] and empty['images'][0]['emptyImage']


@pytest.mark.parametrize('patient', ['', 'LOCAL-ONLY'])
def test_copied_series_has_stable_opaque_keys_even_without_patient_id(tmp_path, patient):
    folder = tmp_path / 'train/A10/1.2.34.5'
    write_series(folder, '1', 'CT arterial', shifted=False)
    for f in folder.glob('*.dcm'):
        modify(f, PatientID=patient)
    shutil.copytree(folder, tmp_path / 'validation/B20' / folder.name)
    a, b = request(tmp_path, layout={'caseLevel': 2, 'splitLevel': 1})['cases']
    assert a['subjectKey'] != b['subjectKey']
    assert bool(a.get('patientKey')) == bool(patient) and patient not in (a.get('patientKey'), b.get('patientKey'))
    for key in ('studyUidKey', 'seriesKey'):
        value = a['images'][0][key]
        assert len(bytes.fromhex(value)) == 32 and value == b['images'][0][key]
    assert not a['issues'] and not b['issues']


@pytest.mark.parametrize('layout', [{'splitLevel': 1}, {'splitLevel': 1, 'caseLevel': 2}])
@pytest.mark.parametrize('a,b,same', [('a01/preop', 'a01/postop', True), ('a01/visit1', 'a02/visit1', False)])
def test_visit_does_not_define_split_identity(tmp_path, layout, a, b, same):
    put(tmp_path, f'train/{a}/T2.nii')
    put(tmp_path, f'val/{b}/T2.nii')
    train, val = request(tmp_path, layout=layout)['cases']
    assert (train['subjectKey'] == val['subjectKey']) is same


@pytest.mark.parametrize('problem', ['phase', 'gap', 'missing', 'number', 'valid'])
def test_dicom_slice_evidence_controls_usability_not_browsing(tmp_path, problem):
    folder = tmp_path / 'P010/arterial/1.2.3.4.5'
    write_series(folder, '1', 'CT arterial', shifted=False)
    if problem == 'phase':
        modify(folder / 'slice2.dcm', SeriesDescription='CT venous')
    elif problem == 'gap':
        modify(folder / 'slice1.dcm', ImagePositionPatient=[12, -36, 47.5])
    elif problem == 'missing':
        (folder / 'slice2.dcm').unlink()
    elif problem == 'number':
        modify(folder / 'slice3.dcm', SeriesNumber='2')
    else:
        for f in folder.glob('*.dcm'):
            modify(f, SliceThickness=3.5)  # overlapping slices may have a different centre spacing
    row, = request(tmp_path, layout={'caseLevel': 1})['cases']
    image, = row['images']
    mask, = row['masks']
    assert image['previewable']
    assert request(tmp_path, 'preview', image=image['path'], stackKey=image['stackKey'])['png']
    assert image['usable'] is (problem == 'valid')
    assert bool(mask.get('dicomImage')) is (problem == 'valid')
    assert bool(row['issues']) is (problem != 'valid')
    if problem == 'phase':
        assert image['phaseConflict']
    if problem in ('gap', 'missing'):
        assert '缺层' in image['previewIssue']


def test_same_study_uid_with_conflicting_dates_does_not_prove_same_exam(tmp_path):
    for i, phase in enumerate(('arterial', 'venous')):
        folder = tmp_path / 'P006' / phase / f'1.2.3.4.{i}'
        write_series(folder, '1', phase, shifted=False)
        for path in folder.glob('*.dcm'):
            modify(path, StudyDate=f'2025031{i}')
    row, = request(tmp_path, layout={'caseLevel': 1})['cases']
    assert all(not im['usable'] and 'studyKey' not in im for im in row['images'])
    assert all('dicomImage' not in m for m in row['masks'])
    assert any('日期' in issue['message'] for issue in row['issues'])


@pytest.mark.parametrize('subject,visit,name,allowed', [
    ('P001', '20241201', 'P001_20241201', False),
    ('P001', '2024-12-01', 'aligned', False),
    ('P001', '20240101', 'P001_20240101', True),
    ('20241201', '', '20241201', True),
    ('20241201', '20240101', '20241201_20240101', True),
    ('20241201', '20241202', '20241201', False),
])
def test_dicom_date_checks_include_directories_but_not_patient_ids(tmp_path, subject, visit, name, allowed):
    folder = tmp_path / subject / visit
    source = tmp_path / '1.2.3.4.7'
    write_series(source, '1', 'CT', shifted=False)
    folder.mkdir(parents=True)
    for path in source.glob('*.dcm'):
        modify(path, PatientID=subject, StudyDate='20240101')
        path.rename(folder / path.name)
    (source / 'aligned_mask.nii.gz').rename(folder / f'{name}_mask.nii.gz')
    row, = request(tmp_path, layout={'caseLevel': 1})['cases']
    assert bool(row['masks'][0].get('dicomImage')) is allowed


@pytest.mark.parametrize('name,allowed', [('P006_20241230', True), ('P006_20250101', False), ('P007', False)])
def test_dicom_fallback_respects_mask_identity_and_dates(tmp_path, name, allowed):
    folder = tmp_path / 'P006' / '1.2.3.4.7'
    write_series(folder, '1', 'CT', shifted=False)
    for path in folder.glob('*.dcm'):
        modify(path, PatientID='P006', StudyDate='20241230')
    (folder / 'aligned_mask.nii.gz').rename(folder / f'{name}_mask.nii.gz')
    row, = request(tmp_path, layout={'caseLevel': 1})['cases']
    assert bool(row['masks'][0].get('dicomImage')) is allowed
    if allowed:
        for path in folder.glob('*.dcm'):
            modify(path, PatientID='P009')
        conflict, = request(tmp_path, layout={'caseLevel': 1})['cases']
        assert 'dicomImage' not in conflict['masks'][0]


def test_scoped_role_and_phase_rules_are_reversible(tmp_path):
    for case in ('P004', 'P008'):
        for scope in ('A', 'B', 'C'):
            put(tmp_path, f'{case}/{scope}/CT.nii')
            if scope != 'A':
                put(tmp_path, f'{case}/{scope}/瘤体.nii')
    auto = request(tmp_path, layout={'maskTokens': ['瘤体']})['cases']
    assert len(auto) == 2
    for row in auto:
        for mask in row['masks']:
            assert mask['eligible'] == [mask['path'].replace('瘤体', 'CT')]
    layout = dict(caseLevel=1, sequenceLevel=2, phaseRules=[
        dict(level=2, folder=folder, phase=phase)
        for folder, phase in zip('ABC', ('plain', 'arterial', 'venous'))])
    before = request(tmp_path, layout=layout)['cases']
    assert all(sum(bool(im.get('maskCandidate')) for im in row['images']) == 2 for row in before)
    rules = dict(layout, roleRules=[dict(word='瘤体', phase='arterial', role='mask')])
    for row in request(tmp_path, layout=rules)['cases']:
        assert {im['phase'] for im in row['images'] if im['usable']} == {'plain', 'arterial', 'venous'}
        assert all('studyKey' not in im for im in row['images'])
        pending, = [im for im in row['images'] if im.get('maskCandidate')]
        assert pending['phase'] == 'venous'
        selected, = row['masks']
        assert selected['state'] == 'ok' and selected['roleConfirmed'] and selected['phase'] == 'arterial'
        assert request(tmp_path, 'preview', layout=rules, image=selected['image'], mask=selected['path'])['overlay']
    only = dict(layout, roleRules=[dict(rules['roleRules'][0], level=1, folder='P004')])
    a, b = request(tmp_path, layout=only)['cases']
    assert len(a['masks']) == 1 and not b['masks']
    assert request(tmp_path, layout=layout)['cases'] == before


@pytest.mark.parametrize("rule", [
    dict(roleRules=[dict(word='瘤体', role='mask', phase='arterial')]),
    dict(roleRules=[dict(word='瘤体', role=role) for role in ('mask', 'image')]),
    dict(roleRules=[dict(word='瘤体', role='mask', folder='venous')]),
    dict(roleRules=[dict(word='瘤体', role='mask', level=2, folder='Venous')]),
    dict(phaseRules=[dict(level=1, folder='P009', phase='arterial')]),
    dict(phaseRules=[dict(level=2, folder='venous', phase='arterial')]),
])
def test_corrections_cannot_widen_unmatched_or_conflicting_rules(tmp_path, rule):
    put(tmp_path, 'P009/venous/瘤体.nii')
    with pytest.raises(ValueError):
        request(tmp_path, layout=dict(caseLevel=1, **rule))
