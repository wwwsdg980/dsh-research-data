"""End-to-end engine checks with synthetic CT and scanner-coordinate NIfTI masks."""
import base64
import io
from pathlib import Path
import sys

import nibabel as nib
import numpy as np
from PIL import Image
import pydicom
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'tests'))
from dsh_dicom_fixture import write_series
from cli import run
import dicom_stack
import ra_core


@pytest.fixture
def series(tmp_path):
    folder = tmp_path / 'P100' / '1.2.3.4.5.6'
    write_series(folder, "1", "Local CT", shifted=False)
    return folder


def rows(series):
    return run(dict(op="scan", root=str(series.parents[1])))['cases'][0]


def request(series):
    r = rows(series)
    s, = r['images']
    m, = r['masks']
    assert m['dicomImage'] == s['path'] and s['previewable']
    assert s['spacing'] == [.75, 1.25, 2.5] and s['shape'] == [64, 48, 3]
    return dict(root=str(series.parents[1]), op='preview', image=s['path'], mask=m['path'],
                stackKey=s['stackKey'], dicomKey=m['dicomKey'])


def array(png):
    return np.asarray(Image.open(io.BytesIO(base64.b64decode(png))))


def replace_mask(series, change):
    path = series / 'aligned_mask.nii.gz'
    old = nib.load(path)
    data, affine = change(np.asanyarray(old.dataobj).copy(), old.affine.copy())
    new = nib.Nifti1Image(data, affine)
    new.header.set_xyzt_units('mm')
    nib.save(new, path)


def edit(series, filename, **kwargs):
    file = series / filename
    ds = pydicom.dcmread(file)
    for field, value in kwargs.items():
        setattr(ds, field, value)
    ds.save_as(file, enforce_file_format=True)


@pytest.mark.parametrize('swap', [True, False])
def test_scroll_through_reversed_large_mask(series, swap, monkeypatch):
    def reverse(data, affine):
        transform = np.diag([-1, 1, -1, 1])
        transform[:3, 3] = [63, 0, 2]
        out = data[::-1, :, ::-1].astype('int32')
        if swap:
            out = out.swapaxes(0, 1)
            transform = transform[:, [1, 0, 2, 3]]
        return out, affine @ transform
    replace_mask(series, reverse)
    monkeypatch.setattr(ra_core, 'MAX_VOXELS', 20)
    assert rows(series)['masks'][0]['state'] == 'limit'
    payload = request(series)
    dicom_stack._STACKS.clear()  # Recover from an idle-worker restart.
    first = run(payload)
    assert first['index'] == 1 and first['markedIndices'] == [0, 1, 2]
    for z, x in enumerate((12, 32, 52)):
        frame = run(dict(payload, index=z))
        ct, roi = array(frame['png']), array(frame['overlay'])
        assert ct.shape == (48, 64) and roi.shape == (48, 64, 4)
        assert ct[14, x] == roi[14, x, 3] == 255
        assert not np.any(roi[..., 3][ct == 0])
    no_mask = run(dict(payload, index=1, mask='', dicomKey=''))
    assert not no_mask['overlay'] and no_mask['png'] == first['png']


@pytest.mark.parametrize('index', [-1, 3, True, 1.5])
def test_bad_slice(series, index):
    with pytest.raises(ValueError, match='超出范围'):
        run(dict(request(series), index=index))


@pytest.mark.parametrize('fields', [
    {'NumberOfFrames': 2}, {'FrameOfReferenceUID': '1.2.3.9'},
    {'ImageOrientationPatient': [0, 1, 0, 1, 0, 0]},
    {'ImagePositionPatient': [12, -36, 40]}, {'PixelSpacing': [.5, .5]},
    {'Columns': 8193},
])
def test_metadata_without_unsafe_preview(series, fields):
    edit(series, 'slice1.dcm', **fields)
    row = rows(series)
    s, = row['images']
    assert s['fileCount'] == 3 and s['previewIssue'] and not s['previewable']
    assert 'dicomImage' not in row['masks'][0]


def test_gaps_allow_browsing_but_no_overlay(series):
    edit(series, 'slice1.dcm', ImagePositionPatient=[12, -36, 47.5])
    row = rows(series)
    s, = row['images']
    assert s['previewable'] and '缺层' in s['previewIssue']
    assert 'dicomKey' not in row['masks'][0]
    assert run(dict(root=str(series.parents[1]), op='preview', image=s['path'], stackKey=s['stackKey']))['png']


