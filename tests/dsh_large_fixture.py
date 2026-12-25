"""Synthetic multi-study export with repeated ROI codes and empty slices."""
from pathlib import Path
import sys

import pydicom
import numpy as np
import nibabel as nib

from dsh_dicom_fixture import write_series


def add_series(root, n, name="H5_split_2_1_mask.nii.gz", *, patient="", shifted=False, study=None):
    sid = f"1.2.840.100.{n}"
    folder = root / (sid + '_Site') / f'1.2.840.100.{n}.3'
    write_series(folder, '1', 'Local CT', shifted=shifted)
    for path in folder.glob("*.dcm"):
        ds = pydicom.dcmread(path)
        ds.StudyInstanceUID = study or sid
        ds.PatientID = patient or f"SYNTHETIC-{n}"
        ds.save_as(path, enforce_file_format=True)
    next(folder.glob('*.nii.gz')).rename(folder / name)
    return folder


def populate(root, empty_slices):
    add_series(root, 1)
    add_series(root, 2, 'H5_5_mask.nii.gz')
    add_series(root, 3, 'aligned_mask.nii.gz').joinpath('slice4.dcm').touch()
    missing = root / '1.2.840.100.4_Site' / '1.2.840.100.4.3'
    missing.mkdir(parents=True)
    for i in range(empty_slices):
        (missing / f'blank{i}.dcm').touch()
    (missing / 'missing_mask.nii.gz').touch()


def add_peer(folder, shifted=False):
    """One patient and study UID, two internally consistent series on different dates."""
    peer = folder.with_name(folder.name + '2')
    write_series(peer, '2', 'Second CT', shifted=shifted)
    original = pydicom.dcmread(folder / 'slice1.dcm')
    for i, src in enumerate((folder, peer)):
        for path in src.glob('*.dcm'):
            frame = pydicom.dcmread(path)
            frame.PatientID = original.PatientID
            frame.StudyInstanceUID = original.StudyInstanceUID
            frame.StudyDate = f'2025031{i}'
            frame.save_as(path, enforce_file_format=True)
    next(peer.glob('*.nii.gz')).rename(peer / 'Q7_9_mask.nii.gz')
    return peer


def named_mask(template, path, xml=None):
    image = nib.load(template)
    pixels = np.asarray(image.dataobj).copy()
    pixels[:, :, 0] *= 6
    volume = nib.Nifti1Image(pixels, image.affine)
    volume.header.set_xyzt_units('mm')
    table = (b'<CaretExtension><VolumeInformation><LabelTable>'
             b'<Label Key="1">spleen</Label><Label Key="6"><![CDATA[liver]]></Label>'
             b'<Label Key="12">not_present</Label></LabelTable></VolumeInformation></CaretExtension>')
    volume.header.extensions.append(nib.nifti1.Nifti1Extension(0, xml if xml is not None else table))
    nib.save(volume, path)


def _single_slice(source, dest, z):
    original = nib.load(source)
    values = np.asarray(original.dataobj).copy()
    values[:, :, np.arange(values.shape[2]) != z] = 0
    nib.save(nib.Nifti1Image(values, original.affine, original.header), dest)


def populate_named(root):
    first = add_series(root, 1)
    peer = add_peer(first)
    # Different physical layers and x positions make stale overlays observable.
    _single_slice(peer / 'Q7_9_mask.nii.gz', peer / 'Q7_9_mask.nii.gz', 2)
    # A numbered layer of the right shape but wrong origin must be counted
    # without ever appearing among the authorized viewer buttons.
    q = nib.load(peer / 'Q7_9_mask.nii.gz')
    affine = q.affine.copy()
    affine[0, 3] += 5
    nib.save(nib.Nifti1Image(np.asarray(q.dataobj), affine, q.header), peer / 'Q7_10_mask.nii.gz')
    for i in range(2, 7):
        _single_slice(first / 'H5_split_2_1_mask.nii.gz', first / f'H5_split_2_{i}_mask.nii.gz', (i - 2) % 3)
    add_series(root, 2, 'H5_9_mask.nii.gz')
    third = add_series(root, 3, 'spleen_mask.nii.gz')
    named_mask(third / 'spleen_mask.nii.gz', third / 'organs_mask.nii.gz')


