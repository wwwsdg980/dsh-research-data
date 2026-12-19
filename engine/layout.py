"""Interpret declarative NIfTI naming rules locally, without evaluating user code."""
import re
from pathlib import PurePosixPath

from ra_core import (ALIASES, CASE_PATTERN, CASE_PREFIX, COLLECTION, MASK_TOKENS,
                     MODALITIES, PHASES, TIMEPOINT, acquisition, describe, folder_series_identity, modality,
                     series_scope, series_variant, tokens)


def series_case(parent, rules=None):
    """Keep visits separate. A known phase above a series UID is not a patient."""
    folders = parent.parent.parts
    level = rules.case if rules else 0
    if level < 0 or level > len(folders):
        raise ValueError("序列 UID 目录不能作为病例编号。请把病例层设为其上一级，序列层设为 0。")
    if rules and rules.sequence not in (0, len(folders) + 1) and (
            rules.sequence > len(folders) or folders[rules.sequence - 1].casefold() not in PHASES):
        raise ValueError("请确认序列 UID 目录上方的期相层级。")
    if level and any(name.casefold() not in PHASES and not TIMEPOINT.fullmatch(name)
                     for name in folders[level:]):
        raise ValueError("序列 UID 目录与病例层之间有未解释的目录，请核对病例层级。")
    return '/'.join(name for i, name in enumerate(folders) if i < level or name.casefold() not in PHASES) or '未分组'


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


class Layout:
    def __init__(self, spec):
        if not isinstance(spec, dict) or set(spec) - {
            'caseLevel', 'labelLevel', 'sequenceLevel', 'splitLevel', 'aliases', 'maskTokens'
        }:
            raise ValueError("目录整理规则无效。")
        self.case = _level(spec, 'caseLevel', -1)
        self.sequence = _level(spec, 'sequenceLevel')
        self.label = _level(spec, 'labelLevel')
        split = _level(spec, 'splitLevel')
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

    def _role_dir(self, name):
        return (name.casefold() in self.collections or name.upper() in MODALITIES
                or name.upper() in self.aliases)

    def pair_scope(self, rel, cid):
        """A broad automatic group may still contain distinct subjects or visits."""
        boundary = series_scope(rel)
        if not self.case and boundary is None:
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
        phase = acquisition(rel)
        return cid, boundary, series_variant(rel), (phase if phase != 'conflict' else rel)

    def _prefix(self, stem):
        """Keep an apparent second ID, including arbitrary words before a series."""
        match = CASE_PREFIX.match(stem)
        if match:
            first = match[1].casefold()
        else:
            words = tokens(stem)
            if not any(modality(word, aliases=self.aliases) for word in words[1:]):
                return ''
            first = words[0]
        if self._role_dir(first) or first in {'volume', 'original', 'raw', 'restored', 'scan'}:
            return ''
        return first

    def describe(self, rel, extra=()):
        """Return the regular descriptor plus secondary ID evidence for the case."""
        cid, mod, mask, key = describe(rel, extra, aliases=self.aliases, mask_tokens=self.masks)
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
            if directory.casefold() in PHASES:
                mod = modality(stem, extra, self.aliases)
            elif not mod or hints - {mod}:
                raise ValueError("序列目录无法识别或与文件名冲突，请核对层级与别名。")
            prefix = CASE_PREFIX.match(directory)
            if prefix and not self._role_dir(prefix[1]):
                raise ValueError("序列目录包含病例编号，请重新核对层级。")
            mask = mask or bool(set(tokens(directory)) & self.masks)
        source = ''
        if self.case == -1:
            first = re.split(r'[_\-. ]+', stem)[0]
            if not first or self._role_dir(first) or first.casefold() in {'case', 'patient', 'subject', 'sub'}:
                raise ValueError("文件名首段缺少明确的病例编号，请核对病例层级。")
            parents = [name for level, name in enumerate(folders, 1)
                       if level != self.sequence and not self._role_dir(name)]
            cid = '/'.join([*parents, first])
        elif self.case > 0:
            if len(folders) < self.case:
                raise ValueError("文件缺少指定的病例目录层。")
            case = folders[self.case - 1]
            if self._role_dir(case) or TIMEPOINT.fullmatch(case):
                raise ValueError("病例层指向序列、标注或访视目录，请重新指定。")
            group = list(folders[:self.case])
            for level, name in enumerate(folders[self.case:], self.case + 1):
                if level == self.sequence or self._role_dir(name) or name.casefold() in PHASES:
                    continue
                if TIMEPOINT.fullmatch(name):
                    group.append(name)
                else:
                    # Unknown subfolders may be independent cases. Do not pool
                    # them merely because their volumes share a physical grid.
                    raise ValueError("指定的病例层下仍有未解释的子目录，请核对病例层级。")
            cid = '/'.join(group)
            prefix = self._prefix(stem)
            if prefix and prefix != case.casefold():
                source = prefix
                if (CASE_PATTERN.fullmatch(case) and CASE_PATTERN.fullmatch(prefix)
                        and not re.fullmatch(r'[0-9]{6,}', source)):
                    raise ValueError("病例目录与文件编号冲突，不能合并。")
        return (cid, mod, mask, key), source
