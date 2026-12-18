#!/usr/bin/env python3
"""
trace-face.py: a wireframe image to the stage 5 face mesh, as RUNS OF INK
with a depth on every wire.

It replaces trace-mesh.js, which joined skeleton junctions with STRAIGHT
segments and planarised the result. That held on the open parts of the face
and fell apart everywhere a face is a face: the eye rings, the lips and the
nose profile are lines two or three source pixels apart, so straight
segments through them crossed, got rejected, and left a triangulated tangle
where the reference has concentric loops. This one draws the ink itself:

  1. upscale 6x (cubic), then a Sato ridge filter at a sigma near the line
     width. Thresholding plain darkness merges two lines that sit closer than
     their blur. A ridge filter answers "is this the centre of a line", so
     adjacent lines stay apart, and faint lines (the far side of the face,
     seen through it) register at the same threshold as dark ones.
  2. skeletonise, then prune leaf runs shorter than --spur, and repeat.
  3. read the skeleton as a graph (skan): nodes are run ends, clustered
     within --merge; every run is one wire.
  4. smooth each run's pixel staircase and simplify it (RDP, --rdp). The
     points a run keeps become degree-2 vertices, so the curve survives as
     short straight segments.
  5. bridge dangling ends to a node straight ahead, within --gap.
  6. FIT what cannot be traced (see FEATURES and STRIP): the eyes, the
     nostril and the mouth as loops round a slit, the column down the nose's
     profile as lines parallel to the silhouette. Each replaces the trace
     inside it, and every traced line reaching it is carried across as a
     spoke. Then, where runs are still crowded (--crowd-r / --crowd-n),
     rungs shorter than --rung are dropped, and runs are rejoined into whole
     curves wherever a line continues smoothly through a node.
  7. DEPTH per wire, 0 (back) .. 9 (front):
       - the face is read as a shell bulging toward the viewer, nearest at
         --near (a fraction of the bounding box, between the near eye and
         the nose). Depth falls off as a sphere would: sqrt(1 - (r/R)^2).
       - lines the source draws FAINT are the far side seen through the
         mask. Their median darkness is measured along the run, and below
         --faint they go to the back, whatever the shell says.

Output: three JS strings for js/neural-bg.js. XY holds vertices in the
0..100 box the other graphs use (y down). E holds edges. D holds one depth
digit per edge.

Usage:  python3 tools/trace-face.py input.png [--crop-bottom 256] [--svg out.svg]

The shipped data is `--crop-bottom 256` on the 225x280 reference with every
other option at its default. FEATURES' starting guesses are in that image's
pixels, so a different reference needs them re-read off it.

Dev-only, like everything in tools/, and the only Python tool there, because it
leans on scikit-image's ridge filter and skeletoniser and on skan's skeleton
graph. Install those with:  pip install numpy scipy scikit-image skan opencv-python-headless
Nothing here ships.
"""

import argparse, json, sys
import numpy as np, cv2
from scipy.ndimage import gaussian_filter, map_coordinates
from scipy.optimize import minimize
from scipy.spatial import cKDTree
from skimage.filters import sato
from skimage.morphology import skeletonize, remove_small_objects
from skan import Skeleton


def paths_of(sk):
    s = Skeleton(sk)
    return [s.path_coordinates(i)[:, ::-1].astype(float) for i in range(s.n_paths)]


def run_len(p):
    return float(np.sum(np.hypot(*np.diff(p, axis=0).T))) if len(p) > 1 else 0.0


def rdp(pts, tol):
    if len(pts) < 3:
        return pts
    a, b = pts[0], pts[-1]
    d = b - a
    L = np.hypot(*d) or 1e-9
    dist = np.abs(d[0] * (pts[:, 1] - a[1]) - d[1] * (pts[:, 0] - a[0])) / L
    i = int(np.argmax(dist))
    if dist[i] > tol:
        return np.vstack([rdp(pts[:i + 1], tol)[:-1], rdp(pts[i:], tol)])
    return np.vstack([a, b])


def ridge_skeleton(src, S, sig, thr):
    up = cv2.resize(src, None, fx=S, fy=S, interpolation=cv2.INTER_CUBIC).astype(np.float32) / 255
    r = sato(up, sigmas=[sig], black_ridges=True)
    r /= r.max()
    return up, r, skeletonize(remove_small_objects(r > thr, max_size=20 * S))


