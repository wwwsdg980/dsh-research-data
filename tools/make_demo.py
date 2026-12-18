"""Build the fictional MR receipt examples using only numpy + nibabel.

Run with Python 3.10+ from any directory. No input data, network, or atlas is used.
These mathematical phantoms are for file-handling demonstrations only. They
are neither anatomically calibrated nor appropriate for clinical or ML use.
"""
from __future__ import annotations

import gzip
from pathlib import Path

import nibabel as nib
import numpy as np


DEST = Path(__file__).resolve().parents[1] / "demo-data"
SIZE = (176, 176, 25)
SPACING = (1.15, 1.15, 4.8)
SEED = 221731
SS = 2  # partial volumes at tissue interfaces


def grid_affine() -> np.ndarray:
    affine = np.diag([*SPACING, 1.0])
    affine[:3, 3] = -0.5 * (np.array(SIZE) - 1) * SPACING
    return affine


def save_volume(path: Path, values: np.ndarray, affine: np.ndarray) -> None:
    image = nib.Nifti1Image(values, affine)
    image.set_qform(affine, code=1)
    image.set_sform(affine, code=1)
    image.header.set_xyzt_units("mm")
    image.header["descrip"] = b"SYNTHETIC MR PHANTOM / software demonstration only"
    # Exclude filesystem timestamps and names from the gzip stream.
    with path.open("wb") as out:
        with gzip.GzipFile(fileobj=out, filename="", mode="wb", mtime=0, compresslevel=6) as stream:
            stream.write(image.to_bytes())


def reduce_xy(a):
    return a.reshape(SIZE[0], SS, SIZE[1], SS).mean(axis=(1, 3), dtype=np.float32)


def point_spread(a):
    for axis in (0, 1):
        a = 0.61 * a + 0.195 * (np.roll(a, 1, axis) + np.roll(a, -1, axis))
    return a


# Intensity pairs are synthetic T1-weighted / T2-weighted contrast.
TISSUE = np.array([
    (0, 0), (93, 78), (211, 131), (10, 10), (80, 65),  # air, skin, fat, bone, marrow
    (21, 228), (114, 114), (161, 75), (131, 102),      # CSF, cortex, white, deep grey
    (79, 74), (102, 161), (63, 217), (35, 232),         # dura, halo, focus, fluid
], dtype=np.float32)


