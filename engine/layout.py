"""Interpret declarative NIfTI naming rules locally, without evaluating user code."""
import re
from numbered_layers import ordinal_code
from pathlib import PurePosixPath

from ra_core import (ALIASES, CASE_PATTERN, CASE_PREFIX, COLLECTION, MASK_TOKENS,
                     MODALITIES, PHASES, TIMEPOINT, acquisition, describe, file_subjects, file_visits,
                     filename_id, folder_series_identity, modality, role_words, series_scope, series_variant,
                     tokens, visit_key)


def series_case(parent, rules=None):
    """Keep visits separate. A known phase above a series UID is not a patient."""
    folders = parent.parent.parts
    level = rules.case if rules else 0

    def is_phase(index, name):
        return name.casefold() in PHASES or (rules and (index, name) in rules.phases)

    if level < 0 or level > len(folders):
        raise ValueError("序列 UID 目录不能作为病例编号。请把病例层设为其上一级，序列层设为 0。")
    if rules and rules.sequence not in (0, len(folders) + 1) and (
            rules.sequence > len(folders) or not is_phase(rules.sequence, folders[rules.sequence - 1])):
        raise ValueError("请确认序列 UID 目录上方的期相层级。")
    if level and any(not is_phase(i, name) and not TIMEPOINT.fullmatch(name)
                     for i, name in enumerate(folders[level:], level + 1)):
        raise ValueError("序列 UID 目录与病例层之间有未解释的目录，请核对病例层级。")
    return '/'.join(name for i, name in enumerate(folders, 1) if i <= level or not is_phase(i, name)) or '未分组'


def _token(value):
    if (not isinstance(value, str) or not 1 <= len(value) <= 64 or not value.isprintable()
            or re.search(r'[\s_\-./\\:<>|?*"]', value)):
        raise ValueError("别名和标注词必须是单个有效词。")
    return value.casefold()


def _level(spec, field, minimum=0):
    value = spec.get(field, 0)
    if type(value) is not int or not minimum <= value <= 12:
        raise ValueError("目录层级无效，请重新确认整理规则。")
    return value


def _scope(rule):
    level, folder = rule.get('level'), rule.get('folder')
    if (type(level) is not int or not 1 <= level <= 10 or not isinstance(folder, str)
            or not 1 <= len(folder) <= 255 or not folder.isprintable()
            or folder in {'.', '..'} or re.search(r'[/\\:]', folder)):
        raise ValueError("请按实际目录层和完整目录名限定范围。")
    return level, folder


def _corrections(spec, field, allowed):
    rules = spec.get(field, [])
    if not isinstance(rules, list) or len(rules) > 24:
        raise ValueError("目录或文件用途规则列表无效。")
    for rule in rules:
        if (not isinstance(rule, dict) or set(rule) - allowed or
                ('phase' in rule and rule['phase'] not in PHASES.values())):
            raise ValueError("请核对纠正规则的期相和适用范围。")
        yield rule