def prune(sk, spur):
    for _ in range(4):
        ps = paths_of(sk)
        ends = {}
        for p in ps:
            for q in (tuple(p[0]), tuple(p[-1])):
                ends[q] = ends.get(q, 0) + 1
        img, changed = sk.copy(), False
        for p in ps:
            a, b = ends[tuple(p[0])], ends[tuple(p[-1])]
            if ((a == 1) != (b == 1)) and run_len(p) < spur:
                tip = p[0] if a == 1 else p[-1]
                for x, y in list(p[1:-1]) + [tip]:
                    img[int(y), int(x)] = False
                changed = True
        sk = skeletonize(img)
        if not changed:
            break
    return sk


def build(ps, merge, gap):
    # Nodes: run ends, clustered. A junction is a small blob of skeleton pixels,
    # and a run shorter than `merge` is part of that blob, not a wire.
    ends = np.array([q for p in ps for q in (p[0], p[-1])])
    parent = list(range(len(ends)))

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i
    for i, j in cKDTree(ends).query_pairs(merge):
        parent[find(i)] = find(j)
    for k, p in enumerate(ps):
        if run_len(p) < merge:
            parent[find(2 * k)] = find(2 * k + 1)
    groups = {}
    for i in range(len(ends)):
        groups.setdefault(find(i), []).append(i)
    nid, nodes = {}, []
    for mem in groups.values():
        for m in mem:
            nid[m] = len(nodes)
        nodes.append(ends[mem].mean(0))

    runs, seen = [], set()
    for k, p in enumerate(ps):
        u, v = nid[2 * k], nid[2 * k + 1]
        L = run_len(p)
        if (u == v and L < 4 * merge) or L < merge:
            continue
        q = p.copy()
        for _ in range(3):                       # smooth the pixel staircase
            if len(q) > 4:
                q[1:-1] = 0.25 * q[:-2] + 0.5 * q[1:-1] + 0.25 * q[2:]
        q[0], q[-1] = nodes[u], nodes[v]
        key = (min(u, v), max(u, v), round(L / 4))
        if key in seen:
            continue
        seen.add(key)
        runs.append([u, v, q])

    # Bridge a dangling end to the node straight ahead of it: the ink broke
    # where two lines nearly touch, not where the mesh ends.
    pos = np.array(nodes)
    deg = np.zeros(len(nodes), int)
    for u, v, _ in runs:
        deg[u] += 1
        deg[v] += 1
    for u in np.where(deg == 1)[0]:
        for a, b, q in runs:
            if a == u:
                d = q[0] - q[min(3, len(q) - 1)]
                break
            if b == u:
                d = q[-1] - q[max(-4, -len(q))]
                break
        d = d / (np.hypot(*d) or 1)
        best = None
        for w in range(len(nodes)):
            vec = pos[w] - pos[u]
            L = np.hypot(*vec)
            if w == u or L < 1 or L > gap:
                continue
            cos = (vec @ d) / L
            if cos >= 0.85 and (best is None or L * (2 - cos) < best[0]):
                best = (L * (2 - cos), w)
        if best:
            runs.append([u, best[1], np.vstack([pos[u], pos[best[1]]])])
    return nodes, runs


