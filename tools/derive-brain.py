#!/usr/bin/env python3
"""derive-brain.py: tools/data/icbm152-brain.obj, from the ICBM 152 template.

Run once, by hand; its output is committed and tools/make-brain.js reads that.
Not part of the site or of CI. It needs numpy, scipy, scikit-image and
fast-simplification, and the two tissue maps of the ICBM 152 2009a nonlinear
symmetric template (Copyright 1993-2004 Louis Collins, McConnell Brain Imaging
Centre, MNI, McGill University; see tools/data/ICBM152-LICENSE), which nilearn
ships as mni_icbm152_{gm,wm}_tal_nlin_sym_09a_converted.nii.gz.

  1. Grey plus white matter is the whole brain: cerebrum, cerebellum and stem.
  2. Sulci are filled to a floor FLOOR mm under the brain's outer hull. They
     run up to 30mm deep, and at this size a mesh spends all its vertices on
     walls nobody sees; the floor keeps the fold and drops the wall.
  3. Marching cubes, then quadric simplification to TRIS triangles. That
     removes vertices from flat runs first, so what is left sits on the folds.

Usage:  python3 tools/derive-brain.py <dir with the two maps> <out.obj>
"""
import gzip
import os
import struct
import sys

import fast_simplification
import numpy as np
from scipy import ndimage as nd
from skimage import measure

FLOOR = 5      # mm: how deep a sulcus is allowed to be
CLOSE = 7      # mm: gaps narrower than twice this count as sulci
TRIS = 2300    # the whole brain; about half of it faces any one view


def nifti(path):
    """A NIfTI-1 volume scaled to 0..1, and its voxel-to-mm matrix."""
    b = gzip.open(path).read()
    dim = struct.unpack('<8h', b[40:56])[1:4]
    dtype = {2: 'u1', 4: '<i2', 16: '<f4'}[struct.unpack('<h', b[70:72])[0]]
    off = int(struct.unpack('<f', b[108:112])[0])
    sform = np.array([struct.unpack('<4f', b[280 + 16 * i:296 + 16 * i]) for i in range(3)])
    a = np.frombuffer(b, dtype, offset=off, count=int(np.prod(dim)))
    a = a.reshape(dim, order='F').astype('f4')
    return a / a.max(), sform


def main(src, out):
    name = 'mni_icbm152_%s_tal_nlin_sym_09a_converted.nii.gz'
    gm, to_mm = nifti(os.path.join(src, name % 'gm'))
    wm, _ = nifti(os.path.join(src, name % 'wm'))
    s = nd.gaussian_filter(gm + wm, 0.8)
    lab, _ = nd.label(s > .55)
    pad = 16
    brain = np.pad(lab == np.argmax(np.bincount(lab.ravel())[1:]) + 1, pad)
    # The hull is a closing: grow by CLOSE, shrink by CLOSE.
    grown = nd.distance_transform_edt(~brain) <= CLOSE
    hull = (nd.distance_transform_edt(grown) > CLOSE) | brain
    brain = nd.binary_fill_holes(brain) | (nd.distance_transform_edt(hull) > FLOOR)
    v, t, _, _ = measure.marching_cubes(nd.gaussian_filter(brain.astype('f4'), .9), .5)
    v = (v - pad) @ to_mm[:, :3].T + to_mm[:, 3]
    v, t = fast_simplification.simplify(v.astype('f4'), t.astype('i4'), target_count=TRIS)
    with open(out, 'w') as f:
        f.write('# ICBM 152 2009a nonlinear symmetric brain, simplified by tools/derive-brain.py\n'
                '# Copyright (C) 1993-2004 Louis Collins, McConnell Brain Imaging Centre,\n'
                '# Montreal Neurological Institute, McGill University. See ICBM152-LICENSE.\n'
                '# mm: x right, y front, z up.\n')
        f.writelines('v %.1f %.1f %.1f\n' % tuple(p) for p in v)
        f.writelines('f %d %d %d\n' % tuple(q + 1) for q in t)
    print(len(v), 'vertices', len(t), 'triangles')


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
