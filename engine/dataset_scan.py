"""Apply the existing case reviewer to the active files of a saved dataset."""
from __future__ import annotations

from collections import defaultdict
from copy import deepcopy
from clinical_tables import ClinicalIndex, site_scope, site_tables
import threading

from cli import _TableEvidence, _match_csv, discover_table, read_roster
from dicom_stack import digest
from ra_core import file_stamp, member
from scan import scan, table_counts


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
        keys[cid] = digest('case-v2', cid, files, layout, required, mask_for)

    def evaluate(root, cid, *args):
        key = keys[cid]
        found = cache['previous'].get(key)
        if found is None or (found.get('identityConflict') and 'conflictPatientKeys' not in found):
            found = review(root, cid, *args)
        else:
            with lock:
                cache['reused'] += 1
        with lock:
            cache['checked'][key] = found
        return deepcopy(found)
    return evaluate


def _tables(folders, sources, arg, notes):
    tables = []
    expected = set()
    roster = False
    column = arg.get('labelColumn') or ''
    for n, source in enumerate(sources):
        if source['kind'] == 'result':
            continue
        folder = folders[source['id']]
        fallback, evidence = [], _TableEvidence(scoped=True)
        name = arg.get('manifest') if n == 0 else ''
        if name:
            ids, fields, _ = read_roster(folder, name, column, evidence=evidence)
            is_roster = True
        elif arg.get('discover', True) or n:
            name, is_roster, ids, fields, _ = discover_table(folder, column if not n else '', notes,
                                                            fallback=fallback, evidence=evidence)
        else:
            continue
        if is_roster:
            roster = True
            expected.update(ids)
        if name or fallback:
            tables.append((source['id'], folder, name, fields, evidence, fallback))
    return tables, sorted(expected) if roster else None


