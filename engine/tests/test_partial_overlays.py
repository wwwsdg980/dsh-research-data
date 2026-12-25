"""Only explicitly named layers with visible, physically verified foreground can be shown."""
from pathlib import Path
import sys

import nibabel as nib
import numpy as np
import pydicom
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'tests'))
from cli import run
import dicom_stack
from dsh_large_fixture import add_series, add_peer, populate_partial, sparse_series, truncate_middle
import ra_core


def scan(root, codes=('H5', 'Q7')):
    return run(dict(op='scan', root=str(root), recordEvidence=True, localIdentity=True,
                    layout=dict(caseLevel=1, roleRules=[dict(role='roi_code', word=word) for word in codes])))['cases']


def preview(root, image, mask, index=None):
    return run(dict(op='preview', root=str(root), image=image['path'], stackKey=image['stackKey'],
                    mask=mask['path'], dicomKey=mask['dicomKey'], index=index))


@pytest.mark.parametrize('stream', [False, True])
def test_partial_overlay_requires_foreground_on_a_readable_original_plane(tmp_path, monkeypatch, stream):
    populate_partial(tmp_path)
    if stream:
        monkeypatch.setattr(ra_core, 'MAX_VOXELS', 70)
    dated, partial, intact = scan(tmp_path)
    original, sibling = dated['images']
    hidden, visible, other = dated['masks']
    assert original['unavailableCount'] == 1 and not original['usable'] and original['partialPreview']
    assert hidden['nonzero'] > 0 and not hidden.get('dicomKey') and not hidden.get('dicomTrial')
    assert '所有标注前景' in hidden['dicomReason']
    assert visible['studyDateConflict'] and '序列日期不同' in visible['dicomReason']
    assert visible['dicomTrial'] == original['path']
    assert other['dicomTrial'] == sibling['path'] and not other.get('partialReview')
    assert intact['masks'][0]['dicomImage'] and intact['images'][0]['usable']
    covered = partial['masks'][1]
    assert covered['partialReview'] == {'visible': 1, 'total': 1}
    assert covered['dicomTrial'] and not covered.get('dicomImage') and not covered.get('studyKey')
    for row, m in ((dated, visible), (partial, partial['masks'][0])):
        image = row['images'][0]
        sparse = row is partial
        assert m['partialReview'] == ({'visible': 3, 'total': 4} if sparse else {'visible': 2, 'total': 3})
        assert m['state'] == 'unmatched' and not m.get('dicomImage') and not m.get('studyKey')
        assert m['dicomTrial'] == image['path'] and not image['usable']
        dicom_stack._STACKS.clear()
        view = preview(tmp_path, image, m)
        assert view['overlay']
        if sparse:
            assert view['index'] == 1 and view['maskIndex'] == 1 and view['maskDepth'] == 4
            assert not view['unavailableIndices'] and view['markedIndices'] == [0, 1, 2]
            assert preview(tmp_path, image, m, 2)['maskIndex'] == 3
        else:
            assert view['index'] in (0, 2) and view['maskIndex'] == view['index'] and view['maskDepth'] == 3
            assert list(view['unavailableIndices']) == [1] and view['markedIndices'] == [0, 2]
            with pytest.raises(ValueError, match='不完整'):
                preview(tmp_path, image, m, 1)
        assert preview(tmp_path, image, m, 0)['overlay'] != preview(tmp_path, image, m, 2)['overlay']
    with pytest.raises(ValueError):
        preview(tmp_path, sibling, visible)
    with pytest.raises(ValueError):
        preview(tmp_path, original, {**visible, 'dicomKey': 'f' * 64})
    path = tmp_path / visible['path']
    path.write_bytes(path.read_bytes() + b'x')
    with pytest.raises(ValueError, match='标注已变化'):
        preview(tmp_path, original, visible)


@pytest.mark.parametrize('problem', ['no_rule', 'identity', 'zero', 'damaged', 'shift', 'fractional', 'all_pixels', 'visit'])
def test_partial_cannot_relax_existing_safeguards(tmp_path, problem):
    folder = add_series(tmp_path, 1)
    add_peer(folder)
    truncate_middle(folder)
    if problem == 'no_rule':
        add_series(tmp_path, 2)
        add_series(tmp_path, 3)
    if problem == 'identity':
        add_series(tmp_path, 2, patient='H5')
    if problem == 'zero':
        (folder / 'slice4.dcm').touch()
    if problem == 'damaged':
        (folder / 'extra.dcm').write_bytes(b'invalid')
    if problem == 'visit':
        path = folder / 'slice3.dcm'
        ds = pydicom.dcmread(path)
        ds.StudyDate = '20241222'
        ds.save_as(path, enforce_file_format=True)
    if problem == 'all_pixels':
        for num in (1, 3):
            path = folder / f'slice{num}.dcm'
            path.write_bytes(path.read_bytes()[:-64])
    if problem in ('shift', 'fractional'):
        path = next(folder.glob('*.nii.gz'))
        obj = nib.load(path)
        data, affine = np.asarray(obj.dataobj, dtype=np.float32).copy(), obj.affine.copy()
        if problem == 'shift':
            affine[0, 3] += .05
        else:
            data[:, :, 1] *= .25
        result = nib.Nifti1Image(data, affine)
        result.header.set_xyzt_units('mm')
        nib.save(result, path)
    row = scan(tmp_path, () if problem == 'no_rule' else ('H5', 'Q7'))[0]
    m = row['masks'][0]
    assert not m.get('dicomTrial') and not m.get('dicomImage') and not m.get('dicomKey')
    assert not m.get('partialReview') and not row['images'][0]['usable']