def crowded(runs, radius, count):
    """Which runs sit where the trace is crowded: `count` or more run
    midpoints within `radius`. That is where the source's lines converge (the
    profile, the brow over the nose) and where short rungs are tangle."""
    mids = np.array([q[len(q) // 2] for _, _, q in runs])
    T = cKDTree(mids)
    return [len(T.query_ball_point(m, radius)) >= count for m in mids]


def declutter(nodes, runs, rung, dense=None):
    """Drop short rungs, then rejoin what they leave into whole curves.

    Where the source packs lines two or three pixels apart (the far eye, the
    lips) the skeleton breaks every long curve into pieces and ties
    neighbouring curves together with rungs a pixel or two long: that is the
    tangle, not the drawing. A run shorter than `rung` whose BOTH ends keep
    two other runs is removed, shortest first, so no line is left dangling.
    Every node left with exactly two runs is then dissolved, and the two
    joined end to end, so a lip line or an eye ring becomes ONE curve that
    the final smoothing can bend rather than a chain of kinked pieces.
    """
    deg = np.zeros(len(nodes), int)
    for u, v, _ in runs:
        deg[u] += 1
        deg[v] += 1
    order = sorted(range(len(runs)), key=lambda k: run_len(runs[k][2]))
    keep = [True] * len(runs)
    for k in order:
        u, v, q = runs[k]
        if run_len(q) >= rung:
            break
        if u != v and deg[u] >= 3 and deg[v] >= 3 and (dense is None or dense[k]):
            keep[k] = False
            deg[u] -= 1
            deg[v] -= 1
    runs = [r for r, ok in zip(runs, keep) if ok]

    # Join through degree-2 nodes.
    inc = {}
    for k, (u, v, _) in enumerate(runs):
        inc.setdefault(u, []).append(k)
        inc.setdefault(v, []).append(k)
    alive = [True] * len(runs)
    runs = [[u, v, np.asarray(q)] for u, v, q in runs]
    for n, ks in list(inc.items()):
        ks = [k for k in inc[n] if alive[k]]
        if len(ks) != 2 or ks[0] == ks[1]:
            continue
        a, b = ks
        ua, va, qa = runs[a]
        ub, vb, qb = runs[b]
        if ua == n:
            ua, va, qa = va, ua, qa[::-1]          # make qa end at n
        if ub != n:
            ub, vb, qb = vb, ub, qb[::-1]          # make qb start at n
        # Only where the line CONTINUES. Two runs meeting at a sharp turn
        # are two lines, and joining them makes a sawtooth that smoothing
        # then rounds into a blob.
        da = qa[-1] - qa[max(0, len(qa) - 7)]
        db = qb[min(len(qb) - 1, 6)] - qb[0]
        if da @ db < 0.34 * (np.hypot(*da) * np.hypot(*db) + 1e-9):
            continue
        runs[a] = [ua, vb, np.vstack([qa, qb[1:]])]
        alive[b] = False
        inc[vb] = [a if k == b else k for k in inc[vb]]
        inc[n] = []
    return [r for r, ok in zip(runs, alive) if ok]


def finish(q, tol, sigma):
    """Smooth a whole curve (ends pinned), then simplify it."""
    q = np.asarray(q, float)
    closed = len(q) > 3 and np.hypot(*(q[0] - q[-1])) < 1e-6
    if len(q) > 5 and sigma > 0:
        r = int(3 * sigma)
        w = np.exp(-0.5 * (np.arange(-r, r + 1) / sigma) ** 2)
        w /= w.sum()
        if closed:
            body = q[:-1]
            pad = np.vstack([body[-r:], body, body[:r]])
            sm = np.stack([np.convolve(pad[:, i], w, 'valid') for i in (0, 1)], 1)
            q = np.vstack([sm, sm[:1]])
        else:
            pad = np.vstack([np.repeat(q[:1], r, 0), q, np.repeat(q[-1:], r, 0)])
            sm = np.stack([np.convolve(pad[:, i], w, 'valid') for i in (0, 1)], 1)
            # Pin the ends, and fade the smoothing in over the first few
            # points so a curve still leaves its junction on its own line.
            t = np.clip(np.minimum(np.arange(len(q)), np.arange(len(q))[::-1]) / max(1, r), 0, 1)[:, None]
            q = q * (1 - t) + sm * t
    return rdp(q, tol)


# ── Loop systems: the features the source is too small to trace ──────────
#
# The eyes, the nostril and the mouth are each a SLIT ringed by loops and
# crossed by spokes, the standard edge flow of a face mesh, and in the
# source their lines sit 2-3 pixels apart, overlapping the see-through back
# lines. No tracer recovers them from that. (The near eye traces cleanly on its
# own, but its rings are crowded enough that declutter would thin them, and a
# fitted near eye matches its fitted twin.) So they are FITTED instead: a
# ring model (centre, half-length, half-height, angle, bend, ring step) is
# placed at a starting guess (source pixels, read off the reference) and
# moved by Nelder-Mead to sit on the ridge filter's response. Only the parts
# inside the face's silhouette count, because the rest is behind the nose.
#
#   name, (cx, cy, a, b, angle, bend, da, db), rings, margin
#
# `margin` is how far past the outermost ring the trace is cleared (source
# pixels). The nostril's is wide because the crease of the nose's wing runs
# off it to the right and traces as the same tangle.
FEATURES = [
    ('near eye', (128, 121, 15, 4.0, 0.0, 0, 3.0, 2.5), 4, 1.2),
    ('far eye', (64, 118, 9, 2.5, 0.0, 0, 2.5, 2.2), 4, 1.2),
    ('nostril', (92, 183, 12, 3.0, -0.05, 0, 2.5, 2.0), 3, 5.0),
    ('mouth', (92, 209, 27, 2.0, 0.12, 0, 2.5, 2.5), 4, 1.2),
]


def ring_curves(p, K, T=72):
    cx, cy, a, b, th, bend, da, db = p
    t = np.linspace(0, 2 * np.pi, T, endpoint=False)
    c, s = np.cos(th), np.sin(th)
    out = []
    for k in range(K):
        ak, bk = a + k * da, b + k * db
        x = ak * np.cos(t)
        y = bk * np.sin(t) + bend * (x / max(ak, 1e-3)) ** 2 * (1 + 0.15 * k)
        out.append(np.stack([cx + c * x - s * y, cy + s * x + c * y], 1))
    return out


def fit_feature(p0, K, ridge, sil, S):
    Rs = gaussian_filter(ridge, 2.0)

    def score(p):
        pts = np.vstack(ring_curves(p, K)) * S
        v = map_coordinates(Rs, [pts[:, 1], pts[:, 0]], order=1, mode='constant')
        m = map_coordinates(sil, [pts[:, 1], pts[:, 0]], order=0, mode='constant') > 0
        return -(v[m].mean() if m.any() else 0)
    best = np.array(p0, float)
    for _ in range(3):
        best = minimize(score, best, method='Nelder-Mead',
                        options=dict(maxiter=3000, xatol=0.01, fatol=1e-5)).x
    return best


def silhouette(up):
    ink = (up < 0.85).astype(np.uint8)
    sil = cv2.morphologyEx(ink, cv2.MORPH_CLOSE,
                           cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (31, 31)))
    ff = sil.copy()
    cv2.floodFill(ff, np.zeros((sil.shape[0] + 2, sil.shape[1] + 2), np.uint8), (0, 0), 1)
    sil = (sil | (1 - ff)).astype(np.float32)
    return cv2.erode(sil, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5)))


