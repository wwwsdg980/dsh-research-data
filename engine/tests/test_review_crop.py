"""Check that reviewing a crop never silently upgrades the actual pair."""
import base64
from io import BytesIO
from pathlib import Path
import sys

import nibabel as nib
import numpy as np
from PIL import Image
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from preview import preview
from scan import scan


def fixture(root, offset=(2, 4, 1), flip=False, disagree=False, unit='mm', empty=False):
    (root/'S01').mkdir()
    raw = 'S01/T2.nii.gz'
    roi = 'S01/T2_mask.nii.gz'
    affine = np.diag([1., 2., 3., 1.])
    base = nib.Nifti1Image(np.ones((9,12,6), np.int16), affine)
    base.header.set_xyzt_units('mm')
    nib.save(base, root/raw)
    patch = np.zeros((4,5,3), np.int16)
    if not empty:
        patch[2,1,1] = 2
        patch[1,1,1] = 1
    mat = affine.copy()
    mat[:3,3] = mat[:3,:3] @ np.asarray(offset)
    if flip:
        mat[0,0] *= -1
    seg = nib.Nifti1Image(patch, mat)
    seg.header.set_xyzt_units(unit)
    if disagree:
        seg.set_qform(affine, code=1)
    nib.save(seg, root/roi)
    return raw, roi


def overlay(result):
    return np.asarray(Image.open(BytesIO(base64.b64decode(result["overlay"]))))


def test_native_crop_is_opt_in_exactly_positioned_and_not_persisted(tmp_path):
    raw, roi = fixture(tmp_path)
    before = {p:p.read_bytes() for p in tmp_path.rglob('*.gz')}
    case, = scan(tmp_path, [], '')['cases']
    m, = case['masks']
    assert m['state']=='grid' and m['cropOffset']==[2,4,1] and m['labels']==[1,2] and m['nonzero']==2
    with pytest.raises(ValueError, match='尺寸'):
        preview(tmp_path, raw, roi)
    with pytest.raises(ValueError, match='裁剪'):
        preview(tmp_path, raw, roi, review_offset=[2,3,1])
    result = preview(tmp_path, raw, roi, review_offset=m['cropOffset'])
    assert result['index']==2
    rgba = overlay(result)
    assert rgba.shape==(12,9,4)
    assert np.argwhere(rgba[:,:,3]).tolist()==[[5,3],[5,4]]
    assert rgba[5,4].tolist()==[224,149,38,255]
    for i in (0,5):
        assert not np.any(overlay(preview(tmp_path,raw,roi,i,m['cropOffset'])))
    assert before == {p:p.read_bytes() for p in tmp_path.rglob('*') if p.is_file()}


@pytest.mark.parametrize('options', [
    {'offset':(-1,4,1)}, {'offset':(6,4,1)}, {'offset':(1.5,4,1)}, {'unit':'unknown'},
    {'flip':True}, {'disagree':True}, {'empty':True}
])
def test_unknown_inconsistent_or_noncontained_crop_is_denied(tmp_path,options):
    raw, roi = fixture(tmp_path,**options)
    case, = scan(tmp_path, [], '')['cases']
    assert 'cropOffset' not in case['masks'][0]
    with pytest.raises(ValueError):
        preview(tmp_path, raw, roi, review_offset=[2,4,1])