def anatomy(x, y, z, phases, lesion_center):
    """Return tissue class, synthetic target and texture on a physical slice."""
    # Smooth, asymmetric 3D warp supplies subject-specific sulcal trajectories.
    s, c = np.sin, np.cos
    a, b, d, e, f, g = phases
    u = x + 3.0*s(y*.128 + z*.051 + a)*c(x*.124 + d) + 1.5*s((x+y)*.23 + z*.04 + b)
    v = y + 3.15*c(x*.102 + z*.072 + b)*s(y*.123 + e) + 1.6*s((x-y)*.247 + f + z*.062)
    w = z + 1.9*s(x*.103 + y*.04 + e) + 1.1*s(y*.157 + z*.07 + g)
    fine = s(.40*x + .27*y + .25*z + a)*c(.31*y - .21*x + d) + .55*c(.55*x - .33*y + f + z*.2)
    texture = 5.3*fine + 4*c(x*.17 + y*.07 + w*.14)*s(y*.155 + b)

    # Fat, cortical bone and diploic space. Positive y is anterior in RAS.
    head_r = np.sqrt((x / (80 - .032*y))**2 + ((y+2)/95)**2 + ((z+10)/88)**2)
    border = (1-head_r)*80 + .42*s(y*.22 + e) + .20*fine
    labels = np.zeros(x.shape, dtype=np.uint8)
    for cut, label in ((0, 1), (1.6, 2), (5.5, 3), (7.4, 4), (9.5, 3), (12.0, 9), (13, 5)):
        labels[border > cut] = label
    cavity = border > 12.6

    # Signed cortical depth, with a higher anterior skull base.
    floor = np.maximum(0, y+12)*np.maximum(0, -w-12)*.0085
    radius = np.sqrt((u / (67 - .037*v))**2 + ((v+2)/80)**2 + ((w+6-floor)/68)**2)
    depth = (1-radius)*67 - .5 + .50*fine
    rxy = np.sqrt(u*u + (.84*v)**2) + .001
    th = np.arctan2(u, .84*(v+2))
    # Cortical folds are warped variable-depth clefts lined with grey matter.
    phi = th + .037*s(.136*v + w*.092 + a) + .08*s(.168*depth - 5*th + e) + .052*c(.17*depth + 4*th + d + .07*w)
    arc = phi*14.5 + .46*s(8*th + .078*w + b) + .16*fine
    base = 17 + 5*s(5*th + .08*w + a) + 4*c(12*th - .035*w + d)
    fold = np.abs(s(arc)) * np.maximum(3.2, rxy/14.5)
    cleft = np.hypot(fold, np.maximum(depth-base, 0)) - (.64 + .17*c(.21*depth+f))
    # Short branches midway between long grooves.
    branch = np.abs(c(arc + .48*s(.25*depth + 5*th + e))) * np.maximum(3, rxy/14.5)
    shorter = np.hypot(branch, np.maximum(depth-6-4*c(8*th+.05*w+g), 0)) - .65
    outer = np.minimum(np.minimum(cleft, shorter), depth)
    # At the vertex, blend into transverse folds instead of a radial hub.
    vertex = np.abs(s(v*.22 + .8*s(.14*u + f) + .06*w + .12*fine))*4.6
    crown = np.maximum(vertex-.83, np.maximum(42-w, depth-14))
    outer = np.minimum(outer, crown)
    # Midline and paired lateral fissures.
    mid = np.abs(x + .6*s(y*.135 + a) + .2*fine)
    fissure = np.maximum(mid - .86 - .024*np.maximum(0, np.abs(y)-48),
                         31-np.abs(v)-.85*np.maximum(w-12, 0))
    lat = np.abs(u)
    side = np.maximum(np.abs(v - 12 + .71*(lat-40) + 3*s(u*.2 + b)) - 1.2,
                      np.maximum(38-lat, np.abs(w+9)-19))
    surface = np.minimum(outer, np.minimum(side, fissure))
    brain = cavity & (surface > 0)
    labels[brain] = 6
    labels[brain & (surface > 3.78+.54*fine)] = 7

    # Deep nuclei and capsules. Warping is attenuated close to the midline.
    tx = np.abs(.64*x + .36*u)
    ty = y*.7 + v*.3
    inside = cavity & (depth > 10)
    def deep(px, py, pz, rx, ry, rz, skew=0):
        return inside & (((tx-px+skew*(ty-py))/rx)**2 + ((ty-py)/ry)**2 + ((w-pz)/rz)**2 < 1)

    labels[deep(14, -8, -6, 9, 15, 13, .22)] = 8
    labels[deep(16, 12, -5, 6.1, 10, 12, .12)] = 8
    labels[deep(27, 2, -8, 6.3, 16, 14, .25)] = 8
    labels[deep(35, 2, -7, 1.5, 15, 14, .25)] = 6
    labels[deep(15, -28, -1, 19, 6, 10)] = 7
    # A pair of sweeping ventricular bodies terminating in tapered horns.
    knots = [-44, -37, -31, -23, -15, -5, 6, 14, 20, 24]
    center = np.interp(ty, knots, [19, 21, 22, 16, 9.6, 4.8, 3.1, 5.2, 11.3, 15.5]) + .22*fine
    width = np.interp(ty, knots, [0, 1.85, 5.0, 5.8, 4.3, 3.3, 2.8, 5, 4.4, 0], left=0, right=0)
    zv = (w-2.5+np.maximum(0, -ty-16)*.27 + np.maximum(0, ty-10)*.32) / 13
    lateral = (tx-center)**2 < width**2 * (1-zv**2)
    labels[inside & lateral] = 5
    labels[deep(0, -7, -11, 1.45, 11, 10)] = 5
    labels[deep(27, -14, -17, 2.4, 13, 5, .12)] = 5
    labels[deep(8, -12, -27, 20, 16, 12)] = 8

    # Posterior fossa, cerebellar folia, and orbits on inferior slices.
    cerebellum = ((lat-19)/29)**2 + ((v+42)/25)**2 + ((w+39)/21)**2 < 1
    leaf = c(.82*v + .008*(lat-18)**2 + .1*w + .33*fine)
    labels[cavity & cerebellum] = 6
    labels[cavity & cerebellum & (leaf > .48)] = 8
    labels[cavity & cerebellum & (leaf < -.87)] = 5
    labels[deep(0, -27, -35, 5.3, 5, 8)] = 5
    orbit = ((np.abs(x)-29)/12.2)**2 + ((y-58)/12)**2 + ((z+35)/12)**2
    labels[(border>2) & (orbit < 1.55)] = 2
    labels[(border>2) & (orbit < 1.18)] = 3
    labels[(border>2) & (orbit < 1)] = 12
    labels[(orbit < 1) & (y > 66)] = 8

    # Non-spherical synthetic focus. Only its core, not the halo, is labelled.
    cx, cy, cz, scale = lesion_center
    dist = np.sqrt(((x-cx)/11.4)**2 + ((y-cy)/13.7)**2 + ((z-cz)/14.5)**2)
    dist = dist / scale + .085*fine + .095*s(.31*x + .2*v + d) + .05*c(.39*y+b)
    target = (dist < 1) & cavity
    labels[(dist < 1.28) & brain] = 10
    labels[target] = 11
    labels[target & (dist < .45)] = 12
    return labels, target, texture


