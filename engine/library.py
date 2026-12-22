"""Local index storage. Only the host supplies the library directory.

The dataset revision and immutable manifests are committed together. A stale
session can read its previous view but cannot overwrite a newer revision.
"""
from __future__ import annotations

import json
import os
from contextlib import closing
from pathlib import Path
import sqlite3
import stat
import uuid
import zlib

from ra_core import ensure_unlinked

SCHEMA = """
CREATE TABLE IF NOT EXISTS datasets(
 id TEXT PRIMARY KEY, name TEXT NOT NULL, key TEXT UNIQUE NOT NULL,
 version INTEGER NOT NULL, modified TEXT NOT NULL, overview TEXT NOT NULL, body BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS snapshots(
 id TEXT PRIMARY KEY, dataset TEXT NOT NULL REFERENCES datasets(id),
 version INTEGER NOT NULL, name TEXT NOT NULL, created TEXT NOT NULL, body BLOB NOT NULL);
CREATE INDEX IF NOT EXISTS by_dataset ON snapshots(dataset);
CREATE TABLE IF NOT EXISTS changes(
 dataset TEXT NOT NULL REFERENCES datasets(id), version INTEGER NOT NULL,
 created TEXT NOT NULL, event TEXT NOT NULL, detail BLOB NOT NULL,
 PRIMARY KEY(dataset, version));
"""


def _pack(obj):
    return zlib.compress(json.dumps(obj, ensure_ascii=False, allow_nan=False, separators=(',', ':')).encode(), 3)


def _unpack(data):
    return json.loads(zlib.decompress(data))


def _database(folder, write):
    base = Path(folder)
    if not base.is_absolute() or '..' in base.parts or str(base).startswith(('\\\\', '//')) or base == base.parent:
        raise ValueError('本地数据集存储目录无效。')
    for p in [*reversed(base.parents), base]:
        try:
            if not stat.S_ISDIR(ensure_unlinked(p).st_mode):
                raise ValueError('本地数据集存储目录无效。')
        except FileNotFoundError:
            if not write:
                return
            p.mkdir(mode=0o700, exist_ok=True)
            ensure_unlinked(p)
    file = base / 'library.sqlite3'
    for f in (file, Path(str(file)+'-journal'), Path(str(file)+'-wal'), Path(str(file)+'-shm')):
        if os.path.lexists(f):
            st = ensure_unlinked(f)
            if not stat.S_ISREG(st.st_mode) or st.st_nlink != 1:
                raise ValueError('本地数据集索引文件无效。')
    if not write and not file.exists():
        return
    if not file.exists():
        flags = os.O_CREAT | os.O_EXCL | os.O_WRONLY
        try:
            os.close(os.open(file, flags, 0o600))
        except FileExistsError:
            ensure_unlinked(file)
    return file


def _commit(db, arg):
    record = arg['record']
    key, name = str(uuid.UUID(record['id'])), record['name'].strip()
    if not name or not name.isprintable() or len(name) > 96:
        raise ValueError('请使用 1 至 96 个可见字符为数据集命名。')
    old, version = arg['expected'], record['version']
    if type(old) is not int or old < 0 or version != old+1 or record['id'] != key:
        raise ValueError('数据集版本不匹配。')
    db.execute('BEGIN IMMEDIATE')
    prior = db.execute('SELECT version FROM datasets WHERE id=?', (key,)).fetchone()
    if (prior[0] if prior else 0) != old:
        raise ValueError('数据集已由其他会话更新，请重新打开后再试。')
    when = record['updatedAt']
    try:
        db.execute('''INSERT INTO datasets(id,name,key,version,modified,overview,body) VALUES(?,?,?,?,?,?,?)
          ON CONFLICT(id) DO UPDATE SET version=excluded.version, modified=excluded.modified,
          overview=excluded.overview, body=excluded.body, name=excluded.name, key=excluded.key''',
                   (key, name, name.casefold(), version, when, json.dumps(record['overview']), _pack(record)))
    except sqlite3.IntegrityError:
        raise ValueError('已有同名数据集。请打开已有数据集，或使用其他名称。') from None
    db.execute('INSERT INTO changes VALUES(?,?,?,?,?)',
               (key, version, when, arg['event'], _pack(arg.get('detail', {}))))
    if arg.get('snapshot'):
        snap = arg['snapshot']
        if snap['datasetId'] != key or snap['datasetVersion'] != old:
            raise ValueError('快照与数据集版本不一致。')
        db.execute('INSERT INTO snapshots VALUES(?,?,?,?,?,?)',
                   (str(uuid.UUID(snap['id'])), key, old, snap['name'], when, _pack(snap)))
    db.commit()
    return version


def library(arg):
    action = arg['action']
    try:
        file = _database(arg['folder'], action == 'commit')
        if not file:
            if action == 'list':
                return []
            raise ValueError('未找到已保存的数据集。')
        with closing(sqlite3.connect(file, timeout=8)) as db:
            db.execute('PRAGMA foreign_keys=ON')
            db.execute('PRAGMA trusted_schema=OFF')
            if action == 'commit':
                db.executescript(SCHEMA)
                return _commit(db, arg)
            if action == 'list':
                return [dict(id=row[0], name=row[1], version=row[2], updatedAt=row[3], **json.loads(row[4]))
                        for row in db.execute('SELECT id,name,version,modified,overview FROM datasets ORDER BY modified DESC,id')]
            key = arg.get('datasetId')
            if action == 'version':
                row = db.execute('SELECT version FROM datasets WHERE id=?', (key,)).fetchone()
                if not row:
                    raise ValueError('未找到已保存的数据集。')
                return row[0]
            if action == 'load':
                row = (db.execute('SELECT body FROM datasets WHERE id=?', (key,)) if key else
                       db.execute('SELECT body FROM datasets WHERE key=?', (arg['name'].strip().casefold(),))).fetchone()
                if not row:
                    raise ValueError('未找到已保存的数据集。')
                return _unpack(row[0])
            if action == 'changes':
                return [dict(version=r[0], createdAt=r[1], event=r[2], detail=_unpack(r[3]))
                        for r in db.execute('''SELECT version,created,event,detail FROM changes
                            WHERE dataset=? ORDER BY version DESC LIMIT 100''', (key,))]
            if action == 'snapshot':
                row = db.execute('SELECT body FROM snapshots WHERE id=? AND dataset=?',
                                 (arg['snapshotId'], key)).fetchone()
                if not row:
                    raise ValueError('当前数据集没有这份快照。')
                return _unpack(row[0])
    except (sqlite3.Error, OSError, zlib.error, json.JSONDecodeError):
        raise ValueError('本机数据集索引无法读写，原记录未被替换。请检查目录权限或数据库。') from None
    raise ValueError('不支持的数据集存储操作。')