def test_sagittal_series_orders_by_patient_x_not_z(series):
    # Increasing columns point posteriorly, increasing rows superiorly. The
    # normal points left, so all three slices have identical patient Z.
    for z in range(3):
        edit(series, f'slice{3-z}.dcm', ImageOrientationPatient=[0, 1, 0, 0, 0, 1],
             ImagePositionPatient=[12 + z * 2.5, -36, 40])
    ras = np.array([[0, 0, -2.5, -12], [-.75, 0, 0, 36],
                    [0, 1.25, 0, 40], [0, 0, 0, 1]])
    replace_mask(series, lambda pixels, _: (pixels, ras))
    payload = request(series)
    for z, x in enumerate((12, 32, 52)):
        frame = run(dict(payload, index=z))
        assert array(frame['png'])[14, x] == array(frame['overlay'])[14, x, 3] == 255


@pytest.mark.parametrize('problem', ['shift', 'sform', 'unit', 'depth'])
def test_reject_mask_on_unverified_grid(series, problem):
    path = series/'aligned_mask.nii.gz'
    if problem == 'depth':
        replace_mask(series, lambda p, a: (p[:, :, :2], a))
    else:
        old = nib.load(path)
        new = nib.Nifti1Image(np.asanyarray(old.dataobj).copy(), old.affine)
        new.header.set_xyzt_units('unknown' if problem == 'unit' else 'mm')
        shift = old.affine.copy()
        shift[0, 3] += .1
        if problem == 'sform':
            new.set_qform(old.affine, 1)
            new.set_sform(shift, 1)
        if problem == 'shift':
            new.set_sform(shift, 1)
        nib.save(new, path)
    r = rows(series)
    m = r['masks'][0]
    assert m['dicomFolderHint'] and m['dicomReason'] and 'dicomKey' not in m


def test_invalid_large_probability_labels_keep_base(series, monkeypatch):
    replace_mask(series, lambda p, a: (p.astype('float32') * .5, a))
    monkeypatch.setattr(ra_core, 'MAX_VOXELS', 20)
    result = run(request(series))
    assert result['png'] and result['overlayIssue'] and not result['overlay']


def test_empty_slice_and_sparse_jump_list(series):
    def sparse(data, affine):
        data[:, :, 1:] = 0
        return data, affine
    replace_mask(series, sparse)
    payload = request(series)
    res = run(payload)
    assert res['index'] == 0 and res['foreground'] and res['markedIndices'] == [0]
    next_slice = run(dict(payload, index=1))
    assert next_slice['png'] and not next_slice['overlay'] and not next_slice['foreground']


@pytest.mark.parametrize('changed', ['mask', 'slice', 'cold'])
def test_reject_modified_inputs(series, changed):
    payload = request(series)
    run(payload)
    if changed == 'mask':
        replace_mask(series, lambda p, a: (p.astype(np.uint16), a))
    else:
        edit(series, 'slice2.dcm', ImagePositionPatient=[12, -36, 49])
        if changed == 'cold':
            dicom_stack._STACKS.clear()
    with pytest.raises(ValueError, match='已变化'):
        run(payload)


def test_grayscale_rescale_and_inversion(series):
    s = rows(series)['images'][0]
    args = dict(root=str(series.parents[1]), op='preview', image=s['path'], stackKey=s['stackKey'])
    first = array(run(args)['png'])
    assert first[0, 0] == 0 and first[14, 32] == 255
    for file in series.glob('*.dcm'):
        ds = pydicom.dcmread(file)
        pixels = ds.pixel_array.astype('<i4') - 1024
        ds.PhotometricInterpretation = 'MONOCHROME1'
        ds.BitsAllocated = ds.BitsStored = 32
        ds.HighBit, ds.PixelRepresentation = 31, 1
        ds.RescaleSlope, ds.RescaleIntercept = .5, 0
        ds.WindowCenter, ds.WindowWidth = 0, 500
        ds.PixelData = pixels.tobytes()
        ds.save_as(file)
    args['stackKey'] = rows(series)['images'][0]['stackKey']
    assert np.array_equal(array(run(args)['png']), 255-first)


def test_skip_truncated_pixels_without_renumbering_slices(series):
    broken = series / 'slice2.dcm'
    broken.write_bytes(broken.read_bytes()[:-32])
    payload = request(series)
    assert rows(series)['images'][0]['unavailableCount'] == 1
    res = run(payload)
    assert res['index'] in (0, 2) and res['depth'] == 3
    assert res['markedIndices'] == [0, 2] and list(res['unavailableIndices']) == [1]
    assert res['foreground']
    with pytest.raises(ValueError, match='像素不完整'):
        run(dict(payload, index=1))
    for p in series.glob('*.dcm'):
        p.write_bytes(p.read_bytes()[:-32])
    s = rows(series)['images'][0]
    assert not s['previewable'] and '像素' in s['previewIssue']
