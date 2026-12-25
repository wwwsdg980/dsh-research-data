"""Label selection changes only the foreground of the current native slice."""
import base64
from io import BytesIO
from pathlib import Path
import sys

import nibabel as nib
import numpy as np
from PIL import Image
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'tests'))
from cli import run
from dsh_large_fixture import add_series, truncate_middle, sparse_series


def save(path, data, affine):
    vol = nib.Nifti1Image(data, affine)
    vol.header.set_xyzt_units("mm")
    nib.save(vol, path)


def foreground(frame):
    return np.asarray(Image.open(BytesIO(base64.b64decode(frame['overlay']))))[:, :, 3] > 0


def nifti_request(root):
    folder = root / 'P102'
    folder.mkdir()
    labels = np.zeros((8, 10, 3), dtype=np.uint16)
    labels[1:3, 2:7, :2] = 1
    labels[3:7, 4:9, 1:] = 255
    save(folder / 'T2.nii.gz', np.arange(labels.size, dtype=np.int16).reshape(labels.shape), np.eye(4))
    save(folder / 'T2_mask.nii.gz', labels, np.eye(4))
    return dict(op='preview', root=str(root), image='P102/T2.nii.gz', mask='P102/T2_mask.nii.gz'), labels


def test_nifti_select_one_measured_value_does_not_leak_neighbors_or_modify_files(tmp_path):
    arg, labels = nifti_request(tmp_path)
    before = (tmp_path / arg['mask']).read_bytes()
    original = run(arg)
    assert original['index'] == 1 and original['markedIndices'] == [0, 1, 2]
    np.testing.assert_array_equal(foreground(original), labels[:, :, 1].T != 0)
    for value, indices in [(1, [0, 1]), (255, [1, 2])]:
        chosen = run(dict(arg, labelValue=value))
        assert chosen['markedIndices'] == indices and chosen['index'] in indices
        for i in range(3):
            frame = run(dict(arg, labelValue=value, index=i))
            assert frame['foreground'] == (i in indices)
            np.testing.assert_array_equal(foreground(frame), labels[:, :, i].T == value)
            if i == 1:
                assert frame['png'] == original['png']
    assert run(arg) == original
    assert (tmp_path / arg['mask']).read_bytes() == before


@pytest.mark.parametrize('value', [0, 256, -1, 65536, 1.0, True, '1'])
def test_refuse_invalid_or_absent_voxel_value(tmp_path, value):
    arg, _ = nifti_request(tmp_path)
    with pytest.raises(ValueError, match='标签'):
        run(dict(arg, labelValue=value))


def dicom_request(root, partial=None):
    folder = add_series(root, 1)
    if partial == 'gap':
        sparse_series(folder)
    elif partial == 'truncated':
        truncate_middle(folder)
    path = next(folder.glob('*.nii.gz'))
    image = nib.load(path)
    labels = np.asarray(image.dataobj, dtype=np.uint16).copy()
    if partial:
        labels[:, :, 2 if partial == 'gap' else 1] *= 6
    else:
        labels[5:8, 8:10, 1] = 65535
    save(path, labels, image.affine)
    row, = run(dict(op='scan', root=str(root), recordEvidence=True, localIdentity=True,
                    layout=dict(caseLevel=1, roleRules=[dict(role='roi_code', word='H5')])))['cases']
    img, = row['images']
    layer, = row['masks']
    assert layer['labels'] == ([1, 6] if partial else [1, 65535])
    assert bool(layer.get('dicomTrial')) == bool(partial)
    return dict(op='preview', root=str(root), image=img['path'], stackKey=img['stackKey'],
                mask=layer['path'], dicomKey=layer['dicomKey']), labels


def test_dicom_switch_values_on_same_plane_including_maximum_value(tmp_path):
    arg, labels = dicom_request(tmp_path)
    original = run(arg)
    for value in (65535, 1, 65535):
        selected = run(dict(arg, labelValue=value))
        assert selected['index'] == 1 and selected['png'] == original['png']
        assert selected['markedIndices'] == ([1] if value == 65535 else [0, 1, 2])
        np.testing.assert_array_equal(foreground(selected), labels[:, :, 1].T == value)
    assert run(arg) == original
    np.testing.assert_array_equal(foreground(original), labels[:, :, 1].T != 0)


@pytest.mark.parametrize('partial', ['gap', 'truncated'])
def test_no_substitution_when_all_foreground_of_one_label_is_unavailable(tmp_path, partial):
    arg, _ = dicom_request(tmp_path, partial)
    original = run(arg)
    assert original['overlay']
    missing = run(dict(arg, labelValue=6))
    assert missing['png'] and not missing['overlay'] and not missing['foreground']
    assert missing['markedIndices'] == [] and missing['markedTotal'] == 1
    assert '所选标签的前景仅在' in missing['overlayIssue']
    other = run(dict(arg, labelValue=1))
    assert other['markedIndices'] == ([0, 1, 2] if partial == 'gap' else [0, 2])
    assert other['markedTotal'] == len(other['markedIndices'])
    assert other['overlay'] == original['overlay']
    assert run(arg) == original
