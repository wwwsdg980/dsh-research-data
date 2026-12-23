"""Create paired and deliberately misregistered synthetic CT series."""
import json
from pathlib import Path
import sys

import nibabel as nib
import numpy as np
from pydicom.dataset import FileDataset, FileMetaDataset
from pydicom.uid import CTImageStorage, ExplicitVRLittleEndian


def write_series(folder: Path, number: str, description: str, *, shifted: bool, phantom=None):
    folder.mkdir(parents=True)
    rows, cols = (48, 64) if phantom is None else phantom[0][0].shape
    dx, dy, dz = 0.75, 1.25, 2.5
    x0, y0, z0 = 12, -36, 40
    labels = np.zeros((cols, rows, 3), dtype=np.uint8)
    y = 34 if shifted else 14
    for z, x in enumerate((12, 32, 52)):
        # IPP goes up while filenames and InstanceNumber go down. A consumer
        # sorting lexically or by instance number swaps the outer slices.
        instance = 3 - z
        path = folder / f"slice{instance}.dcm"
        meta = FileMetaDataset()
        meta.TransferSyntaxUID = ExplicitVRLittleEndian
        ds = FileDataset(path, {}, file_meta=meta, preamble=bytes(128))
        ds.SOPClassUID = CTImageStorage
        ds.SOPInstanceUID = f"{folder.name}.{instance}"
        ds.StudyInstanceUID = "1.2.840.3.4.5"
        ds.FrameOfReferenceUID = "1.2.840.3.4.5.9"
        ds.SeriesInstanceUID = folder.name
        ds.PatientName = "Synthetic^NeverSend"
        ds.PatientID = "LOCAL_PATIENT_ONLY"
        ds.Modality = "CT"
        ds.SeriesNumber = number
        ds.SeriesDescription = description
        ds.InstanceNumber = instance
        ds.ImageType = ["ORIGINAL", "PRIMARY", "AXIAL"]
        ds.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
        ds.ImagePositionPatient = [x0, y0, z0 + z * dz]
        ds.PixelSpacing = [dy, dx]
        ds.SliceThickness = ds.SpacingBetweenSlices = dz
        ds.Rows, ds.Columns = rows, cols
        ds.PhotometricInterpretation = "MONOCHROME2"
        ds.SamplesPerPixel = 1
        ds.BitsAllocated, ds.BitsStored, ds.HighBit = 16, 12, 11
        ds.PixelRepresentation = 0
        ds.RescaleSlope, ds.RescaleIntercept = 1, -1024
        ds.RescaleType = "HU"
        ds.WindowCenter, ds.WindowWidth = 50, 1000
        if phantom is None:
            pixels = np.full((rows, cols), 128, dtype="<u2")
            pixels[y-7:y+7, x-7:x+7] = 1832
            radius = 5 if z == 1 else 3
            labels[x-radius:x+radius, y-radius:y+radius, z] = 1
        else:
            pixels, foreground = phantom[z]
            labels[:, :, z] = foreground.T
        ds.PixelData = pixels.tobytes()
        ds.save_as(path, enforce_file_format=True)

    # Convert DICOM's LPS column, row and slice axes to NIfTI RAS in mm.
    # Both arrays have exactly the same shape as the CT. Only the second
    # origin differs, so an accidental shape-only check produces an overlay.
    affine = np.diag([-dx, -dy, dz, 1])
    affine[:3, 3] = [-x0 + (20 if shifted else 0), -y0, z0]
    mask = nib.Nifti1Image(labels, affine)
    mask.header.set_xyzt_units("mm")
    mask.set_sform(affine, code=1)
    mask.set_qform(affine, code=1)
    nib.save(mask, folder / ("shifted_mask.nii.gz" if shifted else "aligned_mask.nii.gz"))


if __name__ == "__main__":
    for i, series in enumerate(json.loads(sys.argv[2])):
        folder = Path(sys.argv[1]) / series["uid"]
        write_series(folder, series["number"], series["description"], shifted=i == 1)
        if i == 0:
            # The alternate mask contains only the last physical layer. Save it
            # in reversed slice order, retaining its original physical coordinates.
            original = nib.load(folder / "aligned_mask.nii.gz")
            values = np.asanyarray(original.dataobj).copy()
            values[:, :, :2] = 0
            flip = np.diag([1, 1, -1, 1])
            flip[2, 3] = 2
            sparse = nib.Nifti1Image(values[:, :, ::-1], original.affine @ flip)
            sparse.header.set_xyzt_units("mm")
            nib.save(sparse, folder / "sparse_mask.nii.gz")
            # These binary files have no confirmed Mask role. Keep their
            # foreground on different slices so every switch is observable.
            for name, z in (("瘤体", 0), ("瘤周5mm", 2)):
                pixels = np.asanyarray(original.dataobj).copy()
                pixels[:, :, np.arange(3) != z] = 0
                candidate = nib.Nifti1Image(pixels, original.affine)
                candidate.header.set_xyzt_units("mm")
                nib.save(candidate, folder / f"{name}.nii.gz")
        elif i == 1:
            # Same shape and a matching local name, but the origin differs.
            shifted = nib.load(folder / "shifted_mask.nii.gz")
            nib.save(shifted, folder / "瘤体.nii.gz")
