"""Exercise local layout discovery and declarative rules on fabricated data."""
import os
from pathlib import Path
import sys

import nibabel as nib
import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from cli import run
import scan as scanner


def put(root, rel, shift=0):
    target = root / rel
    target.parent.mkdir(parents=True, exist_ok=True)
    data = np.zeros((6, 4, 3), dtype=np.uint8)
    data[2:4, 1, 1] = 2
    affine = np.eye(4)
    affine[0, 3] = shift
    volume = nib.Nifti1Image(data, affine)
    volume.header.set_xyzt_units('mm')
    nib.save(volume, target)
    return rel


def call(root, op='scan', **opts):
    return run(dict(root=str(root), op=op, **opts))


def test_layout_only_lists_relative_paths_and_never_reads_pixels_or_rosters(tmp_path, monkeypatch):
    image = put(tmp_path, 'siteA/alpha/T2.nii.gz')
    (tmp_path / 'sample.dcm').write_bytes(b'not an actual DICOM file')
    (tmp_path / 'expected.csv').write_text('invalid format')
    (tmp_path / '._T2.nii').write_bytes(b'\x00\x05\x16\x07' + bytes(30))
    def forbidden(*args, **kwargs):
        pytest.fail('the layout probe must not read images, DICOM metadata or case tables')
    monkeypatch.setattr(scanner, 'load_volume', forbidden)
    monkeypatch.setattr(scanner, '_dicom', forbidden)
    monkeypatch.setattr('cli.read_roster', forbidden)
    result = call(tmp_path, 'layout', discover=True)
    assert result == call(tmp_path, 'layout')
    assert set(result) == {'files', 'blocked', 'layoutHash'}
    assert len(bytes.fromhex(result['layoutHash'])) == 32
    assert result['blocked'] == 0
    assert sorted(result['files'], key=lambda f: f['path']) == [
        {'path': 'sample.dcm', 'format': 'DICOM'}, {'path': image, 'format': 'NIfTI'}]


@pytest.mark.parametrize('change', ['add', 'remove', 'rename', 'size', 'mtime'])
def test_stale_layout_rejected_before_review(tmp_path, monkeypatch, change):
    image = tmp_path / put(tmp_path, 'alpha/T2.nii')
    digest = call(tmp_path, 'layout')['layoutHash']
    meta = image.stat()
    if change == 'add':
        put(tmp_path, 'alpha/T1.nii.gz')
    elif change == 'remove':
        image.unlink()
    elif change == 'rename':
        image.rename(tmp_path / 'alpha/T1.nii')
    elif change == 'size':
        image.write_bytes(image.read_bytes() + b'0')
        os.utime(image, ns=(meta.st_atime_ns, meta.st_mtime_ns))
    else:
        os.utime(image, ns=(meta.st_atime_ns, meta.st_mtime_ns + 5_000_000_000))
    monkeypatch.setattr(scanner, 'review_cases', lambda *args: pytest.fail('stale snapshot was reviewed'))
    with pytest.raises(ValueError, match='重新探查'):
        call(tmp_path, layout={'caseLevel': 1}, expectedLayoutHash=digest)


def test_explicit_level_preserves_site_class_case_and_visit_in_both_operations(tmp_path):
    paths = ['siteA/HGG/alpha', 'siteA/LGG/beta', 'siteB/HGG/alpha',
             'siteA/HGG/gamma/visit1', 'siteA/HGG/gamma/visit2']
    for parent in paths:
        put(tmp_path, parent + '/T2.nii.gz')
        put(tmp_path, parent + '/T2_mask.nii.gz')
    rules = dict(caseLevel=3, labelLevel=2, sequenceLevel=0, aliases={}, maskTokens=[])
    digest = call(tmp_path, 'layout')['layoutHash']
    result = call(tmp_path, layout=rules, required=['T2'], maskFor='T2', expectedLayoutHash=digest)
    assert [row['id'] for row in result['cases']] == sorted(paths)
    for row in result['cases']:
        assert not row['issues']
        roi, = row['masks']
        assert roi['image'] == row['id'] + '/T2.nii.gz'
        view = call(tmp_path, 'preview', layout=rules, image=roi['image'], mask=roi['path'])
        assert view['overlay'] and view['index'] == 1
    for a, b in [(0, 1), (0, 2), (3, 4)]:
        image, mask = paths[a] + '/T2.nii.gz', paths[b] + '/T2_mask.nii.gz'
        with pytest.raises(ValueError, match='分组'):
            call(tmp_path, 'preview', layout=rules, image=image, mask=mask)
        with pytest.raises(ValueError, match='人工对应'):
            call(tmp_path, layout=rules, choices={mask: image})
    assert call(tmp_path, 'layout')['layoutHash'] == digest


def test_sequence_folder_and_custom_mask_tokens_share_preview_logic(tmp_path):
    rules = dict(caseLevel=1, sequenceLevel=2, aliases={'dark': 'T2', 'light': 'T1'},
                 maskTokens=['Outline'])
    image = put(tmp_path, 'alpha/DARK/volume.nii')
    other = put(tmp_path, 'alpha/light/volume.nii')
    mask = put(tmp_path, 'alpha/DARK/volume.outLINE.nii.gz')
    case, = call(tmp_path, layout=rules, required=['T1','T2'], maskFor='T2')['cases']
    assert case['id'] == 'alpha' and not case['issues']
    roi, = case['masks']
    assert roi['image'] == image and roi['eligible'] == [image]
    assert call(tmp_path, 'preview', layout=rules, image=image, mask=mask)['overlay']
    with pytest.raises(ValueError, match='模态'):
        call(tmp_path, 'preview', layout=rules, image=other, mask=mask)
    put(tmp_path, 'alpha/DARK/T1.nii')
    with pytest.raises(ValueError, match='冲突'):
        call(tmp_path, layout=rules)