def install(nodes, runs, curves, closed, region, clip, S, protect=frozenset()):
    """Put a fitted system of curves in place of the traced runs it covers.

    `curves` are sampled at matching indices, innermost first; `region` is
    the polygon they replace. A traced run is dropped inside the region, and
    a run that crosses into it is cut at the boundary and joined to the
    OUTERMOST curve, then carries on inward as a spoke through every curve at
    that index: in a quad mesh the lines that reach a loop system are its
    spokes. `clip(pts)` says which points may be drawn; the rest is dropped.
    Runs whose id() is in `protect` pass through untouched.
    """
    K, T = len(curves), len(curves[0])

    def node(pt):
        nodes.append(np.asarray(pt, float))
        return len(nodes) - 1

    def inreg(pts):
        return np.array([cv2.pointPolygonTest(region, (float(x), float(y)), False) >= 0
                         for x, y in pts])

    def gap(a, b):
        return min(abs(a - b), T - abs(a - b)) if closed else abs(a - b)

    attach, kept = set(), []
    for u, v, q in runs:
        if id(q) in protect:
            kept.append([u, v, q])
            continue
        m = inreg(q)
        if not m.any():
            kept.append([u, v, q])
            continue
        if m.all():
            continue
        i = 0
        while i < len(q):
            if m[i]:
                i += 1
                continue
            j = i
            while j < len(q) and not m[j]:
                j += 1
            piece = q[i:j]
            ends = [u if i == 0 else None, v if j == len(q) else None]
            for e, pt in ((0, piece[0]), (1, piece[-1])):
                if ends[e] is None:
                    jx = int(np.argmin(np.hypot(*(curves[-1] - pt).T)))
                    attach.add(jx)
                    ends[e] = ('ring', jx)
            if run_len(piece) > 4 * S / 6:
                kept.append([ends[0], ends[1], piece])
            i = j
    # Spoke stations: the attach points, thinned so lines arriving at the same
    # place share one spoke. An open system also has a station at each end.
    J = []
    for jx in sorted(attach | (set() if closed else {0, T - 1})):
        if not J or gap(jx, J[-1]) > 2:
            J.append(jx)
    if closed and len(J) > 1 and gap(J[-1], J[0]) <= 2:
        J.pop()
    ring_node = {(k, jx): node(curves[k][jx]) for k in range(K) for jx in J}
    station = lambda jx: min(J, key=lambda z: gap(z, jx))
    out = []
    for u, v, q in kept:
        if not (isinstance(u, tuple) or isinstance(v, tuple)):
            out.append([u, v, q])        # untouched: keep the same array
            continue
        q = list(q)
        if isinstance(u, tuple):
            st = station(u[1])
            q.insert(0, curves[-1][st])
            u = ring_node[(K - 1, st)]
        if isinstance(v, tuple):
            st = station(v[1])
            q.append(curves[-1][st])
            v = ring_node[(K - 1, st)]
        out.append([u, v, np.array(q)])
    new = []
    for k in range(K):
        if not J:
            new.append([None, None, np.vstack([curves[k], curves[k][:1]])])
            continue
        pairs = list(zip(J, J[1:] + J[:1])) if closed else list(zip(J, J[1:]))
        for a, b in pairs:
            idx = range(a, (b if b > a else b + T) + 1)
            new.append([ring_node[(k, a)], ring_node[(k, b)],
                        np.array([curves[k][i % T] for i in idx])])
    for jx in J:
        if closed or jx not in (0, T - 1):
            for k in range(K - 1):
                new.append([ring_node[(k, jx)], ring_node[(k + 1, jx)],
                            np.vstack([curves[k][jx], curves[k + 1][jx]])])
    drawn = []
    for u, v, q in new:
        m = clip(q)
        if m.all() and u is not None:
            drawn.append([u, v, q])
            continue
        i = 0
        while i < len(q):
            if not m[i]:
                i += 1
                continue
            j = i
            while j < len(q) and m[j]:
                j += 1
            piece = q[i:j]
            # A sliver left where a system is cut reads as a comb, not a line.
            if len(piece) > 1 and run_len(piece) > 5 * S:
                a = u if (i == 0 and u is not None) else node(piece[0])
                b = v if (j == len(q) and v is not None) else node(piece[-1])
                drawn.append([a, b, piece])
            i = j
    return out + drawn, drawn, len(J)


