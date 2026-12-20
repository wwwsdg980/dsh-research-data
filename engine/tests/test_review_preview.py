"""Pending overlays are local, read-only and restricted to the scanned candidates."""
import json
from pathlib import Path
import sys

import nibabel as nib
import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from cli import run
import preview


def put(root, name, *, shape=(5, 6, 3), shift=0, empty=False):
    path = root / name
    path.parent.mkdir(parents=True, exist_ok=True)
    data = np.zeros(shape, dtype=np.uint8)
    if not empty:
        data[1:3, 2, 1] = 2
    affine = np.eye(4)
    affine[0, 3] = shift
    volume = nib.Nifti1Image(data, affine)
    volume.header.set_xyzt_units('mm')
    nib.save(volume, path)
    return name


def scan(root, layout=None):
    return run(dict(op='scan', root=str(root), required=['T2'], maskFor='T2',
                    layout=layout, reviewable=True))['cases']


def pending(root, case, mask, image, layout=None):
    request = dict(op='reviewPreview', root=str(root), required=['T2'], maskFor='T2',
                   snapshot=case['reviewSource'], image=image, mask=mask, layout=layout)
    return json.loads(json.dumps(request))


def test_candidate_reads_only_selected_pixels_and_changes_nothing(tmp_path, monkeypatch):
    layout = {'caseLevel': 1, 'aliases': {'dark': 'T2'}, 'maskTokens': ['轮廓']}
    first, second = [put(tmp_path, f'P006/dark_{v}.nii.gz') for v in ('a', 'b')]
    mask = put(tmp_path, 'P006/dark_轮廓.nii.gz')
    case, = scan(tmp_path, layout)
    request = pending(tmp_path, case, mask, first, layout)
    original = json.dumps(request)
    files = {p: p.read_bytes() for p in tmp_path.rglob('*.gz')}
    decoded = []
    load = preview.load_volume

    def observe(path):
        decoded.append(path.relative_to(tmp_path).as_posix())
        return load(path)

    monkeypatch.setattr(preview, 'load_volume', observe)
    result = run(request)
    assert decoded == [first, mask]
    assert result['overlay'] and result['index'] == 1
    assert result == preview.preview(tmp_path, first, mask, layout=layout)
    assert run(dict(request, image=second, index=0))['index'] == 0
    assert json.dumps(request) == original
    assert scan(tmp_path, layout) == [case]
    assert case['masks'][0]['state'] == 'ambiguous' and not case['masks'][0]['image']
    saved = run(dict(request, op='review', choices={mask: second}))
    assert saved['masks'][0]['manual'] and saved['masks'][0]['image'] == second
    assert run(dict(request, op='review', choices={}))['masks'] == case['masks']
    assert {p: p.read_bytes() for p in tmp_path.rglob('*.gz')} == files


@pytest.mark.parametrize(('opts', 'reason'), [({'shift': 2}, '空间坐标'), ({'shape': (8, 8, 5)}, '尺寸')])
def test_bad_grid_shows_only_base_without_implicit_crop(tmp_path, opts, reason):
    image = put(tmp_path, 'P006/T2_a.nii', **opts)
    put(tmp_path, 'P006/T2_b.nii')
    mask = put(tmp_path, 'P006/T2_mask.nii')
    case, = scan(tmp_path)
    request = pending(tmp_path, case, mask, image)
    result = run(dict(request, index=2))
    assert result['png'] == preview.preview(tmp_path, image, index=2)['png']
    assert result['index'] == 2 and not result['overlay'] and reason in result['overlayIssue']
    with pytest.raises(ValueError):
        run(dict(request, op='preview'))
    checked = run(dict(request, op='review', choices={mask: image}))
    assert checked['masks'][0]['state'] == 'grid'


