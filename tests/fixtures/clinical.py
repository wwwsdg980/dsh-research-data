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


def disk_phantom():
    """Three textured, asymmetric reference planes with an irregular insert.

    Dimensions use the fixture's physical spacings. Off-centre inserts and
    unequal axes make a swapped row, column or slice order easy to spot.
    """
    rng = np.random.default_rng(731)
    y, x = np.ogrid[:192, :320]
    x, y = (x-159.5)*.75, (y-95.5)*1.25
    frames = []
    for k in (-1, 0, 1):
        r = np.hypot(x/105, y/95)
        pixels = np.where(r < 1, 1185, 52).astype(float)
        pixels = np.where(r < .97, 920, pixels)
        pixels = np.where(r < .90, 1055 + 28*np.cos(34*r) + 18*np.sin(.18*x), pixels)
        for j, hu in enumerate((172, -310, 240, 430, -110, 32, 164, -70)):
            phi = j*np.pi/4 + .06*k
            d = np.hypot(x-70*np.cos(phi), y-63*np.sin(phi))
            pixels[d < 10 + j%3] = 1024 + hu
        dist = np.hypot(x+21-7*k, (y+12+5*k)*1.12)
        phi = np.arctan2(y+12+5*k, x+21-7*k)
        mark = dist < (19-4*abs(k))*(1+.095*np.sin(4*phi)+.065*np.cos(7*phi))
        pixels[mark] = 1260
        pixels[np.hypot(x-26, y-26) < 11] = 712
        pixels += rng.normal(0, 13, pixels.shape)
        frames.append((np.clip(pixels, 0, 4095).astype('<u2'), mark))
    return frames


def create(root, unconfirmed=False):
    root.mkdir(parents=True, exist_ok=False)
    ct = root / '中心甲' / 'P001' / '动脉期' / '1.2.840.903.42.1'
    write_series(ct, '4', 'Arterial CT', shifted=False, phantom=disk_phantom())
    suffix = '.nii.gz' if unconfirmed else '_mask.nii.gz'
    body = ct / ('瘤体' + suffix)
    (ct / 'aligned_mask.nii.gz').rename(body)
    source = nib.load(body)
    voxels = np.asanyarray(source.dataobj)
    expanded = np.maximum.reduce([np.roll(voxels, (dx, dy), axis=(0, 1))
                                  for dx in range(-7, 8) for dy in range(-4, 5)
                                  if (.75*dx)**2 + (1.25*dy)**2 <= 5**2])
    outer = nib.Nifti1Image(expanded - voxels, source.affine)
    outer.header.set_xyzt_units('mm')
    nib.save(outer, ct / ('瘤周' + suffix))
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
    import argparse
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('destination', type=Path)
    parser.add_argument('--unconfirmed', action='store_true', help='leave the two CT layers for physician review')
    args = parser.parse_args()
    create(args.destination, args.unconfirmed)