# The profile strip. Down the nose and over the lips the reference packs a
# column of lines running parallel to the silhouette, a few pixels apart,
# crossed by the rows of the face. It is fitted like a loop system, with
# OPEN curves: the silhouette edge itself, and the offsets from it (source
# pixels, measured horizontally) at which the ridge response peaks.
# `clear` is how far from the profile the trace is replaced: wider than the
# outermost fitted line, because the nose's side wall beside it is the same
# tangle and has no lines of its own worth keeping.
STRIP = dict(y=(96, 232), reach=16, lines=3, clear=27)


def profile_edge(sil, y0, y1):
    ys = np.arange(y0, y1)
    xs = np.array([np.argmax(sil[y] > 0) for y in ys], float)
    return gaussian_filter(xs, 6), ys.astype(float)


def fit_strip(ridge, sil, S, avoid):
    Rs = gaussian_filter(ridge, 2.0)
    xp, ys = profile_edge(sil, STRIP['y'][0] * S, STRIP['y'][1] * S)
    ok = ~avoid(np.stack([xp, ys], 1))
    ds = np.arange(1.0, STRIP['reach'], 0.25)
    sc = np.array([map_coordinates(Rs, [ys[ok], xp[ok] + d * S], order=1).mean() for d in ds])
    peaks = [i for i in range(1, len(ds) - 1) if sc[i] >= sc[i - 1] and sc[i] >= sc[i + 1]]
    peaks = sorted(peaks, key=lambda i: -sc[i])
    chosen = []
    for i in peaks:
        if all(abs(ds[i] - ds[c]) >= 2.5 for c in chosen):
            chosen.append(i)
        if len(chosen) == STRIP['lines']:
            break
    offs = [0.0] + sorted(ds[c] for c in chosen)
    step = 3 * S
    pick = slice(0, len(ys), step)
    curves = [np.stack([xp[pick] + d * S, ys[pick]], 1) for d in offs]
    left = np.stack([xp[pick] - 2 * S, ys[pick]], 1)
    right = np.stack([xp[pick] + max(offs[-1] + 1.2, STRIP['clear']) * S, ys[pick]], 1)
    region = np.vstack([left, right[::-1]]).astype(np.float32)
    return curves, region, offs


