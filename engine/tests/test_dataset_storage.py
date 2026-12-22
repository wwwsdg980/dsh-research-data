"""Offline checks for the dataset library and virtual source boundary."""
import os
from pathlib import Path
import sys
from uuid import uuid4

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from cli import run
from ra_core import member
from source_index import virtual_root


def library(root, action, **options):
    return run(dict(op='library', folder=str(root), action=action, **options))


def source(root, kind='base'):
    return dict(root=str(root), id=str(uuid4()), kind=kind)


def inventory(*sources, **options):
    return run(dict(op='sourceIndex', sources=list(sources), **options))


def record(name='本地研究'):
    return dict(id=str(uuid4()), name=name, version=1, updatedAt='2026-01-01', overview=dict(total=3))


def test_atomic_dataset_storage_and_snapshot_rollback(tmp_path):
    root = tmp_path / 'index'
    assert library(root, 'list') == [] and not root.exists()
    first = record()
    key = first['id']
    assert library(root, 'commit', record=first, event='create', expected=0) == 1
    assert library(root, 'load', name=first['name']) == first
    with pytest.raises(ValueError, match='其他会话'):
        library(root, 'commit', record=first, event='create', expected=0)
    with pytest.raises(ValueError, match='同名'):
        library(root, 'commit', record=record(), event='create', expected=0)
    next_version = dict(first, version=2)
    snapshot = dict(id=str(uuid4()), datasetId=key, name='演示', datasetVersion=1)
    with pytest.raises(ValueError, match='快照'):
        library(root, 'commit', record=next_version, event='snapshot', expected=1,
                snapshot=dict(snapshot, datasetId=str(uuid4())))
    assert library(root, 'version', datasetId=key) == 1
    assert len(library(root, 'changes', datasetId=key)) == 1
    library(root, 'commit', record=next_version, event='snapshot', expected=1, snapshot=snapshot)
    assert library(root, 'snapshot', datasetId=key, snapshotId=snapshot['id']) == snapshot
    with pytest.raises(ValueError, match='快照'):
        library(root, 'snapshot', datasetId=str(uuid4()), snapshotId=snapshot['id'])
    assert [e['version'] for e in library(root, 'changes', datasetId=key)] == [2, 1]


def test_library_rejects_linked_database_without_touching_target(tmp_path):
    root = tmp_path / 'db'
    root.mkdir()
    data = tmp_path / 'data.nii'
    data.write_bytes(b'do-not-edit')
    os.link(data, root / 'library.sqlite3')
    with pytest.raises(ValueError, match='索引文件'):
        library(root, 'commit', record=record(), event='create', expected=0)
    assert data.read_bytes() == b'do-not-edit'


def test_evidence_scope_overlap_and_unchanged_fast_path(tmp_path):
    first = tmp_path / 'raw'
    directory = first / 'case'
    directory.mkdir(parents=True)
    image = directory / 'MR.nii'
    image.write_bytes(b'abc')
    sid = source(first)
    initial = inventory(sid)
    item, = initial['files']
    assert item['path'] == 'case/MR.nii'
    (first / 'notes.txt').write_text('unrelated')
    (directory / 'notes.csv').write_text('not a root table')
    assert inventory(sid)['treeHash'] == initial['treeHash']
    with pytest.raises(ValueError, match='包含'):
        inventory(sid, source(directory, 'delivery'))
    stamp = image.stat()
    image.write_bytes(b'xyz')
    os.utime(image, ns=(stamp.st_atime_ns, stamp.st_mtime_ns))
    updated = inventory(sid, prior=initial['files'], strong=True)
    assert updated['treeHash'] != initial['treeHash']
    result = run(dict(op='verifyMembers', sources=[sid], files=initial['files']))
    assert result == dict(modified=1, unavailable=0, unchanged=0)


def test_virtual_namespace_checks_both_bindings_and_source_stamps(tmp_path):
    first = tmp_path / 'raw'
    first.mkdir()
    image = first / 'T2.nii.gz'
    image.write_bytes(b'header')
    sid = source(first)
    inventory0 = inventory(sid)
    file = dict(inventory0['files'][0], status='active', logical='kept/T2.nii.gz')
    data = dict(sources=[sid], files=[file], treeHash=inventory0['treeHash'])
    root = virtual_root(data)
    assert member(root, file['logical']) == image
    for illegal in ['T2.nii.gz', '../T2.nii.gz', 'kept/../T2.nii.gz', 'C:/elsewhere']:
        with pytest.raises(ValueError):
            member(root, illegal)
    with pytest.raises(ValueError):
        virtual_root(dict(data, files=[file, file]))
    with pytest.raises(ValueError):
        member(virtual_root(dict(data, files=[dict(file, path='../other')])), file['logical'])
    image.write_bytes(b'a-new-file')
    with pytest.raises(ValueError):
        member(root, file['logical'])
    image.unlink()
    assert run(dict(op='verifyMembers', sources=[sid], files=[file]))['unavailable'] == 1


def test_results_ignore_incidental_tables_and_dicoms(tmp_path):
    (tmp_path / 'incoming.csv').write_text('id,label\nA,1')
    (tmp_path / 'incoming.dcm').write_bytes(b'not a result')
    (tmp_path / 'mask.nii').write_bytes(b'synthetic')
    assert {f['format'] for f in inventory(source(tmp_path))['files']} == {'table', 'DICOM', 'NIfTI'}
    assert [f['format'] for f in inventory(source(tmp_path, 'result'))['files']] == ['NIfTI']
