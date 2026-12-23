"""Strict local identity projections for clinic tables. Never match names or trim IDs."""
from __future__ import annotations

from collections import defaultdict
from pathlib import PurePosixPath
import re

from dicom_stack import digest

SITE = re.compile(r'^(?:center|centre|site|hospital|institution|中心|医院|院区)|(?:医院|院区|中心)$', re.I)
CENTER_FIELDS = {'center', 'centre', 'site', 'hospital', 'center_id', 'site_id', '中心', '中心编号', '医院', '院区'}
VISIT_FIELDS = {'visit', 'visit_id', 'timepoint', 'session', '访视', '访视编号', '时间点'}
# Only these headers explicitly identify the DICOM tag. Legacy patient_id
# remains a research-group key. Never reinterpret it because a join failed.
DICOM_KEYS = ('patientid', 'dicom_patient_id', 'dicom patientid', 'dicom_patientid')
SITE_LABELS = {'labels', 'label', '标签', '分组', '结局', '病例表'}
CLINICAL_NAMES = {'clinical', 'clinical_labels', 'clinical_data', 'outcome', 'outcomes',
                  '临床资料', '临床数据', '临床标签', '临床信息', '结局表'}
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
    return key, (site, visit)


def patient_reference(root, patient):
    """Compare table PatientID across sites locally without returning conflicting IDs."""
    return digest(str(root), 'table-patient', patient)


class ClinicalIndex:
    """Resolve exact, unique keys. Never merge image groups or use names."""

    def __init__(self, data, root):
        self.root = root
        self.cases = {r['id']: r for r in data['cases'] if r['id'] != '未分组'}
        self.level = data.get('centerLevel', 0)
        self.local = defaultdict(list)
        self.patients = defaultdict(list)
        for key, case in self.cases.items():
            if case.get('absent'):
                continue
            if case.get('center') and self.level:
                # A collection or dataset split can precede the actual site.
                self.local[(case['center'], '/'.join(key.split('/')[self.level:]))].append(key)
            if case.get('patientId') and not case.get('identityConflict') and case.get('patientKey'):
                self.patients[patient_reference(root, case['patientId'])].append(key)
            for blocked in case.get('conflictPatientKeys', ()):
                self.patients[blocked].append(key)

    def resolve(self, evidence, key):
        site, visit = evidence.scopes[key]
        prefix = evidence.prefix or site
        local = key[len(prefix) + 1:] if prefix else key
        if evidence.id_column in DICOM_KEYS:
            # A PatientID is not a study ID. A repeated ID needs an explicit
            # site or visit that eliminates every other candidate.
            patient = local[:-(len(visit) + 1)] if visit else local
            choices = []
            for cid in self.patients.get(patient_reference(self.root, patient), ()):
                c = self.cases[cid]
                if evidence.prefix and not cid.startswith(evidence.prefix + '/'):
                    continue
                if site and self.level and site != c.get('center'):
                    continue
                if visit and (cid.count('/') <= self.level or not cid.endswith('/' + visit)):
                    continue
                choices.append(cid)
            if len(choices) != 1 or self.cases[choices[0]].get('identityConflict'):
                return None
            return choices[0], 'dicom', site
        if key in self.cases:
            case = self.cases[key]
            if site and case.get('center') and case['center'] != site:
                return None
            return key, 'center' if prefix else 'id', site
        if site and not evidence.prefix:
            choices = self.local.get((site, local), ())
            if len(choices) == 1:
                return choices[0], 'center', site
            if (not self.level and local.count('/') == int(bool(visit))
                    and local in self.cases and not self.cases[local].get('absent')):
                # The full group key already exists at the root. A center
                # column can describe that group, but cannot split or merge it.
                return local, 'table_center', site
        return None


def center_evidence(data, tables):
    """Support an unfamiliar top-level site by exact, independent table keys.

    Require at least one delivered full group in every directory. Never use
    values, PatientID, missing roster rows or a nested table to infer its scope.
    The filename-only layout probe has no access to this information.
    """
    groups = {c['id'] for c in data['cases'] if not c['absent'] and c['id'] != '未分组'}
    if not groups or any('/' not in cid for cid in groups):
        return 0
    roots = {cid.split('/', 1)[0] for cid in groups}
    matched = set()
    for table in tables:
        if table.prefix or table.id_column in DICOM_KEYS:
            continue
        for key, (site, _) in table.scopes.items():
            if site and key in groups and key.startswith(site + '/'):
                matched.add(key)
    if len(matched) < 2 or {key.split('/', 1)[0] for key in matched} != roots:
        return 0
    return len(matched)


def site_scope(data, layout, tables=()):
    """Use a declared layer, or a single unambiguous site layer above the case."""
    layout = layout or {}
    ids = [r['id'].split('/') for r in data['cases'] if not r['absent'] and r['id'] != '未分组']
    level = layout.get('centerLevel')
    if level is None and ids:
        candidates = [i + 1 for i in range(min(map(len, ids)) - 1)
                      if i + 1 not in [layout.get('splitLevel'), layout.get('labelLevel')]
                      and all(SITE.search(parts[i]) for parts in ids)]
        level = candidates[0] if len(candidates) == 1 else 0
        if not candidates and 1 not in (layout.get('splitLevel'), layout.get('labelLevel')):
            matched = center_evidence(data, tables)
            if matched:
                level = 1
                data['centerEvidenceGroups'] = matched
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
    if sum(map(len, grouped.values())) > MAX_SITE_TABLES:
        data['warnings'].append('中心病例表过多，已暂停中心表的自动关联。')
        return
    for (sid, prefix), names in sorted(grouped.items(), key=lambda row: row[0][1]):
        for name in sorted(names):
            yield sid, prefix, name