def refit(nodes, runs, ridge, sil, S):
    """Install the profile strip, then each loop system, over the trace."""
    nodes = [np.asarray(q, float) for q in nodes]
    fitted, regions = set(), []

    def in_sil(pts):
        return map_coordinates(sil, [pts[:, 1], pts[:, 0]], order=0, mode='constant') > 0

    systems = []
    for name, p0, K, margin in FEATURES:
        p = fit_feature(p0, K, ridge, sil, S)
        big = list(p)
        big[2] += (K - 1) * p[6] + margin
        big[3] += (K - 1) * p[7] + margin
        systems.append((name, [r * S for r in ring_curves(p, K)],
                        (ring_curves(big, 1)[0] * S).astype(np.float32), p))
    feat_regions = [r for _, _, r, _ in systems]

    def in_feature(pts):
        return np.array([any(cv2.pointPolygonTest(r, (float(x), float(y)), False) >= 0
                             for r in feat_regions) for x, y in pts])

    curves, region, offs = fit_strip(ridge, sil, S, in_feature)
    # Drawn whole: the loop systems installed next cut its lines where they
    # meet them and join them to their rings, as they do the trace. All but
    # the innermost line, the silhouette edge itself, which no feature
    # interrupts: the features turn away behind it.
    runs, drawn, n = install(nodes, runs, curves, False, region,
                             lambda q: np.ones(len(q), bool), S)
    fitted.update(id(q) for _, _, q in drawn)
    edge = {id(q) for _, _, q in drawn
            if np.all(np.abs(np.interp(q[:, 1], curves[0][:, 1], curves[0][:, 0]) - q[:, 0]) < 1e-6)}
    regions.append(region)
    print(f'// profile strip: lines at {", ".join(f"{d:.1f}" for d in offs)} px, {n} rungs',
          file=sys.stderr)
    for name, R, reg, p in systems:
        runs, drawn, n = install(nodes, runs, R, True, reg, in_sil, S, edge)
        fitted.update(id(q) for _, _, q in drawn)
        regions.append(reg)
        print(f'// {name}: fitted at ({p[0]:.1f}, {p[1]:.1f}), {n} spokes', file=sys.stderr)
    return nodes, runs, fitted, regions