def _join(folders, sources, data, tables, expected, files, arg):
    layout = arg.get('layout')
    namespace = folders[sources[0]['id']]
    prefixes = site_scope(data, layout)
    index = ClinicalIndex(data, namespace)
    notes = data['warnings']
    # Select root tables before trying to interpret unfamiliar site names.
    # A table below an unconfirmed site must not confirm its own scope.
    for j, (sid, folder, name, labels, evidence, fallback) in enumerate(tables):
        if fallback:
            name, labels, _, evidence = _match_csv(folder, fallback, data['cases'], notes, scoped=True, index=index)
            tables[j] = (sid, folder, name, labels, evidence, [])
    if not prefixes:
        selected = (t[4] for t in tables if t[2])
        prefixes = site_scope(data, layout, selected)
        if prefixes:
            index = ClinicalIndex(data, namespace)
    if prefixes and arg.get('discover', True) and not arg.get('manifest'):
        for sid, prefix, filename in site_tables(data, prefixes, {s['id']: s for s in sources}, files):
            folder = folders[sid]
            evidence = _TableEvidence(scoped=True, prefix=prefix)
            try:
                path = member(folder, filename)
                _, labels, _ = read_roster(path.parent, path.name, automatic=True, evidence=evidence)
            except (OSError, ValueError):
                data['warnings'].append('有中心病例表无法核对，请检查中心、编号和表头。')
                continue
            if labels:
                tables.append((sid, folder, filename, labels, evidence, []))
    fields, names, matched, conflicts = [], [], defaultdict(dict), set()
    cells = defaultdict(list)
    entries = defaultdict(list)
    unmatched = 0
    columns, origins, nonbinary = {}, defaultdict(list), set()
    members = {(f['source'], f['path']): f for f in files if f['format'] == 'table'}
    for sid, folder, name, labels, evidence, _ in tables:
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
        for j, field in enumerate(labels):
            k = field.casefold()
            if k not in columns:
                columns[k] = field
                fields.append(field)
            if any(values[j] not in (None, '0', '1') for values in evidence.values.values()):
                nonbinary.add(columns[k])
        for key, values in evidence.values.items():
            resolved = index.resolve(evidence, key)
            if not resolved:
                unmatched += 1
                continue
            cid, basis, site = resolved
            origin = dict(source=sid, path=name, row=evidence.lines[key], sheet=evidence.sheet,
                          key=evidence.id_column, basis=basis)
            entries[cid].append((origin, labels, values, site))

    for key, items in entries.items():
        case = index.cases[key]
        sites = {site for _, _, _, site in items if site}
        if len(sites) > 1:
            unmatched += len(items)
            notes.append('不同中心的表格记录指向同一组影像，未自动采用这些记录。')
            continue
        if sites and not case.get('center') and (arg.get('layout') or {}).get('centerLevel') != 0:
            case['center'] = next(iter(sites))
            case['centerBasis'] = 'table'
        for origin, labels, values, _ in items:
            row = matched[key]
            origins[key].append(origin)
            cells[key].append(dict(**origin, fields=labels, values=values))
            for field, value in zip(labels, values):
                col = columns[field.casefold()]
                if value is not None and row.get(col) not in (None, value):
                    conflicts.add((key, col))
                if value is not None:
                    row[col] = value

    if unmatched:
        notes.append(f'有 {unmatched} 行病例表未匹配到完整的病例编号，未按同名或尾号合并。')
    data.update(tableCount=len(names), tableFormats=table_counts(names), unmatchedTableRows=unmatched,
                manifestName=names[0] if names else '', isRoster=expected is not None,
                expectedCount=len(expected) if expected is not None else None,
                labelFields=fields, labelCount=0, binaryFields=[f not in nonbinary for f in fields])
    roster = set(expected or [])
    for case in data['cases']:
        case.pop('conflictPatientKeys', None)
        key = case['id']
        if expected is not None:
            case['outsideRoster'] = key not in roster
            if case['outsideRoster'] and not any(x['code'] == 'extra_case' for x in case['issues']):
                case['issues'].append(dict(code='extra_case', message='应收名单外的资料，请确认编号。'))
        if key not in matched:
            continue
        case['tableSources'] = origins[key]
        case['cellEvidence'] = cells[key]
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
    sources = arg['sourceIndex']['sources']
    tables, expected = _tables(root.sources, sources, arg, notes)
    cache = dict(previous=arg.get('reuse', {}), checked={}, reused=0, caseByFile={})
    data = scan(root, arg.get('required', []), arg.get('maskFor', ''), expected,
                layout=arg.get('layout'), progress=progress, reviewable=True,
                local_identity=True, case_cache=cache, replay_layout=arg.get('replayLayout') is True)
    data['warnings'].extend(notes)
    _join(root.sources, sources, data, tables, expected, arg['sourceIndex']['files'], arg)
    data['cache'] = cache['checked']
    data['reused'] = cache['reused']
    data['caseByFile'] = cache['caseByFile']
    return data


def local_scan(root, arg, progress):
    """The ephemeral report and a subsequent save must interpret the same cells."""
    folders, sources = {'local': root}, [{'id': 'local', 'kind': 'base'}]
    notes, names = [], []
    tables, expected = _tables(folders, sources, arg, notes)
    manifest = tables[0][2] if tables else ''
    data = scan(root, arg.get('required', []), arg.get('maskFor', ''), expected,
                choices=arg.get('choices') or {}, manifest=manifest, layout=arg.get('layout'),
                expected_layout_hash=arg.get('expectedLayoutHash'), progress=progress,
                reviewable=arg.get('reviewable') is True, local_identity=True,
                record_evidence=True, tables=names, notify=progress if arg.get('progress') else None)
    data['warnings'].extend(notes)
    if manifest:
        names.append(manifest)
    files = [dict(source='local', path=p, format='table', stamp=file_stamp(member(root, p)))
             for p in sorted(names)]
    _join(folders, sources, data, tables, expected, files, arg)
    data['tableStamps'] = [[f['path'], f['stamp']] for f in files]
    if data['labelFields'] and any(c.get('identityConflict') and c.get('tableLabels') for c in data['cases']):
        data['warnings'].append("部分标签仅按清单编号匹配，组内患者身份仍有冲突，请勿据此认定患者归属。")
    return data