def phantom(number: int):
    rng = np.random.default_rng(SEED + number)
    phases = rng.uniform(0, 2*np.pi, 6).astype('f4')
    theta = rng.uniform(-.055, .055)
    side = -1 if number % 2 else 1
    focus = (side*rng.uniform(36, 40), rng.choice([-1, 1])*rng.uniform(13, 22),
             rng.uniform(-3, 3), rng.uniform(.85, 1.05))
    axis = ((np.arange(SIZE[0]*SS, dtype='f4')+.5)/SS - SIZE[0]/2)*SPACING[0]
    X, Y = np.meshgrid(axis, axis, indexing="ij")
    x = ((X*np.cos(theta) + Y*np.sin(theta))*rng.uniform(.976, 1.029)).astype('f4')
    y = ((Y*np.cos(theta) - X*np.sin(theta))*rng.uniform(.986, 1.025)).astype('f4')
    gain = (1 + .045*np.cos((x+y)*.04+phases[0]) + .04*np.sin(y*.045 + phases[3]))
    t1, t2, mask = [np.zeros(SIZE, dtype=np.uint8) for _ in range(3)]
    for k in range(SIZE[2]):
        z = (k-(SIZE[2]-1)/2)*SPACING[2]
        tissue, region, texture = anatomy(x, y, z, phases, focus)
        mask[:, :, k] = reduce_xy(region) >= .5
        for channel, vol in enumerate((t1, t2)):
            image = (TISSUE[tissue, channel] + texture)*gain
            signal = point_spread(reduce_xy(np.where(tissue, image, 0)))
            noisy = np.where(signal > 2, signal + rng.normal(0, 4.15, signal.shape), 0)
            vol[:, :, k] = np.rint(noisy).clip(0, 255).astype(np.uint8)
    return t1, t2, mask


def main():
    DEST.mkdir(parents=True, exist_ok=True)
    affine = grid_affine()
    for number in range(1, 9):
        case = DEST / f"P{number:03d}"
        case.mkdir(exist_ok=True)
        t1, t2, mask = phantom(number)
        if number != 3:
            save_volume(case/"T1.nii.gz", t1, affine)
        if number == 6:
            save_volume(case/"T2_a.nii.gz", t2, affine)
            # Same nominal grid, visibly different intensity realization.
            rng = np.random.default_rng(SEED + 600)
            second = np.where(t2 > 0, t2*.94 + rng.normal(0, 3, t2.shape), 0)
            save_volume(case/"T2_b.nii.gz", np.rint(second).clip(0, 255).astype(np.uint8), affine)
        else:
            save_volume(case/"T2.nii.gz", t2, affine)
        shifted = affine.copy()
        if number == 4:
            shifted[0, 3] += 11.5  # 10 voxels laterally, keeping identical shape.
        if number == 5:
            mask.fill(0)
        if number != 7:
            save_volume(case/"T2_mask.nii.gz", mask, shifted)
        print(case.name, flush=True)
    with (DEST/"expected.csv").open("w", encoding="utf-8", newline="") as roster:
        roster.write("case_id,group,outcome\n")
        for i in range(1, 10):
            roster.write(f"P{i:03d},{'A' if i%2 else 'B'},{'' if i == 7 else i%2}\n")


if __name__ == "__main__":
    main()