def truncate_middle(folder):
    path = folder / 'slice2.dcm'
    path.write_bytes(path.read_bytes()[:-64])


def sparse_series(folder):
    """CT physical z = 0,1,3. A four-layer mask has its largest mark at missing z=2."""
    last = folder / 'slice1.dcm'
    plane = pydicom.dcmread(last)
    plane.ImagePositionPatient[2] += float(plane.SpacingBetweenSlices)
    plane.save_as(last, enforce_file_format=True)
    path = next(folder.glob('*.nii.gz'))
    obj = nib.load(path)
    pixels = np.asarray(obj.dataobj).copy()
    labels = pixels[:, :, [0, 1, 1, 2]]
    labels[25:49, 18:34, 2] = 1
    nib.save(nib.Nifti1Image(labels, obj.affine, obj.header), path)


def many_labels(root):
    """One NIfTI mask with measured values beyond the first page of the selector."""
    case = root / 'P101'
    case.mkdir(parents=True)
    mask = np.zeros((48, 40, 3), dtype=np.uint16)
    for i in range(120):
        x, y = (i % 8) * 6, (i % 40 // 8) * 8
        mask[x+1:x+5, y+2:y+6, i // 40] = i + 1
    image = nib.Nifti1Image(np.arange(mask.size, dtype=np.int16).reshape(mask.shape), np.eye(4))
    image.header.set_xyzt_units('mm')
    nib.save(image, case / 'T2.nii.gz')
    volume = nib.Nifti1Image(mask, np.eye(4))
    volume.header.set_xyzt_units('mm')
    table = (b'<CaretExtension><VolumeInformation><LabelTable>'
             b'<Label Key="119">example_region</Label><Label Key="121">not_measured</Label>'
             b'</LabelTable></VolumeInformation></CaretExtension>')
    volume.header.extensions.append(nib.nifti1.Nifti1Extension(0, table))
    nib.save(volume, case / 'T2_mask.nii.gz')


def populate_partial(root):
    first = add_series(root, 1)
    add_peer(first)
    # The missing payload is on the largest foreground plane. Another mask
    # has no foreground at all outside it; the latter must stay ungranted.
    truncate_middle(first)
    _single_slice(first / 'H5_split_2_1_mask.nii.gz', first / 'H5_8_mask.nii.gz', 1)
    # The whole file still has visible foreground. Value 6 on its own does not.
    path = first / 'H5_split_2_1_mask.nii.gz'
    original = nib.load(path)
    pixels = np.asarray(original.dataobj).copy()
    pixels[:, :, 1] *= 6
    nib.save(nib.Nifti1Image(pixels, original.affine, original.header), path)
    second = add_series(root, 2, 'H5_2_mask.nii.gz')
    sparse_series(second)
    # The same incomplete series can still cover *all* marks of a different ROI.
    _single_slice(second / 'H5_2_mask.nii.gz', second / 'H5_4_mask.nii.gz', 1)
    add_series(root, 3, 'H5_3_mask.nii.gz')


if __name__ == '__main__':
    if sys.argv[2] == 'many-labels':
        many_labels(Path(sys.argv[1]))
        sys.exit(0)
    if sys.argv[2] == 'mask-only':
        folder = Path(sys.argv[1]) / '1.2.840.100.5_Site' / '1.2.840.100.5.3'
        folder.mkdir(parents=True)
        mask = nib.Nifti1Image(np.ones((3, 3, 2), dtype=np.uint8), np.eye(4))
        mask.header.set_xyzt_units('mm')
        nib.save(mask, folder / 'H5_12_mask.nii.gz')
        sys.exit(0)
    if sys.argv[2] == 'partial':
        populate_partial(Path(sys.argv[1]))
        sys.exit(0)
    if sys.argv[2] == 'named':
        populate_named(Path(sys.argv[1]))
        sys.exit(0)
    populate(Path(sys.argv[1]), int(sys.argv[2]))