@pytest.mark.parametrize('order', ['direct', 'reversed', 'swapped', 'flip_xy_z'])
def test_missing_native_plane_is_never_synthesized_or_shifted(tmp_path, order):
    import base64
    from io import BytesIO
    from PIL import Image

    folder = add_series(tmp_path, 1)
    sparse_series(folder)
    path = next(folder.glob('*.nii.gz'))
    original = nib.load(path)
    expected = np.asarray(original.dataobj).copy()
    axes = {'direct': [[0, 1], [1, 1], [2, 1]],
            'reversed': [[0, 1], [1, 1], [2, -1]],
            'swapped': [[1, -1], [0, 1], [2, 1]],
            'flip_xy_z': [[0, -1], [1, -1], [2, -1]]}[order]
    oriented = original.as_reoriented(np.array(axes))
    nib.save(nib.Nifti1Image(np.asarray(oriented.dataobj).copy(), oriented.affine, oriented.header), path)
    row, = scan(tmp_path, ('H5',))
    image, = row['images']
    mask, = row['masks']
    assert mask.get('dicomTrial') and not mask.get('dicomImage') and not image['usable']
    assert mask['partialReview'] == {'visible': 3, 'total': 4}
    for index, native in enumerate((0, 1, 3)):
        frame = preview(tmp_path, image, mask, index)
        rgba = np.asarray(Image.open(BytesIO(base64.b64decode(frame['overlay']))))
        assert frame['index'] == index and frame['depth'] == 3 and frame['maskDepth'] == 4
        assert frame['maskIndex'] == (native if axes[2][1] > 0 else 3 - native)
        assert np.array_equal(rgba[:, :, 3] > 0, expected[:, :, native].T > 0)


@pytest.mark.parametrize('fault', ['fractional_position', 'origin', 'inplane', 'spacing', 'no_reference',
                                   'duplicate', 'missing_only', 'off_edge', 'cropped', 'same_depth',
                                   'qform', 'unreadable', 'unsupported_interval', 'not_adjacent'])
def test_unproven_sparse_geometry_stays_ungranted(tmp_path, fault):
    folder = add_series(tmp_path, 1)
    sparse_series(folder)
    if fault == 'unreadable':
        (folder / 'unknown.dcm').touch()
    for i, path in enumerate(sorted(folder.glob('slice*.dcm'), reverse=True)):
        ds = pydicom.dcmread(path)
        if fault == 'fractional_position' and i == 1:
            ds.ImagePositionPatient[2] += .25
        if fault == 'inplane' and i == 1:
            ds.ImagePositionPatient[1] += .08
        if fault == 'no_reference':
            del ds.FrameOfReferenceUID
        if fault == 'spacing':
            ds.SpacingBetweenSlices = 1.25
        if fault == 'unsupported_interval':
            ds.SpacingBetweenSlices = 4.0
        if fault == 'duplicate' and i == 2:
            ds.ImagePositionPatient[2] = 42.5
        if fault == 'not_adjacent':
            ds.ImagePositionPatient[2] = [40., 45., 52.5][i]
        ds.save_as(path, enforce_file_format=True)
    path = next(folder.glob('*.nii.gz'))
    volume = nib.load(path)
    pixels, affine = np.asarray(volume.dataobj).copy(), volume.affine.copy()
    if fault == 'missing_only':
        pixels[:, :, [0, 1, 3]] = 0
    if fault == 'cropped':
        pixels = pixels[:-1]
    if fault == 'same_depth':
        pixels = pixels[:, :, :3]
    if fault in ('off_edge', 'not_adjacent'):
        pixels = np.pad(pixels, ((0, 0), (0, 0), (1, 1)))
        if fault == 'off_edge':
            affine[2, 3] -= 2.5
    if fault == 'origin':
        affine[0, 3] += .25
    output = nib.Nifti1Image(pixels, affine, volume.header)
    if fault == 'qform':
        inconsistent = affine.copy()
        inconsistent[0, 3] += 1.
        output.set_qform(inconsistent, code=1)
        output.set_sform(affine, code=1)
    nib.save(output, path)
    row, = scan(tmp_path, ('H5',))
    mask, = row['masks']
    assert not any(mask.get(k) for k in ('partialReview', 'dicomTrial', 'dicomKey', 'dicomImage'))
    assert not row['images'][0]['usable']