class Layout:
    def __init__(self, spec):
        if not isinstance(spec, dict) or set(spec) - {
            'caseLevel', 'labelLevel', 'sequenceLevel', 'splitLevel', 'aliases', 'maskTokens',
            'phaseRules', 'roleRules', 'pendingLevel', 'centerLevel'
        }:
            raise ValueError("目录整理规则无效。")
        self.case = _level(spec, 'caseLevel', -1)
        self.sequence = _level(spec, 'sequenceLevel')
        self.pending = _level(spec, 'pendingLevel')
        if self.pending and (self.sequence or self.case and self.pending != self.case + 1):
            raise ValueError("待核目录必须位于病例层之下。")
        self.label = _level(spec, 'labelLevel')
        split = _level(spec, 'splitLevel')
        self.split = split
        self.center = _level(spec, 'centerLevel')
        if self.center and (self.center in (self.label, split)
                            or 0 < self.case <= self.center or 0 < self.sequence <= self.center):
            raise ValueError("中心层应位于病例层之前，不能与标签、数据划分重合。")
        if split and (split == self.label or (self.case > 0 and split >= self.case)
                      or (self.sequence and split >= self.sequence)):
            raise ValueError("数据划分应在病例层之前，与分组标签分开。")
        if (self.case > 0 and (self.label >= self.case or 0 < self.sequence <= self.case)
                or 0 < self.sequence <= self.label):
            raise ValueError("请按标签、病例、序列的顺序指定目录层级。")
        aliases = spec.get('aliases', {})
        masks = spec.get('maskTokens', [])
        if (not isinstance(aliases, dict) or not isinstance(masks, list)
                or len(aliases) > 128 or len(masks) > 128):
            raise ValueError("序列别名或标注词列表无效。")
        self.masks = MASK_TOKENS.union(_token(term) for term in masks)
        self.collections = COLLECTION | self.masks
        self.aliases = ALIASES.copy()
        for term, canonical in aliases.items():
            token = _token(term)
            source = token.upper()
            if not isinstance(canonical, str) or canonical.upper() not in MODALITIES:
                raise ValueError("别名的目标必须是已支持的标准模态。")
            target = canonical.upper()
            existing = self.aliases.get(source, source if source in MODALITIES else target)
            if existing != target or token in self.collections:
                raise ValueError("序列别名与已有模态或标注词冲突。")
            self.aliases[source] = target
        if any(t.upper() in MODALITIES or t.upper() in self.aliases for t in self.masks):
            raise ValueError("标注词不能覆盖序列名。")
        self.phases, self.roles = {}, []
        fields = {'level', 'folder', 'phase'}
        for rule in _corrections(spec, 'phaseRules', fields):
            scope = _scope(rule)
            level, folder = scope
            if ('phase' not in rule or level in (self.case, self.label, self.center, split)
                    or (self.case > 0 and level < self.case)
                    or folder.casefold() in PHASES or TIMEPOINT.fullmatch(folder)
                    or self._role_dir(folder) or scope in self.phases):
                raise ValueError("目录期相与已有层级或含义冲突。")
            self.phases[scope] = rule['phase']
        for rule in _corrections(spec, 'roleRules', fields | {'word', 'role'}):
            scope = _scope(rule) if 'level' in rule or 'folder' in rule else None
            word, role = _token(rule.get('word')), rule.get('role')
            if role == 'roi_code' and (not re.fullmatch(r'[a-z]\d{1,2}', word, re.ASCII)
                                       or word.upper() in self.aliases or word.upper() in MODALITIES):
                raise ValueError("请提供明确的标注编号前缀，不能使用序列名称。")
            if role not in ('mask', 'image', 'roi_code') or ';' in word:
                raise ValueError("请明确文件词和用途。")
            self.roles.append((scope, word, rule.get('phase'), role))

    def phase(self, rel, description=''):
        mapped = (self.phases[key] for key in enumerate(PurePosixPath(rel).parent.parts, 1)
                  if key in self.phases) if self.phases else ()
        return acquisition(rel, description, mapped=mapped)

    def matching_roles(self, rel):
        if not self.roles:
            return []
        path = PurePosixPath(rel)
        words = role_words(re.sub(r'\.nii(?:\.gz)?$', '', path.name, flags=re.I))
        folders, phase = set(enumerate(path.parent.parts, 1)), self.phase(rel)
        return [r for r in self.roles if r[1] in words and (not r[0] or r[0] in folders)
                and (not r[2] or r[2] == phase)
                and (r[3] != 'roi_code' or (series_scope(rel) and r[1] == ordinal_code(rel)))]

    def role(self, rel):
        roles = {r[-1] for r in self.matching_roles(rel)}
        if len(roles) > 1:
            raise ValueError("同一文件的用途纠正相互冲突，请缩小范围。")
        return next(iter(roles), '')

    def validate_matches(self, files, empty):
        """Validate against the full inventory only, never a single review or preview."""
        if not (self.phases or self.roles):
            return
        phases, roles = set(self.phases), set(self.roles)
        for rel, fmt in files:
            if rel not in empty:
                phases.difference_update(enumerate(PurePosixPath(rel).parent.parts, 1))
                if fmt == 'NIfTI':
                    roles.difference_update(self.matching_roles(rel))
        if phases or roles:
            raise ValueError("纠正范围没有匹配到对应的目录或文件，请核对期相与文件用途。")

    def _role_dir(self, name):
        return (name.casefold() in self.collections or name.upper() in MODALITIES
                or name.upper() in self.aliases)

    def _subjects(self, stem, rel):
        return file_subjects(stem, self.aliases, self.masks.union(r[1] for r in self.matching_roles(rel) if r[3] != 'roi_code'))

    def _file_context(self, rel, cid):
        stem = re.sub(r'\.nii(?:\.gz)?$', '', PurePosixPath(rel).name, flags=re.I)
        parts = cid.casefold().split('/')
        subject = next((name for name in reversed(parts) if not TIMEPOINT.fullmatch(name)), '')
        ids = self._subjects(stem, rel)
        prefix = self._prefix(stem, rel)
        if prefix:
            ids.add(prefix)
        ids.discard(subject)
        visits = {visit_key(name) for name in parts if TIMEPOINT.fullmatch(name)}
        return frozenset(ids), tuple(v for v in file_visits(stem) if v not in visits)

    def dicom_compatible(self, rel, cid, study_date, patient):
        """Do not let an unrelated stack bypass the NIfTI identity and visit checks."""
        ids, visits = self._file_context(rel, cid)
        # _file_context removes visits shared by the path and filename for
        # NIfTI matching. Those dates still constrain the DICOM study itself.
        if study_date:
            folders = PurePosixPath(rel).parent.parts
            for level, name in enumerate(folders, 1):
                if name.isdigit() and (level == self.case or (not self.case and name == patient)):
                    continue  # A date-shaped subject ID is not a study date.
                if TIMEPOINT.fullmatch(name):
                    date = visit_key(name)
                    if date.isdigit() and date != study_date:
                        return False
        if patient:
            stem = re.sub(r'\.nii(?:\.gz)?$', '', PurePosixPath(rel).name, flags=re.I)
            named = self._subjects(stem, rel)
            if named and patient.casefold() not in named:
                return False
            if visits and patient.isdigit() and visits[0] == patient and stem.startswith(patient):
                visits = visits[1:]
        return not ids and all(v == study_date for v in visits)

    def pair_scope(self, rel, cid):
        """A broad automatic group may still contain distinct subjects or visits."""
        context = self._file_context(rel, cid)
        boundary = series_scope(rel)
        if self.pending and boundary is None:
            boundary = tuple(PurePosixPath(rel).parent.parts[:self.pending])
        elif not self.case and boundary is None:
            study = folder_series_identity(rel)
            if study:
                # A separate acquisition code must match together with its full parent.
                cid = study
            else:
                folders = PurePosixPath(rel.replace('\\', '/')).parent.parts
                boundary = tuple(name for level, name in enumerate(folders, 1)
                                 if level != self.sequence and not self._role_dir(name))
        if cid == '未分组':
            return None
        phase = self.phase(rel)
        return (cid, boundary, context, series_variant(rel),
                phase if phase != 'conflict' else rel)

    def _prefix(self, stem, rel):
        """Keep an apparent second ID, including arbitrary words before a series."""
        first = filename_id(stem, self.aliases, self.masks.union(r[1] for r in self.matching_roles(rel) if r[3] != 'roi_code'))
        words = tokens(stem)
        if CASE_PREFIX.match(first) or any(modality(word, aliases=self.aliases) for word in words[1:]):
            return first.casefold()
        return ''

    def describe(self, rel, extra=()):
        """Return the regular descriptor plus secondary ID evidence for the case."""
        role = self.role(rel)
        masks = self.masks
        if role == 'mask':
            masks = masks.union(r[1] for r in self.matching_roles(rel))
        cid, mod, mask, key = describe(rel, extra, aliases=self.aliases, mask_tokens=masks)
        if role == 'image' and mask:
            raise ValueError("纠正的影像用途与已有标注词冲突。")
        uid_parent = series_scope(rel)
        if uid_parent:
            # DICOM instance/segmentation numbers are not secondary case IDs.
            # Pairing also requires the same series directory in scan and preview.
            return (series_case(uid_parent, self), mod, mask, key), ''
        parts = PurePosixPath(rel.replace('\\', '/')).parts
        folders = parts[:-1]
        stem = re.sub(r'\.nii(?:\.gz)?$', '', parts[-1], flags=re.I)
        if self.sequence:
            if len(folders) < self.sequence:
                raise ValueError("文件缺少指定的序列目录层，请重新确认整理规则。")
            directory = folders[self.sequence - 1]
            mod = modality(directory, extra, self.aliases)
            hints = {self.aliases.get(t.upper(), t.upper()) for t in tokens(stem)} & MODALITIES
            if directory.casefold() in PHASES or (self.sequence, directory) in self.phases:
                mod = modality(stem, extra, self.aliases)
            elif not mod or hints - {mod}:
                raise ValueError("序列目录无法识别或与文件名冲突，请核对层级与别名。")
            prefix = CASE_PREFIX.match(directory)
            if prefix and not self._role_dir(prefix[1]):
                raise ValueError("序列目录包含病例编号，请重新核对层级。")
            mask = mask or bool(set(tokens(directory)) & self.masks)
        source = ''
        if self.case == -1:
            first = filename_id(stem, self.aliases, masks, extra)
            if not first or self._role_dir(first) or first.casefold() in {'case', 'patient', 'subject', 'sub'}:
                raise ValueError("文件名首段缺少明确的病例编号，请核对病例层级。")
            parents = [name for level, name in enumerate(folders, 1)
                       if level != self.sequence and not self._role_dir(name)]
            cid = '/'.join([*parents, first])
        elif self.case > 0:
            if len(folders) < self.case:
                raise ValueError("文件缺少指定的病例目录层。")
            case = folders[self.case - 1]
            if self._role_dir(case) or (TIMEPOINT.fullmatch(case) and not case.isdigit()):
                raise ValueError("病例层指向序列、标注或访视目录，请重新指定。")
            group = list(folders[:self.case])
            for level, name in enumerate(folders[self.case:], self.case + 1):
                if (level == self.sequence or self._role_dir(name) or name.casefold() in PHASES
                        or (level, name) in self.phases):
                    continue
                if TIMEPOINT.fullmatch(name):
                    group.append(name)
                elif level == self.pending and level == len(folders):
                    # Preserve the entire path as a pairing boundary.
                    continue
                else:
                    # Unknown subfolders may be independent cases. Do not pool
                    # them merely because their volumes share a physical grid.
                    raise ValueError("指定的病例层下仍有未解释的子目录，请核对病例层级。")
            cid = '/'.join(group)
            prefix = self._prefix(stem, rel)
            if prefix and prefix != case.casefold():
                source = prefix
                if (CASE_PATTERN.fullmatch(case) and CASE_PATTERN.fullmatch(prefix)
                        and not re.fullmatch(r'[0-9]{6,}', source)):
                    raise ValueError("病例目录与文件编号冲突，不能合并。")
        return (cid, mod, mask, key), source