def darkness(up, q):
    dark, vals = 1 - up, []
    for a, b in zip(q[:-1], q[1:]):
        for t in np.linspace(0, 1, int(np.hypot(*(b - a))) + 1):
            x, y = np.round(a + (b - a) * t).astype(int)
            win = dark[max(0, y - 2):y + 3, max(0, x - 2):x + 3]
            if win.size:
                vals.append(win.max())
    return float(np.median(vals)) if vals else 0.0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('input')
    ap.add_argument('--crop-bottom', type=int, default=0, help='keep rows above this (drop a caption)')
    ap.add_argument('--scale', type=int, default=6)
    ap.add_argument('--sigma', type=float, default=2.5)
    ap.add_argument('--thr', type=float, default=0.08)
    ap.add_argument('--spur', type=float, default=14)
    ap.add_argument('--merge', type=float, default=7)
    ap.add_argument('--rdp', type=float, default=2.2)
    ap.add_argument('--gap', type=float, default=26)
    ap.add_argument('--rung', type=float, default=22)
    ap.add_argument('--crowd-r', type=float, default=30)
    ap.add_argument('--crowd-n', type=int, default=7)
    ap.add_argument('--no-fit', action='store_true', help='trace only; skip the FEATURES loop systems')
    ap.add_argument('--smooth', type=float, default=3)
    ap.add_argument('--faint', type=float, default=0.215)
    ap.add_argument('--near', type=float, nargs=2, default=[0.3, 0.56])
    ap.add_argument('--svg')
    a = ap.parse_args()

    src = cv2.imread(a.input, cv2.IMREAD_GRAYSCALE)
    if a.crop_bottom:
        src = src[:a.crop_bottom]
    up, ridge, sk = ridge_skeleton(src, a.scale, a.sigma, a.thr)
    nodes, runs = build(paths_of(prune(sk, a.spur)), a.merge, a.gap)
    fitted, regions = set(), []
    if not a.no_fit:
        nodes, runs, fitted, regions = refit(nodes, runs, ridge, silhouette(up), a.scale)
    dense = [c and id(q) not in fitted for c, (_, _, q) in zip(crowded(runs, a.crowd_r, a.crowd_n), runs)]
    runs = [[u, v, finish(q, a.rdp, a.smooth)] for u, v, q in declutter(nodes, runs, a.rung, dense)]

    # Flatten runs into vertices + straight edges. A run's interior points
    # become degree-2 vertices of their own.
    V = [np.asarray(q, float) for q in nodes]
    E, ink = [], []
    for u, v, q in runs:
        chain = [u]
        for pt in q[1:-1]:
            chain.append(len(V))
            V.append(np.asarray(pt, float))
        chain.append(v)
        k = darkness(up, q)
        # Inside a fitted system the rings ARE the front surface; the source's
        # ink there is a blur of front and back, so it says nothing about depth.
        mid = q[len(q) // 2]
        if any(cv2.pointPolygonTest(r, (float(mid[0]), float(mid[1])), False) >= 0 for r in regions):
            k = 1.0
        for i, j in zip(chain[:-1], chain[1:]):
            if i != j:
                E.append((i, j))
                ink.append(k)

    # Keep only vertices an edge uses, then fit to the 0..100 box.
    used = sorted({i for e in E for i in e})
    remap = {o: n for n, o in enumerate(used)}
    V = np.array([V[i] for i in used])
    E = [(remap[i], remap[j]) for i, j in E]
    x0, y0 = V.min(0)
    x1, y1 = V.max(0)
    V01 = (V - [x0, y0]) * (100 / max(x1 - x0, y1 - y0))

    # Depth: a shell nearest at `near`, falling off like a sphere, with the
    # faint see-through lines sent to the back.
    C = np.array([x0 + a.near[0] * (x1 - x0), y0 + a.near[1] * (y1 - y0)])
    R = 1.08 * np.max(np.hypot(*(V - C).T))
    shell = np.sqrt(np.clip(1 - (np.hypot(*(V - C).T) / R) ** 2, 0, 1))
    lo, hi = shell.min(), shell.max()
    shell = (shell - lo) / (hi - lo or 1)
    D = []
    for (i, j), k in zip(E, ink):
        d = 0.15 + 0.85 * (shell[i] + shell[j]) / 2
        if k < a.faint:
            d = 0.0
        D.append(int(round(d * 9)))

    print("XY: '" + ' '.join(f'{x:.1f} {y:.1f}' for x, y in V01) + "'")
    print("E:  '" + ' '.join(f'{i} {j}' for i, j in E) + "'")
    print("D:  '" + ''.join(str(d) for d in D) + "'")
    print(f'// {len(V01)} vertices, {len(E)} edges, '
          f'{sum(1 for d in D if d == 0)} at the back', file=sys.stderr)

    if a.svg:
        lines = ''.join(
            f'<line x1="{V01[i][0]:.1f}" y1="{V01[i][1]:.1f}" x2="{V01[j][0]:.1f}" '
            f'y2="{V01[j][1]:.1f}" stroke-width="{0.08 + 0.32 * d / 9:.2f}" '
            f'stroke-opacity="{0.3 + 0.7 * d / 9:.2f}"/>' for (i, j), d in zip(E, D))
        open(a.svg, 'w').write(
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="-4 -4 108 108" width="900" height="900">'
            '<rect x="-4" y="-4" width="108" height="108" fill="#fff"/>'
            f'<g stroke="#5b3fd6" stroke-linecap="round">{lines}</g></svg>')


if __name__ == '__main__':
    main()
