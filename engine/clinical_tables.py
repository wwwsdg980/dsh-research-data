"""Strict local identity projections for clinic tables. Never match names or trim IDs."""
from __future__ import annotations

from collections import defaultdict
from pathlib import PurePosixPath
import re

SITE = re.compile(r'^(?:center|centre|site|hospital|institution|中心|医院|院区)|(?:医院|院区|中心)$', re.I)
CENTER_FIELDS = {'center', 'centre', 'site', 'hospital', 'center_id', 'site_id', '中心', '中心编号', '医院', '院区'}
VISIT_FIELDS = {'visit', 'visit_id', 'timepoint', 'session', '访视', '访视编号', '时间点'}
MAX_SITE_TABLES = 64


def scope_columns(header):
    def find(names):
        columns = [j for j, h in enumerate(header) if h in names]
        if len(columns) > 1:
            raise ValueError('病例表有多个中心列或访视列，无法确定唯一的匹配依据。')
        return columns[0] if columns else None
    return find(CENTER_FIELDS), find(VISIT_FIELDS)


def scoped_key(key, row, columns, prefix):
    """A table below a center is confined to its own directory, including across deliveries."""
    def cell(index):
        if index is None:
            return ''
        value = row[index] if index < len(row) else None
        name = str(value).strip() if value is not None else ''
        if (not name or name in {'.', '..'} or len(name) > 128
                or not name.isprintable() or any(c in name for c in '/\\:')):
            raise ValueError('病例表的中心或访视编号为空或不规范。')
        return name
    site, visit = map(cell, columns)
    if site and prefix and site != prefix.split('/')[-1]:
        raise ValueError('表中中心与所在目录不一致。')
    if any(part in ('', '.', '..') for part in key.split('/')) or '\\' in key or ':' in key:
        raise ValueError('病例表编号不规范。')
    base = prefix or site
    if base and not key.startswith(base + '/'):
        key = base + '/' + key
    if visit and not key.endswith('/' + visit):
        key += '/' + visit
    return key


def site_scope(data, layout):
    """Use a declared layer, or a single unambiguous site layer above the case."""
    layout = layout or {}
    ids = [r['id'].split('/') for r in data['cases'] if not r['absent'] and r['id'] != '未分组']
    level = layout.get('centerLevel')
    if level is None and ids:
        candidates = [i + 1 for i in range(min(map(len, ids)) - 1)
                      if i + 1 not in [layout.get('splitLevel'), layout.get('labelLevel')]
                      and all(SITE.search(parts[i]) for parts in ids)]
        level = candidates[0] if len(candidates) == 1 else 0
    if not level:
        return set()
    prefixes = set()
    for case in data['cases']:
        parts = case['id'].split('/')
        if len(parts) <= level:
            continue
        prefix = '/'.join(parts[:level])
        if any(not f['path'].startswith(prefix + '/') for f in case['images'] + case['masks']):
            continue
        case['center'] = parts[level - 1]
        if not case['absent']:
            prefixes.add(prefix)
    if prefixes:
        data['centerLevel'] = level
    return prefixes


def site_tables(data, prefixes, sources, files):
    grouped = defaultdict(list)
    for f in files:
        if f['format'] != 'table' or '/' not in f['path']:
            continue
        source = sources[f['source']]
        if source['kind'] == 'result':
            continue
        parts = PurePosixPath(f['path']).parent.parts
        prefix = '/'.join(parts[source.get('stripLevels', 0):])
        if prefix in prefixes:
            grouped[(source['id'], prefix)].append(f['path'])
    if len(grouped) > MAX_SITE_TABLES:
        data['warnings'].append('中心病例表过多，已暂停中心表的自动关联。')
        return
    for (sid, prefix), names in sorted(grouped.items(), key=lambda row: row[0][1]):
        for name in sorted(names):
            yield sid, prefix, name
