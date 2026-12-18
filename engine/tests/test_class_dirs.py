"""Synthetic classes are path components, never substitutes for case identity."""
from pathlib import Path
import sys

import nibabel as nib
import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from preview import preview
from ra_core import describe
from scan import scan


def test_digit_class_retains_the_case_and_visit():
    for digit in range(10):
        for case in ['P001', 'P002', '0007', 'sub-03']:
            group = f'{digit}/{case}'
            assert describe(group + '/T2.nii.gz')[0] == group
            assert describe(group + '/visit1/T2_mask.nii')[0] == group + '/visit1'
    assert describe(r'0\images\P001\P001_T2.nii')[0] == '0/P001'
    assert describe('0/masks/P001/P001_T2_mask.nii')[0] == '0/P001'
    assert describe('0/P001/P002_T2.nii')[0] == '未分组'


@pytest.mark.parametrize(('path', 'expected'), [
    ('0/T2.nii', '0'),
    ('1/T2/image.nii.gz', '1'),
    ('7/masks/T2.nii', '7'),
    ('0/other/T2.nii.gz', '0'),
    ('9/visit1/T2.nii.gz', '9/visit1'),
    ('2/tp1/001/T2.nii.gz', '2/tp1'),
    ('P001/visit1/T2.nii.gz', 'P001/visit1'),
    ('001/002/T2.nii.gz', '001'),
    ('HGG/P001/T2.nii.gz', 'HGG/P001'),
    ('SiteA/P001/ses-02/T2.nii.gz', 'SiteA/P001/ses-02'),
])
def test_no_change_for_ordinary_layouts(path, expected):
    assert describe(path)[0] == expected


def test_no_pairing_across_class_or_case_even_on_identical_grids(tmp_path):
    volume = nib.Nifti1Image(np.ones((3, 4, 2), dtype=np.uint8), np.eye(4))
    volume.header.set_xyzt_units('mm')
    base = '0/P001/T2.nii.gz'
    masks = ['0/P002/T2_mask.nii.gz', '1/P001/T2_mask.nii.gz']
    for name in [base, *masks]:
        (tmp_path / name).parent.mkdir(parents=True)
        nib.save(volume, tmp_path / name)
    rows = {row['id']: row for row in scan(tmp_path, ['T2'], 'T2')['cases']}
    assert set(rows) == {'0/P001', '0/P002', '1/P001'}
    assert not rows['0/P001']['masks']
    for mask in masks:
        roi, = rows[mask.rsplit('/', 1)[0]]['masks']
        assert not roi['eligible'] and not roi['image']
        with pytest.raises(ValueError, match='人工对应'):
            scan(tmp_path, ['T2'], 'T2', choices={mask: base})
        with pytest.raises(ValueError, match='分组'):
            preview(tmp_path, base, mask)
    correct = '0/P001/T2_mask.nii.gz'
    nib.save(volume, tmp_path / correct)
    paired = next(c for c in scan(tmp_path, ['T2'], 'T2')['cases'] if c['id']=='0/P001')
    assert paired['masks'][0]['image'] == base
    assert preview(tmp_path, base, correct)['overlay']