def test_only_pending_masks_have_grants_even_in_reviewable_group(tmp_path):
    image, other = [put(tmp_path, f'P006/T2_{v}.nii') for v in ('a', 'b')]
    mask = put(tmp_path, 'P006/T2_mask.nii')
    automatic = put(tmp_path, 'P006/T2_a_mask.nii')
    empty = put(tmp_path, 'P006/T2_empty_mask.nii', empty=True)
    invalid = 'P006/T2_bad_mask.nii'
    (tmp_path / invalid).write_bytes(b'corrupt')
    wrong = put(tmp_path, 'P006/T1.nii')
    grid = put(tmp_path, 'P006/T1_mask.nii', shift=9)
    outside = put(tmp_path, 'P007/T2.nii')
    dicom = 'P006/other.dcm'
    (tmp_path / dicom).write_bytes(b'')
    case, _ = scan(tmp_path)
    assert case['reviewSource']['candidates'] == {mask: [image, other]}
    assert all(not m['eligible'] for m in case['masks'] if m['path'] in (empty, invalid, grid))
    assert all('人工选择' not in i['message'] for i in case['issues'] if i.get('file') in (invalid, empty))
    for label, base in [(empty, image), (invalid, image), (grid, wrong), (automatic, image),
                        (mask, outside), (mask, wrong), (mask, dicom), (mask, mask)]:
        request = pending(tmp_path, case, label, base)
        with pytest.raises(ValueError, match='候选'):
            run(request)
        with pytest.raises(ValueError, match='候选'):
            run(dict(request, op='review', choices={label: base}))


def test_automatic_grid_failure_and_empty_mask_never_generate_review_source(tmp_path):
    for group in ('P004', 'P005'):
        put(tmp_path, f'{group}/T2.nii')
        put(tmp_path, f'{group}/T2_mask.nii', shift=7 if group == 'P004' else 0, empty=group == 'P005')
    rows = scan(tmp_path)
    assert [r['masks'][0]['state'] for r in rows] == ['grid', 'empty']
    assert all('reviewSource' not in r and not r['masks'][0]['eligible'] for r in rows)


def test_unmatched_mask_is_rechecked_even_if_file_metadata_has_not_changed(tmp_path, monkeypatch):
    image = put(tmp_path, 'P006/T2.nii')
    mask = put(tmp_path, 'P006/outline_mask.nii')
    case, = scan(tmp_path)
    assert case['masks'][0]['state'] == 'unmatched'
    request = pending(tmp_path, case, mask, image)
    assert run(request)['overlay']
    load = preview.load_volume

    def no_foreground(path):
        volume, data = load(path)
        return volume, np.zeros_like(data) if path == tmp_path / mask else data

    monkeypatch.setattr(preview, 'load_volume', no_foreground)
    monkeypatch.setattr('scan.load_volume', no_foreground)
    with pytest.raises(ValueError, match='无前景'):
        run(request)
    with pytest.raises(ValueError, match='重新盘点'):
        run(dict(request, op='review', choices={mask: image}))


def test_candidate_rejects_options_for_other_workflows_and_invalid_slices(tmp_path):
    image = put(tmp_path, 'P006/T2_a.nii')
    put(tmp_path, 'P006/T2_b.nii')
    mask = put(tmp_path, 'P006/T2_mask.nii')
    case, = scan(tmp_path)
    request = pending(tmp_path, case, mask, image)
    for override in (dict(stackKey='1' * 64), dict(dicomKey='a' * 64), dict(reviewCrop=True),
                     dict(reviewOffset=[0, 0, 0]), dict(choices={mask: image}), dict(mask=''),
                     dict(snapshot=None), dict(image='../fake.nii'), dict(index=True), dict(index=3)):
        with pytest.raises(ValueError):
            run(dict(request, **override))


@pytest.mark.parametrize('when', ['before', 'during'])
def test_even_an_unselected_candidate_change_invalidates_the_group(tmp_path, monkeypatch, when):
    image, other = [put(tmp_path, f'P006/T2_{v}.nii') for v in ('a', 'b')]
    mask = put(tmp_path, 'P006/T2_mask.nii')
    case, = scan(tmp_path)
    request = pending(tmp_path, case, mask, image)
    if when == 'before':
        (tmp_path / other).write_bytes(b'replaced')
    else:
        encode = preview._png

        def change(array):
            (tmp_path / other).write_bytes(b'replaced')
            return encode(array)

        monkeypatch.setattr(preview, '_png', change)
    with pytest.raises(ValueError, match='重新盘点'):
        run(request)
