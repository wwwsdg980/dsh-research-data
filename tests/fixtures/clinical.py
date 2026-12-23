"""Generate a small, wholly synthetic multi-site dataset. Writes only into a new directory."""
from pathlib import Path
import sys

import nibabel as nib
import numpy as np
from openpyxl import Workbook

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from dsh_dicom_fixture import write_series


def volume(folder, seq, n, mask=False):
    folder.mkdir(exist_ok=True, parents=True)
    x, y, z = np.ogrid[:96, :112, :12]
    rng = np.random.default_rng(n)
    r = ((x-47)/39)**2 + ((y-56)/47)**2 + ((z-6)/9)**2
    lesion = ((x-27-n)/9)**2 + ((y-44-n)/12)**2 + ((z-5)/3)**2 < 1
    if mask:
        data = lesion.astype(np.uint8)
    else:
        contrast = 1 if seq == 'T2' else -1
        data = (r < 1) * (450 - r*145 + 30*np.cos(19*r) + contrast*200*lesion
                          + rng.normal(0, 12, r.shape))
        data = data.astype(np.int16)
    image = nib.Nifti1Image(data, np.diag([1.0, 1.0, 2.0, 1]))
    image.header.set_xyzt_units('mm')
    nib.save(image, folder / (seq + ('_mask' if mask else '') + '.nii.gz'))


def create(root):
    root.mkdir(parents=True, exist_ok=False)
    ct = root / '中心甲' / 'P001' / '动脉期' / '1.2.840.903.42.1'
    write_series(ct, '4', 'Arterial CT', shifted=False)
    body = ct / '瘤体_mask.nii.gz'
    (ct / 'aligned_mask.nii.gz').rename(body)
    source = nib.load(body)
    voxels = np.asanyarray(source.dataobj)
    expanded = np.maximum.reduce([np.roll(voxels, (dx, dy), axis=(0, 1))
                                  for dx in range(-2, 3) for dy in range(-2, 3)])
    outer = nib.Nifti1Image(expanded - voxels, source.affine)
    outer.header.set_xyzt_units('mm')
    nib.save(outer, ct / '瘤周_mask.nii.gz')
    for i, case in enumerate(['中心甲/P002', '中心甲/P003', '中心乙/P001', '中心乙/P002', '中心乙/P003']):
        folder = root / case
        volume(folder, 'T2', i+1)
        if i not in (1, 4):
            volume(folder, 'T1', i+1)
        if i in (1, 2):
            volume(folder, 'T2', i+1, mask=True)
    (root / 'labels.csv').write_text(
        '中心,病例编号,label\n中心甲,P001,0\n中心甲,P002,\n中心甲,P003,1\n'
        '中心乙,P001,1\n中心乙,P002,0\n', encoding='utf-8-sig')
    book = Workbook()
    sheet = book.active
    sheet.title = '核对记录'
    for row in [['case_id', 'label'], ['P001', 1], ['P002', 0]]:
        sheet.append(row)
    book.save(root / '中心乙' / '病例表.xlsx')


if __name__ == '__main__':
    create(Path(sys.argv[1]))