def test_flat_first_token_preserves_parent_and_supplemental_mask_terms(tmp_path):
    rules = dict(caseLevel=-1, aliases={'Dark': 'T2'}, maskTokens=['Contour'])
    image = put(tmp_path, 'siteA/images/Alpha_dark.nii')
    mask = put(tmp_path, 'siteA/CONTOUR/Alpha-Dark.nii')
    other = put(tmp_path, 'siteB/masks/Alpha Dark.nii')
    put(tmp_path, 'siteA/dark/Beta.DARK.nii')
    put(tmp_path, 'siteA/dark/Beta.DARK_mask.nii')
    rows = {c['id']: c for c in call(tmp_path, layout=rules)['cases']}
    assert set(rows) == {'siteA/Alpha', 'siteA/Beta', 'siteB/Alpha'}
    assert rows['siteA/Alpha']['masks'][0]['image'] == image
    assert rows['siteA/Beta']['masks'][0]['state'] == 'ok'
    assert call(tmp_path, 'preview', image=image, mask=mask, layout=rules)['overlay']
    with pytest.raises(ValueError, match='分组'):
        call(tmp_path, 'preview', image=image, mask=other, layout=rules)


def test_automatic_case_with_aliases_still_checks_physical_coordinates(tmp_path):
    rules = dict(caseLevel=0, aliases={'dark': 'T2'}, maskTokens=['outline'])
    image = put(tmp_path, 'P001/DARK.nii')
    mask = put(tmp_path, 'P001/dark_outline.nii', shift=7)
    case, = call(tmp_path, layout=rules)['cases']
    assert case['id'] == 'P001'
    assert case['masks'][0]['gridReason'] == 'coordinates'
    with pytest.raises(ValueError, match='网格'):
        call(tmp_path, 'preview', layout=rules, image=image, mask=mask)


def test_automatic_case_keeps_unknown_acquisitions_separate_after_mask_correction(tmp_path):
    rules = dict(caseLevel=0, labelLevel=0, sequenceLevel=0, maskTokens=['勾点'])
    # Identical names and grids in two acquisition directories are insufficient
    # evidence to pair one acquisition's mask with the other acquisition's image.
    images, masks = {}, {}
    for phase in ('采集甲', '采集乙'):
        images[phase] = put(tmp_path, f'P001/{phase}/image.nii.gz')
        masks[phase] = put(tmp_path, f'P001/{phase}/image_勾点.nii.gz')
    case, = call(tmp_path, layout=rules)['cases']
    assert case['id'] == 'P001' and len(case['masks']) == 2
    assert all(not i['modality'] for i in case['images'])
    for phase, path in masks.items():
        roi = next(m for m in case['masks'] if m['path'] == path)
        assert roi['state'] == 'ok' and roi['image'] == images[phase]
        assert roi['eligible'] == [images[phase]]
        assert call(tmp_path, 'preview', layout=rules, image=images[phase], mask=path)['overlay']
    with pytest.raises(ValueError, match='分组'):
        call(tmp_path, 'preview', layout=rules, image=images['采集乙'], mask=masks['采集甲'])
    with pytest.raises(ValueError, match='人工对应'):
        call(tmp_path, layout=rules, choices={masks['采集甲']: images['采集乙']})


@pytest.mark.parametrize(('image','mask'), [
    ('HGG/P001/T2.nii', 'HGG/P002/T2_mask.nii'),
    ('HGG/alpha/T2.nii', 'HGG/beta/T2_mask.nii'),
    ('HGG/Alpha_T2.nii', 'HGG/Beta_T2_mask.nii'),
    ('P001/000123_T2.nii', 'P001/000456_T2_mask.nii'),
    ('P001/P001_T2.nii', 'P001/P002_T2_mask.nii'),
])
def test_overbroad_case_level_cannot_authorize_a_cross_case_pair(tmp_path, image, mask):
    put(tmp_path, image)
    put(tmp_path, mask)
    with pytest.raises(ValueError):
        call(tmp_path, layout={'caseLevel': 1})
    with pytest.raises(ValueError):
        call(tmp_path, 'preview', layout={'caseLevel': 1}, image=image, mask=mask)


def test_dicom_does_not_use_custom_nifti_rules(tmp_path):
    folder = tmp_path / 'P001'
    folder.mkdir()
    (folder / '000123_T2.dcm').write_bytes(b'truncated header')
    assert call(tmp_path) == call(tmp_path, layout={'caseLevel': 4, 'sequenceLevel': 5})


@pytest.mark.parametrize('rules', [
    {'caseLevel': True}, {'caseLevel': -2}, {'labelLevel': 13}, {'sequenceLevel': -1},
    {'aliases': {'': 'T2'}}, {'aliases': {'T2': 'T1'}}, {'aliases': {'x': 'arbitrary'}},
    {'maskTokens': ['with_separator']}, {'maskTokens': ['T2']}, {'maskTokens': '../x'},
    {'aliases': {'outline': 'CT'}, 'maskTokens': ['OUTLINE']}, {'unknown': 3},
])
def test_reject_malformed_layout(tmp_path, rules):
    with pytest.raises(ValueError):
        call(tmp_path, layout=rules)
