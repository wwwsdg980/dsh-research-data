"""Apply the existing case reviewer to the active files of a saved dataset."""
from __future__ import annotations

from collections import defaultdict
from copy import deepcopy
import threading

from cli import _TableEvidence, _match_csv, discover_table, read_roster
from dicom_stack import digest
from ra_core import file_stamp, member
from scan import scan


def cached_reviewer(review, root, groups, cache, layout, required, mask_for):
    """Reuse only raw per-case checks. Labels, decisions and cohorts are replayed later."""
    keys = {}
    lock = threading.Lock()
    for cid, entries in groups.items():
        files = []
        for rel, fmt in sorted(entries):
            item = root.members[rel]
            files.append((rel, fmt, item['source'], item['path'], item['stamp'], item['sha256']))
            cache['caseByFile'][rel] = cid
        keys[cid] = digest('case-v1', cid, files, layout, required, mask_for)

    def evaluate(root, cid, *args):
        key = keys[cid]
        found = cache['previous'].get(key)
        if found is None:
            found = review(root, cid, *args)
        else:
            with lock:
                cache['reused'] += 1
        with lock:
            cache['checked'][key] = found
        return deepcopy(found)
    return evaluate


def _tables(root, arg, notes):
    tables = []
    expected = set()
    roster = False
    index = arg['sourceIndex']
    column = arg.get('labelColumn') or ''
    for n, source in enumerate(index['sources']):
        if source['kind'] == 'result':
            continue
        folder = root.sources[source['id']]
        fallback, evidence = [], _TableEvidence()
        name = arg.get('manifest') if n == 0 else ''
        if name:
            ids, fields, _ = read_roster(folder, name, column, evidence=evidence)
            is_roster = True
        else:
            name, is_roster, ids, fields, _ = discover_table(folder, column if not n else '', notes,
                                                            fallback=fallback, evidence=evidence)
        if is_roster:
            roster = True
            expected.update(ids)
        if name or fallback:
            tables.append((source['id'], folder, name, fields, evidence, fallback))
    return tables, sorted(expected) if roster else None


def _join(root, data, tables, expected, files):
    fields, names, matched, conflicts = [], [], defaultdict(dict), set()
    columns, origins, nonbinary = {}, defaultdict(list), set()
    notes = data['warnings']
    members = {(f['source'], f['path']): f for f in files if f['format'] == 'table'}
    for sid, folder, name, labels, evidence, fallback in tables:
        if fallback:
            name, labels, _, evidence = _match_csv(folder, fallback, data['cases'], notes)
        if not name:
            continue
        ref = members.get((sid, name))
        if not ref:
            ref = next((v for (source, path), v in members.items()
                        if sid == source and folder / path == folder / name), None)
            if ref:
                name = ref['path']
        if not ref or ref['stamp'] != evidence.stamp or ref['stamp'] != file_stamp(member(folder, name)):
            raise ValueError('病例表已更新，请重新比较数据来源。')
        names.append(name)
        for field in labels:
            k = field.casefold()
            if k not in columns:
                columns[k] = field
                fields.append(field)
        for key, values in evidence.values.items():
            row = matched[key]
            origins[key].append(dict(source=sid, path=name))
            for field, value in zip(labels, values):
                col = columns[field.casefold()]
                if value is not None and value not in ('0', '1'):
                    nonbinary.add(col)
                if value is not None and row.get(col) not in (None, value):
                    conflicts.add((key, col))
                if value is not None:
                    row[col] = value

    data.update(manifestName=names[0] if names else '', isRoster=expected is not None,
                expectedCount=len(expected) if expected is not None else None,
                labelFields=fields, labelCount=0, binaryFields=[f not in nonbinary for f in fields])
    roster = set(expected or [])
    for case in data['cases']:
        key = case['id']
        if expected is not None:
            case['outsideRoster'] = key not in roster
            if case['outsideRoster'] and not any(x['code'] == 'extra_case' for x in case['issues']):
                case['issues'].append(dict(code='extra_case', message='应收名单外的资料，请确认编号。'))
        if key not in matched:
            continue
        case['tableSources'] = origins[key]
        if not fields:
            continue
        data['labelCount'] += 1
        conflict = [f for f in fields if (key, f) in conflicts]
        if conflict:
            case['labelConflicts'] = conflict
            case['issues'].append(dict(code='label_conflict', message='多份表格取值冲突，暂不采用：' + '、'.join(conflict)))
        values = [matched[key].get(field) if field not in conflict else None for field in fields]
        case['tableLabels'] = [v is not None for v in values]
        # These values stay on the local machine and in the user's own manifests.
        case['tableValues'] = values
        missing = [f for f, v in zip(fields, values) if v is None and f not in conflict]
        if missing:
            case['issues'].append(dict(code='missing_label', message='病例表缺少填写值：' + '、'.join(missing)))


def dataset_scan(root, arg, progress):
    notes = []
    tables, expected = _tables(root, arg, notes)
    cache = dict(previous=arg.get('reuse', {}), checked={}, reused=0, caseByFile={})
    data = scan(root, arg.get('required', []), arg.get('maskFor', ''), expected,
                layout=arg.get('layout'), progress=progress, reviewable=True,
                local_identity=True, case_cache=cache, replay_layout=arg.get('replayLayout') is True)
    data['warnings'].extend(notes)
    _join(root, data, tables, expected, arg['sourceIndex']['files'])
    data['cache'] = cache['checked']
    data['reused'] = cache['reused']
    data['caseByFile'] = cache['caseByFile']
    return data
