"""Contract test only. Write a square on a synthetic grid, never infer a clinical ROI."""
from pathlib import Path
import argparse
import hashlib
import json
import os
import nibabel as nib
import numpy as np


def generate(job, output):
    assert job['schema'] == 'dsh-research-data/segmentation-input/v1'
    assert 'LOCAL_IMAGING_MOCK_KEY' not in os.environ
    for task in job['tasks']:
        assert 'labels' not in task and 'patientId' not in task
        src = task['files']
        for f in src:
            assert hashlib.sha256(Path(f['absolutePath']).read_bytes()).hexdigest() == f['sha256']
        if task['format'] == 'DICOM':
            import pydicom
            planes = [pydicom.dcmread(f['absolutePath'], stop_before_pixels=True) for f in src]
            assert all(p.PatientID == 'LOCAL_PATIENT_ONLY' for p in planes)
            assert [int(p.InstanceNumber) for p in planes] == [3, 2, 1]
            shape = (int(planes[0].Columns), int(planes[0].Rows), len(planes))
            affine = np.diag([-0.75, -1.25, 2.5, 1])
            affine[:3, 3] = [-12, 36, 40]
        else:
            base = nib.load(src[0]['absolutePath'])
            assert base.shape == (96, 112, 12)
            affine, shape = base.affine, base.shape
        dest = output / task['output']
        dest.parent.mkdir(parents=True, exist_ok=True)
        mask = np.zeros(shape, dtype=np.uint8)
        mask[29:35, 14:21, 1] = 1
        image = nib.Nifti1Image(mask, affine)
        image.header.set_xyzt_units('mm')
        nib.save(image, dest)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--input', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    generate(json.loads(args.input.read_text(encoding='utf-8')), args.output)
