"""Create two synthetic CT instances for the disposable DSH chat test."""
from pathlib import Path
import sys

from pydicom.dataset import FileDataset, FileMetaDataset
from pydicom.uid import CTImageStorage, ExplicitVRLittleEndian


def write_series(folder: Path, number: str, description: str):
    folder.mkdir(parents=True)
    for index in (1, 2):
        path = folder / f"slice{index}.dcm"
        meta = FileMetaDataset()
        meta.TransferSyntaxUID = ExplicitVRLittleEndian
        ds = FileDataset(path, {}, file_meta=meta, preamble=bytes(128))
        ds.SOPClassUID = CTImageStorage
        ds.SOPInstanceUID = f"{folder.name}.{index}"
        ds.StudyInstanceUID = "1.2.840.3.4.5"
        ds.SeriesInstanceUID = folder.name
        ds.PatientName = "Synthetic^NeverSend"
        ds.PatientID = "LOCAL_PATIENT_ONLY"
        ds.Modality = "CT"
        ds.SeriesNumber = number
        ds.SeriesDescription = description
        ds.InstanceNumber = index
        ds.save_as(path, enforce_file_format=True)


if __name__ == "__main__":
    write_series(Path(sys.argv[1]), sys.argv[2], sys.argv[3])
