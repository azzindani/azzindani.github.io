/* ============================================
   3D Neural Network Background
   AI ↔ Human Brain Neuron Interconnection
   ============================================ */
(function () {
'use strict';

// ── Where this runs ──
//
// The SAME file runs in two places. Loaded by app.js it is the main-thread
// bootstrap at the bottom of this file; that bootstrap then starts it AGAIN as
// a dedicated Worker, hands it the canvas with transferControlToOffscreen(),
// and the engine below draws from there. See "Off the main thread" at the end.
//
// createEngine() therefore touches no DOM at all: everything it used to read
// from window or document (viewport size, device ratio, theme, reduced motion,
// the mono font) arrives in ENV, and later changes arrive through its API.
const IN_WORKER = typeof document === 'undefined';

function createEngine(ENV) {
    const CFG = {
        // 200, not 150. A head graph needs one cell per junction and the
        // reference has 89 of them; 150 yields ~75 bio cells, which cannot fill
        // it, and a graph with empty junctions is broken rather than sparse.
        // 200 gives ~110. Measured at 1440x900, the binding stage is 0 — the
        // drifting one, where wiring is O(n^2) over every pair, not the
        // formations, which supply their own edge list: 150 -> 16.6ms,
        // 200 -> 16.5ms, 240 -> 17.6ms with a 53ms worst frame. 200 is the
        // ceiling. Mobile stays at 70 and falls back to the coarse levels.
        // ── FIDELITY IS NOT NEGOTIABLE ──
        //
        // The brain, the network, the face and the arm are the argument this
        // page makes; the section transitions are what the whole landing page
        // is FOR. None of them may be softened to buy frame rate, on any
        // device. Three mechanisms used to do it and all three are now closed:
        //
        //   1. Backing-store scale   — no longer steps (scaleMayDrop = false).
        //   2. perfLevel             — pinned at 1; every branch it guarded
        //                              shed cell halos, soma and nucleus
        //                              gradients, dendrite sub-branches, axon
        //                              terminals or signal trails, all of
        //                              which ARE the figures.
        //   3. Graph LEVEL selection — the quiet one. The budget below picks
        //                              between a figure's fine and coarse
        //                              levels, and a coarse level is not a
        //                              sparser figure but a different, worse
        //                              one.
        //
        // If frame rate ever has to be bought again, take it from somewhere
        // that is not these four: signal spawn rate, the number bubbles, the
        // drifting stages' O(n^2) wiring. Not from the figures.
        NEURON_COUNT: 200,
        // Was 70, and that quietly made a PHONE a different site: at 45% ai
        // it gave ~31 ai and ~38 bio cells, so every figure fell to its coarse
        // level — the brain at 30 nodes instead of 97, the face at 34 instead
        // of 89 (a head, not a face), the arm at its flat 29 instead of 90.
        // All four section transitions are the argument this page makes, and
        // half the audience was seeing the stand-ins.
        //
        // 200 is what the fine levels need: the arm is exactly 90 nodes and
        // 200 x 0.45 is exactly 90. It cannot go lower without one of the four
        // dropping a level. See the measured mobile cost in CLAUDE.md.
        NEURON_COUNT_MOBILE: 200,
        AI_RATIO: 0.45,
        // At the REFERENCE viewport. The live reach is connDist, scaled to the
        // screen — see wiringReach().
        CONNECTION_DIST: 220,
        CONNECTION_REF_AREA: 1440 * 900,
        MIN_NEIGHBORS: 3,
        SIGNAL_SPEED: 0.0085,
        SIGNAL_SPAWN_RATE: 0.018,
        MAX_SIGNALS: 60,          // moves with NEURON_COUNT
        MAX_BUBBLES: 30,
        PERSPECTIVE: 800,
        DEPTH_RANGE: 600,
        DRIFT_SPEED: 0.25,
        TRAIL_LENGTH: 10,
        ARRIVAL_PULSE_FRAMES: 22,
        BUBBLE_LIFE_FRAMES: 70,
        BUBBLE_RISE: 0.45,
        // Wire (connection) visibility
        WIRE_ALPHA_BASE: 0.28,
        WIRE_ALPHA_FORM: 0.72,    // wiring that draws a formation, not texture
        WIRE_ALPHA_ACTIVE: 0.85,
        WIRE_WIDTH_BASE: 0.7,
        WIRE_WIDTH_ACTIVE: 1.6,
        // A held figure IS the screen for that stage, so its own wiring is
        // drawn heavier than ambient texture. Width matters here as much as
        // alpha: a 0.7px line antialiases to a grey smear at any opacity, and
        // the figures measured 14.0% lit / 24.1 mean contrast (brain), 11.2 /
        // 14.3 (network) and 6.7 / 11.5 (head) against 17-19% / 29-33 for a
        // drifting stage.
        WIRE_WIDTH_FORM: 1.3,
        // A formation's SHORT wires are drawn finer than its long ones. Length
        // in screen pixels: below WIRE_FINE_LEN a wire is tapered toward
        // WIRE_FINE_MIN of full width, above it nothing changes. The head's
        // features sit around 45px and its cranium spans around 85px, so the
        // face thins and the silhouette does not; the brain's median edge is
        // near 106px and is untouched.
        WIRE_FINE_LEN: 78,
        WIRE_FINE_MIN: 0.4,
        FORM_GLOW: 1.4,           // multiplies cell + wire alpha, faded by formAmount

        // ── The network band (stage 3) ──
        // A feed-forward diagram reads left to right. Sized into half a
        // viewport it came out 546 wide by 642 tall — PORTRAIT — which forces
        // every layer's fan-out to overlap itself into a scribble, and it
        // measured the weakest stage of the seven at 11.2% lit / 14.3 contrast.
        // Full bleed and landscape, with the copy below it rather than beside.
        NET_FIT_W: 0.96,
        NET_FIT_H: 0.30,
        // The panel is anchored to the bottom of stage 3, so this centres the
        // band in what is left above it rather than in the viewport.
        NET_CENTER_Y: 0.33,       // band centre as a fraction of H
        NET_FORM_SCALE: 0.8,      // nodes are the layers; at FORM_SCALE they vanish
        NET_FANOUT: 4,            // wires per node into the next layer, not all of them
        COLOR_AI: [37, 99, 235],
        COLOR_AI_GLOW: [96, 165, 250],
        COLOR_BIO: [168, 85, 247],
        COLOR_BIO_GLOW: [236, 130, 200],
        COLOR_SIGNAL_AI: [96, 205, 255],
        COLOR_SIGNAL_BIO: [232, 160, 255],
        COLOR_SIGNAL_BRIDGE: [200, 190, 255],
        CONN_RECALC_INTERVAL: 60,
        // Adaptive degradation thresholds (ms per frame).
        //
        // 21ms was too tight and it cost the figure its resolution. A healthy
        // frame on a 60Hz display IS 16.7ms, and ordinary jitter clears 21
        // constantly — so a perfectly capable machine walked itself down two
        // steps during a quiet scroll and the mesh came out visibly soft.
        // Measured: a canvas backing store of 1656x1035 against the 2880x1800
        // the display could show.
        //
        // 30ms means "sustained below 33fps", which is the case where a softer
        // figure genuinely beats a stuttering one. Between 16.7 and 30 the
        // machine is coping and keeps every pixel.
        SLOW_FRAME_MS: 30,
        FAST_FRAME_MS: 18,

        // ── Render scale: the one lever that actually moves the needle ──
        //
        // This canvas is PAINT-bound, not script-bound. A CPU profile over a
        // full scroll attributes 84% of the time to (program) — rasterisation —
        // against 3.3% for render() and 0.3% for buildConnections, the O(n^2)
        // that looks like the obvious suspect and is not.
        //
        // So the cost is pixels. At devicePixelRatio 2 the backing store is
        // 2880x1800 = 5.18 MEGAPIXELS, cleared and repainted every frame.
        // Measured medians over an identical scroll:
        //
        //   dpr   1x CPU    4x CPU
        //   2.0   25.8ms    131.9ms
        //   1.5   23.2ms     94.2ms
        //   1.0   18.9ms     48.2ms
        //
        // With the canvas switched off the same page holds 19.5ms at 4x, so
        // every millisecond of jank is this file, and three quarters of it is
        // resolution alone.
        //
        // The cap was 1.5 for one release and that was the wrong trade. The
        // reasoning — "a decorative background does not need full resolution"
        // — is true of a blurred wash and FALSE of this mesh: it is 1px
        // strokes and small somata, exactly the content that a fractional
        // backing store softens most, and on a retina display the difference
        // is visible at a glance. The landing figure is the product on a
        // portfolio site; it does not get to look worse to save 3ms on a
        // machine that had the headroom anyway.
        //
        // So full resolution is the TOP step, and the lower ones stay as what
        // they should always have been: an emergency for devices that cannot
        // hold a frame rate, not a tax on devices that can.
        MAX_DPR: 2,
        // Stepped down only under sustained load — see the note in animate.
        // A capable machine never leaves DPR_STEPS[0].
        DPR_STEPS: [2, 1.5, 1.15],

        // ── Phase / split system (driven by landing-page scroll) ──
        // The mesh splits into its bio and ai halves and recombines as the
        // visitor scrolls. Each phase pushes one kind into a "lane" so the
        // opposite side of the viewport is left clear for page content.
        LANE_FRACTION: 0.21,      // lane offset as a fraction of viewport width
        EXIT_FRACTION: 0.78,      // how far the departing kind is pushed off
        // Easing toward phase targets, as a fraction per frame at 60fps —
        // updatePhase converts it with dt, so it means the same thing at any
        // frame rate. It is the ONE number that decides whether the mesh
        // arrives with the page or long after it: the settle glide runs
        // 300-720ms, and an exponential ease is 95% done after
        // ln(0.05)/ln(1 - e) frames. At 0.055 that was 883ms, so the mesh was
        // still visibly morphing most of a second after the scroll had come to
        // rest, which reads as the graphic being detached from the page.
        PHASE_EASE: 0.09,         // ~530ms to settle, against a ~490ms glide
        // Fraction of a stage that HOLDS its state before morphing to the next.
        // Without this the mesh is permanently mid-transition, which reads as
        // aimless drifting; holding then breaking late is what makes each
        // split feel like a deliberate event.
        PHASE_HOLD: 0.55,
        // Neurons shrink as they gather into a figure — at full size the
        // somata and dendrites blur the silhouette into a smudge.
        FORM_SCALE: 0.3,
        // Graph figures declare their own cell size (GRAPH_FIGURES.scale): the
        // drawn head figures need theirs small or the somata smear the
        // silhouette, while a graph's nodes ARE the figure and vanish at 0.3.
        // A figure with `sizeByEdge` then modulates that per cell, by the
        // length of the edges meeting it — MIN/MAX are the band a cell may be
        // scaled within and GAMMA is how hard the ratio is applied. Gamma is
        // ABOVE 1, which widens the ratio rather than taming it: the head's raw
        // ratios only span 0.81 to 1.88, so the first version's 0.75 compressed
        // an already narrow range and the face stayed a mush.
        //
        // The arm is the one figure on the RIGHT, so its width ceiling is the
        // same centre line the others respect, measured from the other side.
        // Smaller than the brain's half rather than as large as it will go: at
        // 0.44/0.72 the arm filled 655x570 and its own line work was 1.3px in
        // it, so the rails and joint rings that make a machine read as a
        // machine came out as scaffolding. Ink per unit of figure is the
        // number that matters here, and shrinking the figure raises it for
        // free where thickening the wire costs contrast against the mesh.
        ARM_FIT_W: 0.35,
        ARM_FIT_H: 0.58,
        GRAPH_CELL_MIN: 0.35,
        GRAPH_CELL_MAX: 1.90,
        GRAPH_CELL_GAMMA: 1.5,
        // A bio cell is a starburst — soma, dendrites, axon — and on the head
        // 72 of the 89 nodes fall in the eyes, nose and mouth. Scaling those
        // cells down shrinks the spikes but does not remove them, and 72
        // overlapping starbursts is the noise that was left. Below
        // GRAPH_NEURITE_MIN a cell keeps its soma and drops its neurites
        // entirely; above GRAPH_NEURITE_FULL it is a whole cell. The node still
        // holds its wires either way, which is why this is the right thing to
        // take away — dropping the node would leave its edges joining nothing.
        GRAPH_NEURITE_MIN: 0.80,
        GRAPH_NEURITE_FULL: 1.25,
        // A formation pins every cell exactly on its target, which reads as a
        // diagram rather than tissue. A slow orbit around the target keeps it
        // alive; the wires follow the cells, so the whole figure breathes.
        FORM_FLOAT: 5.5,
        RUPTURE_DECAY: 0.045,     // per-frame decay of the rupture flash
        RUPTURE_IMPULSE: 2.6,     // velocity kick applied when the mesh snaps
        SEVER_FRAMES: 26,         // life of a cut wire's recoiling stub
        MAX_SEVERED: 70,
        PRESENCE_CONNECT_MIN: 0.25,   // below this a neuron makes no wires
        PRESENCE_CROSS_MIN: 0.55,     // both kinds must exceed this to bridge

        // ── Head figures ──
        // The head is a LINE. Nothing about it is filled or shaded, so the
        // whole figure rests on the accuracy of the geometry — which is why
        // the lines are a head mesh's own edges rather than a drawing of one.
        // Width only binds below ~1420px, where the figure stops being limited
        // by height. It has to stay under (0.5 - LANE_FRACTION) * 2 or the
        // figure's inner edge lands on the viewport centre — which is where the
        // panel's edge now is — and the two touch on a narrow desktop.
        // The brain graph is LANDSCAPE (100 x 77), where the head figures are
        // tall and narrow, so width binds here rather than height and it needs
        // its own pair. The ceiling is not the viewport: the figure sits in the
        // left half and must not cross the centre line, where the panel's edge
        // is. Centred in that half (see the dx in getShapePoints) the widest it
        // can be is 0.5 of W. 0.46 left ~29px either side at 1440, which the
        // FORM_FLOAT orbit and the soma radius then spent: the figure was
        // measured touching x = 0. The fit is the SKELETON's width, not the
        // drawn width, so it needs the cells' own margin on top of it.
        BRAIN_FIT_W: 0.44,
        BRAIN_FIT_H: 0.62,
        // The head graph is tall (0.64 wide per unit high) like the head figure
        // it replaces, so height binds and width never does. It cannot use the
        // head figure's 0.9 though: that one is allowed to run off the bottom
        // because the rim fade dissolves the neck, and a graph has no fade — a
        // chin cut off at the viewport edge just looks cut off. 0.78 leaves
        // about 75px top and bottom at 900.
        HEAD_GRAPH_FIT_W: 0.40,
        HEAD_GRAPH_FIT_H: 0.78,
        // A junction figure (GRAPH_FIGURES.junctions) places its full cell
        // budget at this drawn height — the face at 1440x900 — and
        // proportionally to its area below it, so a phone gets the same
        // spacing of cells over the mesh rather than four times as many.
        JUNCTION_REF_H: 700,
        // Depth on a junction figure whose edges carry it (HEAD_MESH_D). A wire
        // at the back is drawn at JUNCTION_WIDTH_BACK of the front's width and
        // JUNCTION_ALPHA_BACK of its alpha, linear in between; a cell at the
        // back is JUNCTION_CELL_BACK of the front's size. Width carries the
        // depth more than alpha does: a hairline at full alpha still reads as
        // a line, where a faded one reads as dirt.
        JUNCTION_WIDTH_BACK: 0.22,
        JUNCTION_ALPHA_BACK: 0.25,
        JUNCTION_CELL_BACK: 0.45,
        // The mesh floats as one surface: a slow travelling wave across it,
        // so every vertex of a traced curve moves with its neighbours and the
        // curve bends rather than kinks. Radians per px of figure space.
        JUNCTION_WAVE: 0.009,
        // Both graph figures are centred low rather than on H/2: at the height
        // they fill, a figure centred in the viewport puts its crown under the
        // navbar.
        HEAD_CENTER_Y: 0.545,         // figure centre, as a fraction of H

        // ── Stacked layout: below 900px the figure heads its stage ──
        // The same breakpoint as the CSS, where the copy goes full width. Side
        // lanes there put the figure BEHIND the text and only a sliver showed at
        // the screen edge, so a stacked figure is centred in x and placed in the
        // band the stage leaves clear above its copy (nav + 40vh). Lanes go to
        // zero, so the two kinds share the screen as they do between figures.
        STACK_BELOW: 900,
        STACK_FIT_W: 0.86,
        STACK_FIT_H: 0.34,
        STACK_CENTER_Y: 0.27,         // centre of the clear band, fraction of H
        // A stacked figure is about half its desktop size while a cell is drawn
        // at the same pixel size, so the brain and the face clotted into lumps.
        // Cells shrink with the figure; the node count and every edge stay.
        STACK_CELL: 0.68,
    };

    // Phase stops. Index = integer phase; the renderer interpolates between
    // neighbouring stops using the fractional part of the current phase.
    //   0 hero        — full mesh, centered
    //   1 section 1   — human/bio neurons only, pulled into the left lane
    //   2 section 2   — recombined, centered
    //   3 section 3   — artificial neurons only, pulled into the right lane
    //   4 section 4   — recombined, centered
    // `shape` pulls the visible neurons into a formation for that stage;
    // null lets them drift freely.
    // The departing kind RECEDES; it does not leave. At 0 presence and an exit
    // lane, 45% of the cells vanished and the rest collapsed into the figure,
    // so a figure stage had nothing at all outside the figure's bounding box —
    // measured at 6.7% of its half lit on stage 5 against 17-19% while
    // drifting. GHOST (0.3) keeps it above PRESENCE_CONNECT_MIN so it still
    // wires into a faint field, and below PRESENCE_CROSS_MIN so the bio-ai
    // bridge still breaks, which is what makes the split read as a split. It
    // is also below the 0.5 that assignFormationTargets and signal spawning
    // both test, so ghosts never take formation slots and never fire.
    //
    // The lane it recedes into is short (0.35 of a lane width, not the 1.6 that
    // means "exit"): pushed the full distance the ghosts are simply off-screen
    // and fill nothing.
    const GHOST = 0.45;
    // The ghost keeps its lane at 0 — it recedes in DEPTH, not sideways. Pushed
    // even a third of a lane it bunches on the figure's side and leaves the
    // corners as bare as before; left where it is, it covers the whole frame at
    // an alpha well under the figure's, which is what a background should do.
    const PHASE_STOPS = [
        { bio: 1,     ai: 1,     bioX:  0, aiX: 0, shape: null },
        { bio: 1,     ai: GHOST, bioX: -1, aiX: 0, shape: 'brainGraph' },
        { bio: 1,     ai: 1,     bioX:  0, aiX: 0, shape: null },
        // The network is a full-bleed band, so it takes no lane either. Its
        // ghost is bio, and a bio cell is a starburst with dendrites and a glow
        // where an ai cell is a plain circle — so the same GHOST value reads
        // markedly busier here than the ai ghosts do on stages 1 and 5. It gets
        // its own, lower.
        { bio: 0.34,  ai: 1,     bioX:  0, aiX: 0, shape: 'network' },
        { bio: 1,     ai: 1,     bioX:  0, aiX: 0, shape: null },
        { bio: 1,     ai: GHOST, bioX: -1, aiX: 0, shape: 'headGraph' },
        { bio: 1,     ai: 1,     bioX:  0, aiX: 0, shape: null },
        // 7 — the arm. The only figure that rides the RIGHT lane, because its
        // stage puts the copy on the left; aiX is +1 where every other figure
        // stop is -1 on bioX. The ghost is bio and keeps its lane at 0.
        { bio: GHOST, ai: 1,     bioX:  0, aiX: 1, shape: 'armGraph' },
        { bio: 1,     ai: 1,     bioX:  0, aiX: 0, shape: null },
    ];

    // ── Head mesh ──
    //
    // Stage 5 is a face MASK in three-quarter view: a quad mesh whose lines
    // flow — rows arch over the brows, rings close round the eyes and lips,
    // columns run down the nose and the cheeks. That flow is what makes a
    // wireframe face read as a face; two earlier versions (a front-view
    // low-poly head, then an authored 3D head) did not have it.
    //
    // Traced from a reference wireframe the site owner supplied, by
    // tools/trace-face.py, as RUNS OF INK rather than straight edges: a ridge
    // filter keeps lines two source pixels apart from merging, every skeleton
    // run between junctions is one wire, and the points a run keeps after
    // simplification are degree-2 vertices — so the rows arching over the
    // brow and the columns down the cheek are the reference's curves, not
    // chords across them.
    //
    // Where the source is too small to trace — the eyes, the nostril and the
    // mouth, and the column of lines down the nose's profile, all drawn two or
    // three pixels apart over the see-through back lines — the trace is
    // REPLACED by fitted models: loops round a slit (and a strip of lines
    // parallel to the silhouette) placed on the ridge filter's response, with
    // every traced line that reaches one carried across it as a spoke.
    //
    // HEAD_MESH_D is one depth digit per edge, 0 (back) .. 9 (front): the face
    // read as a shell bulging toward the viewer, and the lines the source draws
    // FAINT — the far side, seen through the mask — sent to the back. The draw
    // weights width and alpha by it (drawJunctionWires).
    //
    // 820 vertices against a bio budget of ~110 cells, so this figure uses
    // JUNCTIONS (GRAPH_FIGURES.junctions): cells sit on an even spread of the
    // real junctions (degree 3 and up) and everything else is drawn as wire.
    //
    // The source faces the viewer's left; `mirror` turns it toward the copy.
    // 820 nodes / 1161 edges
    const HEAD_MESH_XY =
        '19.9 0.0 16.1 0.5 23.6 0.4 19.1 4.8 24.3 0.4 25.2 0.8 24.7 1.4 15.3 0.9 18.2 5.4 35.4 4.1 7.9 ' +
        '4.2 10.3 6.7 27.3 7.2 36.7 4.8 27.9 7.2 9.7 6.8 50.4 12.2 41.0 12.0 18.0 5.9 16.3 13.9 9.6 7.2 ' +
        '8.7 14.3 25.7 15.3 6.8 7.3 5.3 8.9 4.9 9.9 3.3 16.3 5.9 11.8 7.4 14.8 41.3 12.3 51.9 13.5 54.7 ' +
        '19.9 38.1 18.8 15.5 20.7 53.0 14.4 52.5 14.9 8.3 14.8 60.2 22.4 5.5 15.6 8.0 21.2 23.5 22.2 3.3 ' +
        '21.9 2.3 22.0 6.2 18.3 7.2 20.6 9.2 18.5 9.7 20.9 34.9 24.8 51.2 25.2 55.0 20.6 55.7 20.9 14.8 ' +
        '28.1 56.2 21.1 55.9 21.4 59.7 22.7 3.8 21.9 7.6 27.9 61.8 30.0 12.4 28.0 1.7 24.7 22.0 29.4 60.4 ' +
        '23.0 62.1 25.7 8.8 23.4 9.9 26.1 0.8 28.2 1.7 27.7 32.9 31.0 47.7 29.6 60.5 34.0 62.2 29.5 66.0 ' +
        '34.6 2.9 27.6 4.1 30.2 1.6 33.2 10.4 28.0 8.0 34.5 10.5 29.3 0.0 33.1 14.7 34.3 6.1 28.7 12.4 ' +
        '29.0 12.7 31.9 21.9 36.3 62.4 30.5 45.0 34.0 57.4 36.6 62.6 31.5 32.2 37.5 63.1 32.1 66.2 42.4 ' +
        '2.5 33.5 5.2 33.9 1.3 35.8 1.9 33.5 43.7 39.1 53.9 39.5 63.5 44.2 13.9 34.3 13.9 36.1 15.8 41.5 ' +
        '66.4 35.0 67.1 37.7 10.8 35.9 19.6 41.5 22.4 36.4 26.8 40.7 60.3 44.4 33.5 41.0 69.4 46.2 14.4 ' +
        '40.3 49.5 42.7 55.8 44.7 27.8 41.0 24.0 41.8 23.5 41.8 18.9 44.5 16.0 44.6 22.5 43.9 26.2 43.7 ' +
        '66.2 43.4 50.6 46.1 46.2 45.2 66.5 44.0 25.4 45.0 22.6 46.7 66.9 54.3 69.1 46.6 63.4 54.4 59.8 ' +
        '52.8 18.4 48.8 15.5 48.4 55.0 50.6 47.6 47.1 50.1 49.5 69.5 47.0 22.0 47.0 23.5 49.1 45.5 47.2 ' +
        '19.3 48.5 21.5 48.7 69.6 49.1 47.4 48.7 45.4 48.4 24.2 49.1 28.8 50.5 16.1 49.1 15.1 48.9 44.4 ' +
        '49.9 21.1 48.9 46.0 50.7 14.7 51.9 16.7 50.5 18.6 50.9 21.3 51.4 27.7 51.3 68.7 58.1 43.6 50.0 ' +
        '48.7 52.6 40.0 51.9 15.7 51.1 16.5 50.9 33.5 52.0 53.1 56.2 41.0 53.6 16.7 53.7 20.8 52.2 39.2 ' +
        '51.7 25.0 53.8 33.6 53.8 20.3 52.7 43.1 57.5 17.3 56.6 56.7 60.5 22.5 56.9 33.8 57.8 66.7 55.1 ' +
        '60.5 63.2 66.7 55.6 64.4 65.3 46.8 62.8 16.7 60.6 21.2 60.4 28.9 60.2 38.7 65.8 68.0 60.4 25.5 ' +
        '63.5 33.0 67.4 17.1 60.6 67.3 61.0 67.8 61.5 20.8 64.5 17.1 61.8 50.2 67.7 64.4 71.3 39.1 65.8 ' +
        '55.3 71.5 63.8 66.2 26.2 65.0 23.6 65.0 17.4 65.7 20.7 66.9 25.8 66.3 24.6 65.6 25.2 68.4 42.7 ' +
        '72.8 63.8 67.4 25.8 67.8 28.6 69.9 36.2 74.9 61.0 75.3 27.9 68.6 28.7 70.7 27.5 74.5 30.2 76.1 ' +
        '24.1 75.6 63.4 73.9 54.7 72.1 60.1 76.8 47.2 79.5 54.6 78.4 46.7 79.7 62.6 74.5 63.0 74.9 27.5 ' +
        '75.4 61.4 75.7 30.7 76.5 40.2 82.2 60.0 80.8 60.7 76.1 27.8 79.2 35.3 82.5 54.2 78.7 49.0 83.4 ' +
        '53.7 85.0 27.8 79.8 46.2 80.1 43.8 84.7 57.8 83.7 41.1 87.8 37.4 86.6 48.7 83.7 53.4 85.7 54.1 ' +
        '85.3 52.6 88.4 46.4 88.8 33.4 85.7 14.3 92.8 32.1 87.6 53.0 86.3 47.4 88.9 34.9 90.1 26.4 90.0 ' +
        '16.6 91.8 37.1 92.9 51.5 89.3 40.5 94.2 14.9 91.9 42.5 94.4 28.2 93.8 17.8 92.1 20.3 95.6 16.9 ' +
        '92.9 18.8 94.4 14.7 93.8 30.3 97.2 39.7 94.4 17.3 97.4 20.5 96.1 15.7 95.8 33.1 98.1 15.9 96.4 ' +
        '19.3 96.8 22.0 99.3 17.9 97.7 20.5 97.2 23.2 99.6 31.6 98.4 19.4 98.8 20.7 99.2 1.4 36.5 3.8 ' +
        '50.9 4.7 56.9 5.9 61.6 6.2 65.2 12.8 89.1 4.2 36.5 6.6 50.9 7.5 56.9 8.7 61.6 9.0 65.2 15.6 89.1 ' +
        '5.7 36.5 8.1 50.9 9.0 56.9 10.2 61.6 10.5 65.2 17.1 89.1 6.9 36.5 9.3 50.9 10.2 56.9 11.4 61.6 ' +
        '11.7 65.2 18.3 89.1 42.1 46.6 41.7 47.0 40.5 47.6 37.5 48.1 34.0 48.2 30.7 47.8 28.9 47.2 28.2 ' +
        '46.4 28.5 45.9 29.2 45.5 31.2 44.9 34.6 44.6 40.1 45.1 41.4 45.6 42.0 46.1 43.0 46.6 42.6 47.3 ' +
        '41.2 48.2 37.9 49.0 33.8 49.1 30.1 48.5 28.0 47.6 27.3 46.4 27.6 45.7 28.4 45.0 30.7 44.2 34.5 ' +
        '43.7 40.7 44.5 42.3 45.2 42.9 45.9 43.9 46.7 43.4 47.7 41.9 48.8 38.2 49.9 33.6 50.0 29.5 49.2 ' +
        '27.2 48.0 26.4 46.4 26.7 45.5 27.5 44.6 30.1 43.4 34.4 42.7 41.4 43.8 43.1 44.8 43.8 45.8 44.9 ' +
        '46.8 44.3 48.0 42.6 49.4 38.5 50.7 33.5 50.9 28.9 49.9 26.3 48.4 25.4 46.4 25.8 45.2 26.7 44.1 ' +
        '29.6 42.6 34.3 41.8 42.1 43.1 44.0 44.5 44.8 45.6 12.1 45.3 11.5 45.7 8.8 46.1 7.6 46.1 7.3 44.2 ' +
        '8.5 44.2 10.8 44.4 12.1 45.1 13.2 45.5 12.4 46.2 8.9 47.0 7.3 46.9 6.9 43.4 8.5 43.3 11.6 43.8 ' +
        '13.3 45.0 14.3 45.6 13.3 46.7 9.0 47.8 7.0 47.7 6.5 42.6 8.5 42.5 12.3 43.1 14.4 44.9 15.4 45.8 ' +
        '14.3 47.2 9.1 48.7 6.7 48.6 6.1 41.8 8.5 41.6 13.0 42.5 15.5 44.9 4.0 46.9 3.7 43.6 4.0 47.9 3.5 ' +
        '42.7 21.7 72.1 21.0 72.8 20.2 73.2 15.8 73.7 14.5 73.4 13.3 72.9 12.9 71.8 13.6 71.2 14.6 70.7 ' +
        '17.6 70.3 18.7 70.3 19.7 70.5 21.3 71.1 21.7 71.6 23.3 72.1 22.3 73.1 21.3 73.6 15.3 74.3 13.4 ' +
        '74.0 11.8 73.3 11.3 71.7 12.2 70.9 13.6 70.3 17.7 69.7 19.2 69.7 20.7 69.9 22.8 70.8 23.3 71.5 ' +
        '25.0 72.1 23.7 73.4 22.4 74.0 14.7 74.9 12.4 74.5 10.2 73.6 9.7 71.6 10.8 70.6 12.7 69.8 17.8 ' +
        '69.0 19.8 69.1 21.6 69.4 24.3 70.4 25.0 71.4 30.0 83.9 28.5 84.1 24.7 84.2 18.5 83.8 15.8 83.5 ' +
        '13.5 81.6 22.3 82.2 25.6 82.6 27.6 83.0 29.7 83.5 30.8 84.0 29.2 84.7 25.0 85.0 18.3 84.7 15.5 ' +
        '84.3 13.1 80.8 22.6 81.4 26.1 81.9 28.3 82.4 30.5 83.3 31.6 84.2 29.9 85.2 25.4 85.8 18.2 85.6 ' +
        '15.1 85.1 12.7 80.1 22.9 80.5 26.7 81.2 29.0 81.9 31.3 83.2 32.4 84.3 30.6 85.7 25.7 86.6 18.0 ' +
        '86.5 14.7 86.0 12.3 79.3 23.1 79.7 27.2 80.5 29.6 81.4 32.1 83.0 10.8 82.7 10.4 81.7 11.4 83.5 ' +
        '10.3 81.1 11.5 84.4 10.3 80.4 11.8 85.3 9.7 79.7 18.0 0.1 22.5 0.1 18.7 3.9 18.7 4.4 23.2 1.1 ' +
        '25.0 0.5 17.6 4.6 34.7 3.7 14.8 0.9 8.5 3.7 14.9 1.7 10.8 5.9 34.7 4.7 28.4 6.9 5.7 7.9 37.5 4.9 ' +
        '49.9 11.6 36.8 5.4 40.6 11.1 19.0 5.9 15.4 6.1 11.3 6.8 8.8 7.6 5.8 9.8 29.2 7.9 40.2 11.9 6.7 ' +
        '7.7 6.2 8.5 4.1 11.2 5.5 10.7 5.6 12.7 51.3 12.6 42.0 12.4 54.0 19.8 51.9 13.9 18.0 14.0 8.4 ' +
        '18.0 54.5 19.1 4.0 16.3 5.6 17.5 3.4 21.0 2.9 17.2 16.6 20.8 7.0 21.2 8.0 24.6 10.3 21.8 6.3 ' +
        '26.8 61.2 23.7 1.3 25.3 0.8 27.0 2.0 26.4 61.8 26.8 62.5 26.2 66.1 34.0 11.0 27.1 8.5 26.9 1.8 ' +
        '27.5 0.1 31.3 13.1 30.2 62.5 30.0 5.1 32.9 32.4 34.7 43.8 33.5 63.0 32.8 65.8 41.8 63.7 32.4 ' +
        '65.6 34.5 2.7 32.1 2.1 34.4 3.4 36.5 9.0 34.3 15.5 34.3 66.3 34.5 7.5 36.5 9.5 36.5 66.0 34.8 ' +
        '1.7 34.9 67.0 36.1 6.4 36.5 1.7 36.5 11.8 35.9 14.2 38.6 14.7 39.5 23.2 36.3 24.6 36.6 22.9 37.1 ' +
        '58.1 38.1 67.7 38.5 66.7 39.1 66.5 41.9 42.0 42.6 13.8 41.0 28.2 40.8 29.7 41.0 26.9 43.4 46.9 ' +
        '45.2 44.2 44.0 45.8 44.7 25.6 44.6 22.4 44.6 66.3 44.4 66.5 46.5 66.6 53.2 67.1 44.4 18.6 48.5 ' +
        '15.9 45.8 15.9 46.4 25.2 45.3 69.7 46.6 19.9 47.9 69.8 47.9 14.5 47.9 16.1 48.2 24.8 48.7 28.5 ' +
        '50.3 20.8 48.7 14.5 49.1 15.0 49.7 14.4 50.5 14.3 51.6 21.1 50.9 21.9 51.0 24.7 49.7 69.0 49.7 ' +
        '67.3 53.7 69.7 50.5 43.1 50.5 15.6 50.4 17.9 50.9 21.0 52.1 34.0 52.2 14.3 52.0 19.5 52.7 17.5 ' +
        '53.6 39.8 53.8 16.5 54.1 14.8 55.3 16.8 55.3 67.2 55.9 68.3 57.8 64.3 64.6 18.1 56.8 41.8 57.8 ' +
        '68.5 59.3 68.1 61.0 24.6 62.6 65.1 64.6 64.9 70.7 24.4 64.9 22.4 64.6 19.9 64.6 20.5 66.5 27.8 ' +
        '67.9 23.2 65.6 24.5 66.0 24.8 67.7 38.1 66.1 39.3 66.5 26.1 67.3 20.0 67.2 22.1 67.6 64.1 68.2 ' +
        '64.1 70.2 63.0 68.8 26.3 68.5 26.2 69.8 26.9 71.0 28.3 71.3 27.8 74.1 29.1 71.1 30.2 75.0 64.1 ' +
        '72.7 24.6 74.9 26.8 72.7 47.8 78.6 55.1 73.0 63.3 74.6 60.5 80.2 23.2 75.6 24.8 75.8 60.7 75.6 ' +
        '29.4 76.1 24.2 76.1 23.8 77.8 23.5 79.2 24.3 76.1 26.8 78.6 60.1 78.1 59.8 79.7 53.2 78.6 47.7 ' +
        '79.6 54.4 79.2 29.5 80.9 45.4 80.1 46.1 80.6 59.2 82.5 40.7 86.4 43.3 84.6 32.9 84.5 57.0 83.8 ' +
        '57.4 84.5 53.3 88.0 47.6 83.7 47.7 86.3 32.2 85.2 13.5 90.3 13.7 90.4 13.7 91.4 14.1 92.6 30.6 ' +
        '86.1 33.1 86.5 52.5 86.2 50.9 86.9 48.3 88.2 53.0 86.7 52.6 87.7 40.1 87.7 22.8 87.3 17.2 90.3 ' +
        '17.0 91.3 41.3 88.0 43.0 88.4 45.6 88.9 51.9 89.2 45.9 89.6 41.3 93.4 48.0 89.2 50.9 89.0 15.2 ' +
        '90.3 16.1 90.3 50.7 90.0 44.1 93.9 23.6 90.0 19.9 90.3 20.0 90.3 20.2 90.8 15.7 92.1 19.1 93.8 ' +
        '19.1 94.2 14.5 93.6 15.5 93.3 17.2 95.3 17.5 96.3 17.1 93.2 30.0 97.2 14.8 94.3 41.1 94.4 42.0 ' +
        '94.1 41.5 95.1 35.0 98.0 33.6 98.3 19.7 95.4 34.0 97.3 16.2 96.1 21.8 98.6 16.4 97.1 19.9 97.2 ' +
        '23.9 98.9 31.4 97.9 24.4 100.0 23.7 100.0 20.2 98.5 19.8 99.2 2.8 40.2 3.3 42.5 3.8 53.3 6.3 ' +
        '64.0 6.1 66.5 6.9 68.9 7.8 73.6 9.5 79.6 5.6 40.0 6.6 53.3 9.1 64.0 8.8 66.4 9.1 67.6 11.6 77.2 ' +
        '7.2 40.1 8.0 49.7 8.1 53.3 10.6 64.0 10.3 66.4 13.1 77.2 13.4 78.4 16.3 86.7 8.4 40.1 9.3 53.3 ' +
        '11.7 64.0 11.5 66.4 14.3 77.2 14.6 78.4 17.9 87.9 37.0 44.7 37.2 43.8 26.5 47.1 37.4 42.9 40.7 ' +
        '50.2 25.6 47.2 37.7 42.0 39.9 42.4 5.8 45.8 5.0 45.2 5.6 44.6 11.2 46.6 4.9 46.3 4.2 45.8 3.9 ' +
        '45.2 4.0 44.7 4.7 44.1 12.6 44.3 11.8 47.3 13.6 43.8 12.5 48.0 10.9 41.9 14.5 43.4 17.7 73.6 ' +
        '12.9 72.4 17.9 74.3 11.2 72.5 18.1 74.9 9.6 72.6 15.1 69.3 18.6 81.0 30.8 83.7 31.1 84.6 18.6 ' +
        '80.1 31.6 83.7 31.9 84.9 18.6 79.2 32.5 83.7';
    const HEAD_MESH_E =
        '0 490 490 1 0 491 491 2 0 492 492 493 493 3 2 4 2 494 494 3 4 495 495 5 4 6 1 7 1 496 496 8 5 ' +
        '497 497 9 5 6 7 498 498 499 499 10 7 500 500 501 501 11 6 12 9 13 9 502 502 503 503 14 10 504 ' +
        '504 24 10 15 3 8 13 505 505 506 506 16 13 507 507 508 508 17 8 18 8 509 509 12 18 510 510 511 ' +
        '511 11 18 19 11 15 15 20 20 512 512 513 513 25 20 21 12 14 12 22 14 514 514 515 515 17 23 516 ' +
        '516 517 517 24 25 518 518 26 27 519 519 25 27 520 520 38 27 28 17 29 16 521 521 30 16 29 29 522 ' +
        '522 523 523 31 29 32 30 34 30 524 524 35 19 21 19 525 525 22 19 33 21 36 34 35 34 37 36 28 28 38 ' +
        '36 526 526 39 35 527 527 31 22 40 22 32 38 528 528 26 38 529 529 530 530 41 26 531 531 42 43 44 ' +
        '45 46 32 47 32 48 31 49 49 50 49 48 33 46 33 51 33 532 532 40 50 52 50 53 46 39 52 54 52 53 39 ' +
        '533 533 55 39 534 534 56 53 57 58 535 535 46 41 42 41 55 55 536 536 80 42 59 40 60 40 47 37 54 ' +
        '37 61 54 61 61 537 537 62 63 64 59 538 538 539 539 65 59 540 540 66 47 67 47 68 48 68 48 69 62 ' +
        '541 541 70 62 542 542 543 543 71 64 544 544 58 64 545 545 56 66 546 546 72 72 56 72 73 66 65 66 ' +
        '74 56 75 56 76 75 58 75 77 58 51 65 547 547 78 51 60 51 79 80 73 81 548 548 82 60 83 60 67 70 ' +
        '549 549 84 70 57 68 85 68 86 57 84 73 550 550 92 67 551 551 88 67 552 552 85 87 89 87 69 89 553 ' +
        '553 554 554 90 89 555 555 556 556 71 91 557 557 73 78 74 78 93 91 92 94 558 558 559 559 298 92 ' +
        '76 85 95 85 96 69 86 69 97 98 560 560 76 98 79 98 99 79 561 561 83 79 100 71 562 562 101 76 563 ' +
        '563 298 76 564 564 298 71 565 565 101 93 566 566 94 101 567 567 102 298 568 568 92 93 569 569 ' +
        '298 103 570 570 571 571 572 572 110 83 104 83 105 105 573 573 574 574 88 105 575 575 106 86 96 ' +
        '86 576 576 107 88 95 88 108 102 577 577 109 102 578 578 579 579 90 95 580 580 361 95 111 96 111 ' +
        '96 112 106 113 106 114 394 581 581 100 113 582 582 583 583 108 113 359 108 360 104 115 104 100 ' +
        '104 116 100 117 115 114 115 118 114 119 358 584 584 119 90 120 111 585 585 133 111 121 362 586 ' +
        '586 587 587 122 120 123 120 97 119 588 588 357 118 116 118 589 589 125 118 124 123 590 590 591 ' +
        '591 592 592 126 123 593 593 127 97 107 97 128 107 112 107 129 116 117 116 594 594 130 388 595 ' +
        '595 596 596 131 112 121 112 132 124 597 597 357 122 363 121 133 121 134 109 127 109 598 598 135 ' +
        '356 125 127 135 125 136 125 137 136 599 599 139 136 140 133 138 135 600 600 141 133 142 138 143 ' +
        '389 601 601 131 131 602 602 130 355 603 603 144 354 604 604 145 143 148 143 142 139 605 605 149 ' +
        '140 137 142 150 142 134 147 606 606 389 147 607 607 608 608 299 299 609 609 151 130 152 130 153 ' +
        '149 153 149 610 610 154 137 611 611 154 137 144 146 152 144 612 612 155 141 613 613 614 614 126 ' +
        '141 615 615 156 351 157 134 158 134 132 148 150 157 616 616 159 160 617 617 146 152 618 618 153 ' +
        '145 155 145 162 132 163 132 129 150 164 150 158 161 160 161 165 153 165 153 166 353 162 352 167 ' +
        '155 168 155 169 154 619 619 166 167 159 167 620 620 162 151 621 621 299 159 164 162 169 166 170 ' +
        '166 168 158 171 158 163 170 622 622 623 623 165 170 172 129 128 129 173 164 624 624 169 164 171 ' +
        '168 174 168 175 169 175 165 625 625 626 626 300 165 627 627 172 126 176 128 176 128 177 176 178 ' +
        '178 628 628 629 629 156 178 630 630 179 300 172 163 180 163 173 172 631 631 174 172 181 174 182 ' +
        '174 183 171 632 632 175 171 180 175 183 175 184 156 633 633 185 183 186 183 187 182 188 185 189 ' +
        '185 634 634 190 181 188 182 635 635 186 182 191 188 192 173 193 173 177 189 636 636 179 189 190 ' +
        '190 637 637 194 180 195 180 193 177 196 177 197 186 638 638 199 186 198 191 639 639 199 191 640 ' +
        '640 200 191 641 641 201 198 202 198 642 642 211 199 643 643 201 179 197 203 644 644 645 645 204 ' +
        '203 202 200 302 200 437 184 195 184 646 646 187 195 647 647 205 197 206 202 648 648 211 201 649 ' +
        '649 438 201 650 650 439 187 208 187 209 206 651 651 652 652 194 206 653 653 210 193 205 193 196 ' +
        '207 204 207 654 654 655 655 440 204 440 211 208 208 656 656 441 208 212 212 657 657 658 658 213 ' +
        '212 659 659 660 660 214 194 661 661 216 196 217 196 218 429 662 662 215 428 663 663 213 217 664 ' +
        '664 219 217 665 665 220 205 209 205 221 216 222 216 666 666 223 213 224 222 225 222 223 209 226 ' +
        '209 227 223 667 667 228 430 668 668 215 224 669 669 215 210 670 670 229 210 225 224 671 671 214 ' +
        '224 230 225 229 215 672 672 673 673 674 674 478 215 675 675 676 676 230 214 226 229 218 226 230 ' +
        '226 231 218 220 218 677 677 678 678 228 220 232 232 679 679 680 680 219 232 233 232 681 681 234 ' +
        '219 221 235 682 682 480 235 479 221 236 221 233 236 683 683 227 236 684 684 237 228 685 685 238 ' +
        '227 231 227 686 686 239 227 687 687 237 231 481 231 240 472 688 688 246 233 241 233 242 238 689 ' +
        '689 243 238 690 690 691 691 244 241 692 692 237 241 693 693 245 237 239 237 245 472 694 694 246 ' +
        '234 242 234 243 243 242 303 695 695 696 696 697 697 698 698 247 473 699 699 248 246 240 246 700 ' +
        '700 248 242 249 249 701 701 702 702 703 703 250 249 704 704 705 705 244 240 251 240 706 706 239 ' +
        '474 707 707 303 474 252 248 252 248 251 303 708 708 709 709 253 239 254 239 710 710 711 711 712 ' +
        '712 245 244 713 713 255 245 250 245 714 714 715 715 256 250 716 716 717 717 255 303 718 718 257 ' +
        '303 719 719 253 255 720 720 721 721 258 252 722 722 303 252 259 251 259 251 254 303 723 723 260 ' +
        '303 724 724 725 725 261 253 726 726 257 253 262 257 247 260 727 727 728 728 263 247 729 729 264 ' +
        '262 730 730 264 254 265 254 266 262 731 731 732 732 267 262 733 733 263 259 268 259 734 734 265 ' +
        '264 735 735 269 256 266 256 736 736 737 737 258 258 738 738 739 739 740 740 270 263 741 741 261 ' +
        '266 742 742 270 261 268 269 743 743 271 269 271 268 272 268 744 744 273 271 745 745 267 272 274 ' +
        '272 746 746 275 265 747 747 276 265 748 748 277 267 274 274 278 270 277 277 749 749 750 750 276 ' +
        '278 751 751 279 278 752 752 279 279 273 273 276 80 56 280 753 753 754 754 281 281 755 755 282 ' +
        '282 283 283 756 756 284 284 757 757 758 758 759 759 760 760 285 286 761 761 392 391 287 287 762 ' +
        '762 288 288 289 289 763 763 290 290 764 764 765 765 435 432 766 766 477 476 291 292 767 767 392 ' +
        '390 768 768 293 293 769 769 294 294 295 295 770 770 296 296 771 771 435 431 772 772 773 773 477 ' +
        '475 774 774 297 298 775 775 393 390 299 299 776 776 300 300 301 301 777 777 302 302 778 778 436 ' +
        '431 779 779 780 780 477 475 781 781 303 281 287 287 293 293 299 282 288 288 294 294 300 283 289 ' +
        '289 295 295 301 284 290 290 296 296 302 285 291 291 297 297 303 304 305 305 306 306 307 307 308 ' +
        '308 309 309 310 310 311 311 312 312 313 313 314 314 315 315 782 782 316 316 317 317 318 318 304 ' +
        '319 320 320 321 321 322 322 323 323 324 324 325 325 326 326 327 327 328 328 329 329 330 330 783 ' +
        '783 331 331 332 332 333 333 319 334 335 335 336 336 337 337 338 338 339 339 340 340 784 784 341 ' +
        '341 342 342 343 343 344 344 345 345 785 785 346 346 347 347 348 348 334 349 350 350 351 351 786 ' +
        '786 352 352 353 353 354 354 355 355 787 787 356 356 357 357 358 358 359 359 360 360 788 788 789 ' +
        '789 361 361 362 362 363 363 349 304 319 319 334 334 349 305 320 320 335 335 350 306 321 321 336 ' +
        '336 351 307 322 322 337 337 352 308 323 323 338 338 353 309 324 324 339 339 354 310 325 325 340 ' +
        '340 355 311 326 326 341 341 356 312 327 327 342 342 357 313 328 328 343 343 358 314 329 329 344 ' +
        '344 359 315 330 330 345 345 360 316 331 331 346 346 361 317 332 332 347 347 362 318 333 333 348 ' +
        '348 363 364 365 365 366 366 367 367 790 790 791 791 792 792 368 368 369 369 370 370 371 371 364 ' +
        '372 373 373 793 793 374 374 375 375 794 794 795 795 796 796 797 797 798 798 376 376 377 377 378 ' +
        '378 799 799 379 379 372 380 381 381 800 800 382 382 383 383 396 397 384 384 385 385 386 386 801 ' +
        '801 387 387 380 388 389 389 802 802 390 390 391 391 398 399 392 392 393 393 803 803 394 394 804 ' +
        '804 395 395 388 364 372 372 380 380 388 365 373 373 381 381 389 366 374 374 382 382 390 367 375 ' +
        '375 383 383 391 368 376 376 384 384 392 369 377 377 385 385 393 370 378 378 386 386 394 371 379 ' +
        '379 387 387 395 400 401 401 402 402 805 805 403 403 404 404 405 405 806 806 406 406 407 407 408 ' +
        '408 409 409 410 410 411 411 412 412 413 413 400 414 415 415 416 416 807 807 417 417 418 418 419 ' +
        '419 808 808 420 420 421 421 422 422 423 423 424 424 425 425 426 426 427 427 414 428 429 429 430 ' +
        '430 809 809 431 431 432 432 433 433 810 810 434 434 435 435 436 436 811 811 437 437 438 438 439 ' +
        '439 440 440 441 441 428 400 414 414 428 401 415 415 429 402 416 416 430 403 417 417 431 404 418 ' +
        '418 432 405 419 419 433 406 420 420 434 407 421 421 435 408 422 422 436 409 423 423 437 410 424 ' +
        '424 438 411 425 425 439 412 426 426 440 413 427 427 441 442 443 443 444 444 445 445 446 446 482 ' +
        '483 447 447 448 448 449 449 450 450 451 451 442 452 453 453 454 454 455 455 456 456 484 485 457 ' +
        '457 812 812 458 458 459 459 460 460 461 461 813 813 452 462 814 814 463 463 464 464 465 465 466 ' +
        '466 486 487 467 467 815 815 468 468 469 469 470 470 471 471 816 816 462 472 817 817 473 473 474 ' +
        '474 475 475 476 476 488 489 477 477 818 818 478 478 479 479 480 480 481 481 819 819 472 442 452 ' +
        '452 462 462 472 443 453 453 463 463 473 444 454 454 464 464 474 445 455 455 465 465 475 446 456 ' +
        '456 466 466 476 447 457 457 467 467 477 448 458 458 468 468 478 449 459 459 469 469 479 450 460 ' +
        '460 470 470 480 451 461 461 471 471 481';
    const HEAD_MESH_D =
        '111123322322222322222223332234343322333444444453444444544434445000004333444533356665335566346655' +
        '000560066445777744644667740066006773333307777777653433400007770777870877880008844476400887744444' +
        '444007787888775588808884488884488440088000088888886668844444887769999998980999999994787888459999' +
        '994555445066999999779987744494999998448899999999889998899999999999999999944544887888009999768890' +
        '999899998999989998799996689899099999556554455977009998889944999444999907655455876699999999999999' +
        '599999988888599999998555557799999999998898855668888776687555855885588885558885888888885885555666' +
        '766578887677775577677777766555556666667755577766777775555655577677777000666665566650007777555777' +
        '667777600760006666666666666666555555556655666666566600555565555555555578888999988887889999999988' +
        '878899999999988877889999999988877999999999999777888999999998888888899999999888888889999999988888' +
        '888889999999988888888888888888889999999999999999999998888888888889998888899999998888888999999998' +
        '889999999988889999999999999999888888999999998888888999999998888888899999999888888889999999999988' +
        '888888888989999999999997888888888777787888888777777778888887777777788888877777777877877877888888' +
        '888888877';

    // ── Brain graph ──
    //
    // A lateral brain as a NODE-AND-EDGE graph, not line work: this one is
    // assembled out of the neurons themselves, so the figure needs target
    // points and a wiring list, which is exactly what a graph is. Nothing is
    // stroked for it and there is no offscreen shell.
    //
    // Lifted from a low-poly brain graphic and subdivided twice on its own
    // faces. Subdividing faces rather than scattering new points and
    // re-triangulating is what keeps the silhouette exact and keeps every
    // original vertex where it was; the 30 hubs the graphic is built around
    // stay indices 0-29 and stay the highest-degree nodes.
    //
    // 345 nodes / 936 edges, in the same 0-100 authoring box as everything
    // else. Stored as flat strings and parsed once: as JS array literals the
    // same numbers cost roughly three times the source.
    const BRAIN_GRAPH_XY0 =
        '81.9 67.2 49.7 2.0 90.8 36.0 68.2 4.0 28.2 25.1 97.3 43.4 76.6 64.9 61.0 18.7 31.2 54.3 59.3 ' +
        '37.9 81.5 35.3 16.3 10.5 37.8 39.4 77.6 77.3 66.0 55.4 29.2 12.8 83.9 9.8 51.5 29.6 96.4 ' +
        '27.3 41.2 58.7 58.2 64.4 92.3 54.9 91.8 48.3 12.4 45.1 31.4 4.3 53.6 7.9 93.3 20.3 26.1 46.3 ' +
        '54.0 53.8 4.0 29.0';
    const BRAIN_GRAPH_E0 =
        '0 6 0 10 0 21 1 3 1 24 1 25 2 5 2 10 2 18 2 22 2 26 3 7 3 16 3 25 4 7 4 12 4 15 4 17 4 29 5 ' +
        '18 5 22 6 10 6 13 6 14 7 9 7 10 7 15 7 16 7 17 7 24 7 25 8 12 8 19 8 27 9 10 9 17 9 19 9 28 ' +
        '10 14 10 16 10 21 10 26 10 28 11 15 11 24 11 29 12 17 12 19 12 23 12 27 12 29 13 14 13 20 14 ' +
        '20 14 28 15 24 15 29 16 26 17 19 18 26 19 28 20 28 21 22 23 27 23 29 24 25';

    // level 1: 97 nodes / 244 edges
    const BRAIN_GRAPH_XY1 =
        '81.9 67.2 49.7 2.0 90.8 36.0 68.2 4.0 28.2 25.1 97.3 43.4 76.6 64.9 61.0 18.7 31.2 54.3 59.3 ' +
        '37.9 81.5 35.3 16.3 10.5 37.8 39.4 77.6 77.3 66.0 55.4 29.2 12.8 83.9 9.8 51.5 29.6 96.4 ' +
        '27.3 41.2 58.7 58.2 64.4 92.3 54.9 91.8 48.3 12.4 45.1 31.4 4.3 53.6 7.9 93.3 20.3 26.1 46.3 ' +
        '54.0 53.8 4.0 29.0 79.2 66.0 81.7 51.2 87.1 61.0 58.9 3.0 40.5 3.2 51.7 4.9 94.0 39.7 86.2 ' +
        '35.6 93.6 31.6 91.3 42.1 92.1 28.1 64.6 11.3 76.0 6.9 60.9 6.0 44.6 21.9 33.0 32.3 28.7 18.9 ' +
        '39.9 27.3 16.1 27.0 96.8 35.3 94.5 45.9 79.0 50.1 77.1 71.1 71.3 60.1 60.2 28.3 71.3 27.0 ' +
        '45.1 15.7 72.5 14.3 56.3 24.2 46.2 11.5 57.3 13.3 34.5 46.9 36.2 56.5 28.6 50.3 70.4 36.6 ' +
        '55.4 33.8 50.3 48.3 56.6 45.9 73.8 45.3 82.7 22.6 86.9 45.1 87.4 27.8 67.7 44.5 22.8 11.7 ' +
        '23.9 7.4 10.2 19.8 44.6 34.5 39.5 49.1 25.1 42.3 31.9 42.9 20.9 34.2 71.8 66.3 67.9 70.8 ' +
        '62.1 59.9 60.0 54.6 30.3 8.6 16.6 20.9 88.6 15.0 46.4 44.2 94.9 23.8 47.6 56.3 56.1 59.1 ' +
        '92.0 51.6 19.2 45.7 8.2 37.0 42.5 6.1 89.1 43.6';
    const BRAIN_GRAPH_E1 =
        '0 30 6 30 0 31 10 31 0 32 21 32 1 33 3 33 1 34 24 34 1 35 25 35 2 36 5 36 2 37 10 37 2 38 18 ' +
        '38 2 39 22 39 2 40 26 40 3 41 7 41 3 42 16 42 3 43 25 43 4 44 7 44 4 45 12 45 4 46 15 46 4 ' +
        '47 17 47 4 48 29 48 5 49 18 49 5 50 22 50 6 51 10 51 6 52 13 52 6 53 14 53 7 54 9 54 7 55 10 ' +
        '55 7 56 15 56 7 57 16 57 7 58 17 58 7 59 24 59 7 60 25 60 8 61 12 61 8 62 19 62 8 63 27 63 9 ' +
        '64 10 64 9 65 17 65 9 66 19 66 9 67 28 67 10 68 14 68 10 69 16 69 10 70 21 70 10 71 26 71 10 ' +
        '72 28 72 11 73 15 73 11 74 24 74 11 75 29 75 12 76 17 76 12 77 19 77 12 78 23 78 12 79 27 79 ' +
        '12 80 29 80 13 81 14 81 13 82 20 82 14 83 20 83 14 84 28 84 15 85 24 85 15 86 29 86 16 87 26 ' +
        '87 17 88 19 88 18 89 26 89 19 90 28 90 20 91 28 91 21 92 22 92 23 93 27 93 23 94 29 94 24 95 ' +
        '25 95 30 31 31 51 30 51 31 32 32 70 31 70 33 35 35 43 33 43 34 95 35 95 34 35 36 49 38 49 36 ' +
        '38 36 39 39 50 36 50 37 96 70 96 92 96 39 96 37 40 40 71 37 71 38 89 40 89 38 40 41 57 42 57 ' +
        '41 42 41 43 43 60 41 60 44 56 46 56 44 46 44 47 47 58 44 58 45 76 47 76 45 47 45 48 48 80 45 ' +
        '80 46 86 48 86 46 48 51 68 53 68 51 53 52 53 53 81 52 81 54 64 55 64 54 55 54 58 58 65 54 65 ' +
        '55 69 57 69 55 57 56 59 59 85 56 85 59 60 60 95 59 95 61 79 63 79 61 63 61 62 62 77 61 77 64 ' +
        '67 67 72 64 72 65 88 66 88 65 66 66 90 67 90 66 67 68 72 72 84 68 84 69 71 71 87 69 87 73 85 ' +
        '74 85 73 74 73 75 75 86 73 86 76 77 77 88 76 88 78 93 79 93 78 79 78 80 80 94 78 94 81 83 82 ' +
        '83 81 82 83 84 84 91 83 91';
    const BRAIN_GRAPH_XY2 =
        '81.9 67.2 49.7 2.0 90.8 36.0 68.2 4.0 28.2 25.1 97.3 43.4 76.6 64.9 61.0 18.7 31.2 54.3 59.3 ' +
        '37.9 81.5 35.3 16.3 10.5 37.8 39.4 77.6 77.3 66.0 55.4 29.2 12.8 83.9 9.8 51.5 29.6 96.4 ' +
        '27.3 41.2 58.7 58.2 64.4 92.3 54.9 91.8 48.3 12.4 45.1 31.4 4.3 53.6 7.9 93.3 20.3 26.1 46.3 ' +
        '54.0 53.8 4.0 29.0 79.2 66.0 81.7 51.2 87.1 61.0 58.9 3.0 40.5 3.2 51.7 4.9 94.0 39.7 86.2 ' +
        '35.6 93.6 31.6 91.3 42.1 92.1 28.1 64.6 11.3 76.0 6.9 60.9 6.0 44.6 21.9 33.0 32.3 28.7 18.9 ' +
        '39.9 27.3 16.1 27.0 96.8 35.3 94.5 45.9 79.0 50.1 77.1 71.1 71.3 60.1 60.2 28.3 71.3 27.0 ' +
        '45.1 15.7 72.5 14.3 56.3 24.2 46.2 11.5 57.3 13.3 34.5 46.9 36.2 56.5 28.6 50.3 70.4 36.6 ' +
        '55.4 33.8 50.3 48.3 56.6 45.9 73.8 45.3 82.7 22.6 86.9 45.1 87.4 27.8 67.7 44.5 22.8 11.7 ' +
        '23.9 7.4 10.2 19.8 44.6 34.5 39.5 49.1 25.1 42.3 31.9 42.9 20.9 34.2 71.8 66.3 67.9 70.8 ' +
        '62.1 59.9 60.0 54.6 30.3 8.6 16.6 20.9 88.6 15.0 46.4 44.2 94.9 23.8 47.6 56.3 56.1 59.1 ' +
        '92.0 51.6 19.2 45.7 8.2 37.0 42.5 6.1 89.1 43.6 80.5 66.6 77.9 65.5 81.8 59.2 81.6 43.2 84.5 ' +
        '64.1 89.7 57.9 54.3 2.5 63.6 3.5 45.1 2.6 36.0 3.8 50.7 3.4 52.6 6.4 92.4 37.8 95.7 41.5 ' +
        '88.5 35.8 83.8 35.4 92.2 33.8 95.0 29.5 91.1 39.1 91.5 45.2 91.4 32.0 92.7 24.2 66.4 7.7 ' +
        '62.8 15.0 72.1 5.5 80.0 8.4 64.5 5.0 57.3 6.9 36.4 23.5 52.8 20.3 30.6 28.7 35.4 35.9 28.5 ' +
        '22.0 29.0 15.9 34.1 26.2 45.7 28.5 22.2 26.0 10.1 28.0 97.1 39.3 96.6 31.3 95.9 44.6 93.2 ' +
        '47.1 77.8 57.5 80.3 42.7 76.8 68.0 77.3 74.2 73.9 62.5 68.7 57.8 60.6 23.5 59.7 33.1 66.2 ' +
        '22.8 76.4 31.1 53.1 17.2 37.2 14.3 66.8 16.5 78.2 12.0 58.7 21.4 53.9 26.9 53.6 15.1 38.8 ' +
        '7.9 59.2 16.0 55.5 10.6 32.8 50.6 36.1 43.2 33.7 55.4 38.7 57.6 29.9 52.3 27.4 48.3 64.9 ' +
        '37.2 76.0 35.9 57.4 35.8 53.5 31.7 54.8 43.1 45.7 53.5 58.0 41.9 55.3 49.8 77.6 40.3 69.9 ' +
        '50.3 82.1 28.9 83.3 16.2 84.2 40.2 89.6 50.0 84.5 31.5 90.4 24.0 74.6 39.9 60.9 49.2 19.5 ' +
        '11.1 26.0 12.2 20.1 9.0 27.6 5.9 13.2 15.1 7.1 24.4 41.2 37.0 48.1 32.1 38.6 44.3 40.3 53.9 ' +
        '31.4 40.9 18.7 43.7 34.8 41.2 29.0 44.6 29.3 36.8 12.5 31.6 74.7 71.8 68.9 60.8 72.8 74.0 ' +
        '63.1 67.6 64.1 57.6 60.2 62.2 63.0 55.0 57.0 54.2 29.8 10.7 30.8 6.5 22.9 16.8 10.3 24.9 ' +
        '86.3 12.4 91.0 17.7 48.9 36.9 43.8 51.4 95.6 25.5 94.1 22.0 44.4 57.5 50.8 55.0 57.2 61.8 ' +
        '55.0 56.5 92.2 53.2 91.9 50.0 15.8 45.4 22.7 46.0 10.3 41.1 6.1 33.0 36.9 5.2 48.1 7.0 80.5 ' +
        '58.6 80.4 50.7 79.1 58.1 84.4 56.1 87.0 53.0 84.3 48.1 55.3 4.0 56.3 5.4 59.9 4.5 41.5 4.6 ' +
        '47.1 5.5 46.1 4.0 95.4 37.5 95.2 33.5 93.8 35.6 92.7 40.9 92.9 44.0 94.3 42.8 87.6 39.6 88.0 ' +
        '44.3 90.6 47.6 90.2 42.9 89.1 31.9 89.7 27.9 86.8 31.7 94.2 27.7 93.5 25.9 92.8 29.9 68.5 ' +
        '12.8 74.3 10.6 70.3 9.1 62.8 8.7 59.1 9.6 61.0 12.3 44.9 18.8 36.9 17.3 36.7 20.4 42.3 24.6 ' +
        '48.1 25.8 50.5 23.0 38.8 33.4 42.3 30.9 36.4 29.8 24.6 29.6 18.5 30.6 26.9 33.2 22.7 19.9 ' +
        '16.4 24.0 22.4 23.0 76.4 47.7 72.5 52.7 75.2 55.1 74.2 65.6 71.5 63.2 74.4 68.7 65.3 32.4 ' +
        '70.8 31.8 65.7 27.6 58.2 26.2 55.8 29.0 57.8 31.0 77.0 24.8 77.6 18.4 71.9 20.6 45.7 13.6 ' +
        '38.3 10.0 37.7 12.2 51.8 12.4 49.9 9.7 44.4 8.8 33.2 44.9 30.3 46.6 31.6 48.6 35.3 51.7 37.8 ' +
        '52.8 37.0 48.0 63.5 41.2 62.2 45.2 69.1 40.6 50.9 39.0 48.3 46.2 52.8 41.0 48.9 52.3 52.1 ' +
        '51.1 53.5 47.1 70.8 44.9 63.9 49.6 66.9 49.9 85.1 25.2 88.0 21.4 85.7 18.8 26.5 10.1 27.1 ' +
        '8.0 23.3 9.5 16.5 15.7 13.4 20.3 19.7 16.3 42.1 41.8 42.9 46.6 45.5 39.4 22.2 44.0 25.6 44.3 ' +
        '28.5 42.6 23.0 38.2 14.5 35.6 16.6 39.6 67.0 63.1 65.0 65.4 69.9 68.6 61.1 57.2 58.1 56.8 ' +
        '59.1 59.5 89.3 39.3 85.9 39.9 91.1 46.4 90.1 48.8';
    const BRAIN_GRAPH_E2 =
        '0 97 30 97 6 98 30 98 0 99 31 99 10 100 31 100 0 101 32 101 21 102 32 102 1 103 33 103 3 104 ' +
        '33 104 1 105 34 105 24 106 34 106 1 107 35 107 25 108 35 108 2 109 36 109 5 110 36 110 2 111 ' +
        '37 111 10 112 37 112 2 113 38 113 18 114 38 114 2 115 39 115 22 116 39 116 2 117 40 117 26 ' +
        '118 40 118 3 119 41 119 7 120 41 120 3 121 42 121 16 122 42 122 3 123 43 123 25 124 43 124 4 ' +
        '125 44 125 7 126 44 126 4 127 45 127 12 128 45 128 4 129 46 129 15 130 46 130 4 131 47 131 ' +
        '17 132 47 132 4 133 48 133 29 134 48 134 5 135 49 135 18 136 49 136 5 137 50 137 22 138 50 ' +
        '138 6 139 51 139 10 140 51 140 6 141 52 141 13 142 52 142 6 143 53 143 14 144 53 144 7 145 ' +
        '54 145 9 146 54 146 7 147 55 147 10 148 55 148 7 149 56 149 15 150 56 150 7 151 57 151 16 ' +
        '152 57 152 7 153 58 153 17 154 58 154 7 155 59 155 24 156 59 156 7 157 60 157 25 158 60 158 ' +
        '8 159 61 159 12 160 61 160 8 161 62 161 19 162 62 162 8 163 63 163 27 164 63 164 9 165 64 ' +
        '165 10 166 64 166 9 167 65 167 17 168 65 168 9 169 66 169 19 170 66 170 9 171 67 171 28 172 ' +
        '67 172 10 173 68 173 14 174 68 174 10 175 69 175 16 176 69 176 10 177 70 177 21 178 70 178 ' +
        '10 179 71 179 26 180 71 180 10 181 72 181 28 182 72 182 11 183 73 183 15 184 73 184 11 185 ' +
        '74 185 24 186 74 186 11 187 75 187 29 188 75 188 12 189 76 189 17 190 76 190 12 191 77 191 ' +
        '19 192 77 192 12 193 78 193 23 194 78 194 12 195 79 195 27 196 79 196 12 197 80 197 29 198 ' +
        '80 198 13 199 81 199 14 200 81 200 13 201 82 201 20 202 82 202 14 203 83 203 20 204 83 204 ' +
        '14 205 84 205 28 206 84 206 15 207 85 207 24 208 85 208 15 209 86 209 29 210 86 210 16 211 ' +
        '87 211 26 212 87 212 17 213 88 213 19 214 88 214 18 215 89 215 26 216 89 216 19 217 90 217 ' +
        '28 218 90 218 20 219 91 219 28 220 91 220 21 221 92 221 22 222 92 222 23 223 93 223 27 224 ' +
        '93 224 23 225 94 225 29 226 94 226 24 227 95 227 25 228 95 228 30 229 31 229 31 230 51 230 ' +
        '30 231 51 231 31 232 32 232 32 233 70 233 31 234 70 234 33 235 35 235 35 236 43 236 33 237 ' +
        '43 237 34 238 95 238 35 239 95 239 34 240 35 240 36 241 49 241 38 242 49 242 36 243 38 243 ' +
        '36 244 39 244 39 245 50 245 36 246 50 246 37 247 96 247 70 248 96 248 92 249 96 249 39 250 ' +
        '96 250 37 251 40 251 40 252 71 252 37 253 71 253 38 254 89 254 40 255 89 255 38 256 40 256 ' +
        '41 257 57 257 42 258 57 258 41 259 42 259 41 260 43 260 43 261 60 261 41 262 60 262 44 263 ' +
        '56 263 46 264 56 264 44 265 46 265 44 266 47 266 47 267 58 267 44 268 58 268 45 269 76 269 ' +
        '47 270 76 270 45 271 47 271 45 272 48 272 48 273 80 273 45 274 80 274 46 275 86 275 48 276 ' +
        '86 276 46 277 48 277 51 278 68 278 53 279 68 279 51 280 53 280 52 281 53 281 53 282 81 282 ' +
        '52 283 81 283 54 284 64 284 55 285 64 285 54 286 55 286 54 287 58 287 58 288 65 288 54 289 ' +
        '65 289 55 290 69 290 57 291 69 291 55 292 57 292 56 293 59 293 59 294 85 294 56 295 85 295 ' +
        '59 296 60 296 60 297 95 297 59 298 95 298 61 299 79 299 63 300 79 300 61 301 63 301 61 302 ' +
        '62 302 62 303 77 303 61 304 77 304 64 305 67 305 67 306 72 306 64 307 72 307 65 308 88 308 ' +
        '66 309 88 309 65 310 66 310 66 311 90 311 67 312 90 312 66 313 67 313 68 314 72 314 72 315 ' +
        '84 315 68 316 84 316 69 317 71 317 71 318 87 318 69 319 87 319 73 320 85 320 74 321 85 321 ' +
        '73 322 74 322 73 323 75 323 75 324 86 324 73 325 86 325 76 326 77 326 77 327 88 327 76 328 ' +
        '88 328 78 329 93 329 79 330 93 330 78 331 79 331 78 332 80 332 80 333 94 333 78 334 94 334 ' +
        '81 335 83 335 82 336 83 336 81 337 82 337 83 338 84 338 84 339 91 339 83 340 91 340 97 99 99 ' +
        '229 97 229 98 231 139 231 98 139 99 101 101 232 99 232 100 234 177 234 100 177 100 140 140 ' +
        '230 100 230 102 178 178 233 102 233 103 107 107 235 103 235 104 237 123 237 104 123 105 240 ' +
        '107 240 105 107 106 227 227 238 106 238 108 239 228 239 108 228 108 124 124 236 108 236 109 ' +
        '243 113 243 109 113 109 115 115 244 109 244 110 246 137 246 110 137 110 135 135 241 110 241 ' +
        '111 341 247 341 250 341 115 341 111 117 117 251 111 251 112 253 179 253 112 179 112 342 177 ' +
        '342 248 342 247 342 113 256 117 256 113 117 114 242 136 242 114 136 114 215 215 254 114 254 ' +
        '116 343 250 343 249 343 222 343 116 138 138 245 116 245 118 255 216 255 118 216 118 180 180 ' +
        '252 118 252 119 259 121 259 119 121 119 123 123 260 119 260 120 262 157 262 120 157 120 151 ' +
        '151 257 120 257 122 258 152 258 122 152 124 158 158 261 124 261 125 265 129 265 125 129 125 ' +
        '131 131 266 125 266 126 268 153 268 126 153 126 149 149 263 126 263 127 271 131 271 127 131 ' +
        '127 133 133 272 127 272 128 274 197 274 128 197 128 189 189 269 128 269 129 277 133 277 129 ' +
        '133 130 264 150 264 130 150 130 209 209 275 130 275 132 270 190 270 132 190 132 154 154 267 ' +
        '132 267 134 276 210 276 134 210 134 198 198 273 134 273 139 280 143 280 139 143 140 173 173 ' +
        '278 140 278 141 143 143 281 141 281 142 283 199 283 142 199 144 279 174 279 144 174 144 200 ' +
        '200 282 144 282 145 286 147 286 145 147 145 153 153 287 145 287 146 289 167 289 146 167 146 ' +
        '165 165 284 146 284 147 292 151 292 147 151 148 285 166 285 148 166 148 175 175 290 148 290 ' +
        '149 155 155 293 149 293 150 295 207 295 150 207 152 291 176 291 152 176 154 168 168 288 154 ' +
        '288 155 157 157 296 155 296 156 298 227 298 156 227 156 208 208 294 156 294 158 228 228 297 ' +
        '158 297 159 301 163 301 159 163 159 161 161 302 159 302 160 304 191 304 160 191 160 195 195 ' +
        '299 160 299 162 192 192 303 162 303 164 300 196 300 164 196 165 171 171 305 165 305 166 307 ' +
        '181 307 166 181 167 310 169 310 167 169 168 213 213 308 168 308 169 313 171 313 169 171 170 ' +
        '309 214 309 170 214 170 217 217 311 170 311 172 312 218 312 172 218 172 182 182 306 172 306 ' +
        '173 181 181 314 173 314 174 316 205 316 174 205 175 179 179 317 175 317 176 319 211 319 176 ' +
        '211 178 344 221 344 249 344 248 344 180 212 212 318 180 318 182 206 206 315 182 315 183 322 ' +
        '185 322 183 185 183 187 187 323 183 323 184 325 209 325 184 209 184 207 207 320 184 320 186 ' +
        '321 208 321 186 208 188 210 210 324 188 324 189 191 191 326 189 326 190 328 213 328 190 213 ' +
        '192 214 214 327 192 327 193 331 195 331 193 195 193 197 197 332 193 332 194 334 225 334 194 ' +
        '225 194 223 223 329 194 329 196 330 224 330 196 224 198 226 226 333 198 333 199 337 201 337 ' +
        '199 201 200 203 203 335 200 335 202 336 204 336 202 204 203 205 205 338 203 338 204 340 219 ' +
        '340 204 219 206 220 220 339 206 339 229 230 230 231 229 231 232 233 233 234 232 234 235 236 ' +
        '236 237 235 237 238 239 239 240 238 240 241 242 242 243 241 243 244 245 245 246 244 246 251 ' +
        '252 252 253 251 253 254 255 255 256 254 256 257 258 258 259 257 259 260 261 261 262 260 262 ' +
        '263 264 264 265 263 265 266 267 267 268 266 268 269 270 270 271 269 271 272 273 273 274 272 ' +
        '274 275 276 276 277 275 277 278 279 279 280 278 280 281 282 282 283 281 283 284 285 285 286 ' +
        '284 286 287 288 288 289 287 289 290 291 291 292 290 292 293 294 294 295 293 295 296 297 297 ' +
        '298 296 298 299 300 300 301 299 301 302 303 303 304 302 304 305 306 306 307 305 307 308 309 ' +
        '309 310 308 310 311 312 312 313 311 313 314 315 315 316 314 316 317 318 318 319 317 319 320 ' +
        '321 321 322 320 322 323 324 324 325 323 325 326 327 327 328 326 328 329 330 330 331 329 331 ' +
        '332 333 333 334 332 334 335 336 336 337 335 337 338 339 339 340 338 340';

    // Parse the flat strings once and cache. Nodes keep their index: the edge
    // list refers to them, and so does formIdx once a neuron is assigned.
    // ── Graph figures ──
    //
    // Two figures, one mechanism. Each is a list of density levels of the SAME
    // graph, and the neuron budget picks between them: `NEURON_COUNT` is 200
    // (70 on mobile) and 45% of that is ai, so a bio stage has about 110 cells
    // on a desktop and 38 on a phone. A level whose junctions the budget cannot
    // fill is not a sparser figure, it is a broken one — the edges meeting an
    // empty node have nothing to join — so only levels that fit are offered.

    // ── Robot arm (stage 7) ──
    //
    // Authored, not traced. Three stock wireframes were run through
    // tools/trace-lineart.js first and none survived the budget: the technical
    // one lost its joint circles, the mesh ones have no outline to preserve at
    // all, and every one of them was watermarked stock whose licence the
    // shipped geometry would have inherited.
    //
    // tools/make-arm.js builds it in 3D — base, three cylinder joints, two box
    // links, and a two-segment claw on each side — then projects once,
    // orthographically, because the mesh applies its own perspective and two
    // stacked read as a lens error. Re-run that tool to change the pose; do not
    // edit these arrays by hand.
    //
    // The coarse level is FLAT rather than a thinner 3D version: mobile is
    // NEURON_COUNT_MOBILE 70 at 45% ai, about 31 cells, and a box costs eight
    // nodes before the figure has said anything. The head graph hit the same
    // wall at 34 and made the same trade.
    const ARM_XY0 =
        '34.4 88.3 0 80.4 0 58.5 34.4 66.4 24.1 56.4 10.3 46.5 27.5 5.4 41.3 15.3 ' +
        '35.6 17.2 33.2 3.5 64.4 3.4 66.8 17.1 26.3 53.6 17.2 61.8 8.1 49.4 17.2 ' +
        '41.1 41.4 12 34.4 18.3 27.4 8.7 34.4 2.4 70.4 11.3 63.2 14.4 63.2 4.9 91.4 ' +
        '3.6 93.5 0 100 8.4 93.5 33.3 91.4 28.8 100 27.9';
    const ARM_E0 =
        '0 1 1 2 2 3 3 0 4 5 5 6 6 7 7 4 8 9 9 10 10 11 11 8 12 13 13 14 14 15 15 ' +
        '12 16 17 17 18 18 19 19 16 20 21 21 22 22 20 2 12 3 14 1 13 4 13 6 16 8 18 ' +
        '10 20 23 24 23 25 24 25 26 27 26 28 27 28 22 23 22 24 22 27';
    const ARM_XY1 =
        '51.1 77.1 36.7 84.3 14.3 68.6 0 75.9 14.3 60.9 0 68.2 51.1 69.4 36.7 76.7 ' +
        '40.7 68.9 31.6 73.6 19.5 64 10.3 68.6 19.5 50.9 10.3 55.5 40.7 55.8 31.6 ' +
        '60.4 35 49.7 28.5 53 22.6 40.7 16.1 44 38.1 3.7 31.5 7.1 50.5 12.7 44 16 ' +
        '44.7 14.7 39.5 17.4 42.5 2.4 37.3 5.1 70.6 2.3 65.4 4.9 72.7 14.6 67.5 ' +
        '17.2 38 46.6 29.5 50.9 33.9 53.7 25.4 58 25.7 51.8 17.2 56.1 21.6 42.8 ' +
        '13.1 47.1 25.7 35.7 17.2 40 33.9 37.6 25.4 41.9 50.6 9.7 44 13 47.4 15.1 ' +
        '40.9 18.4 41.1 13.7 34.6 17 38 6.8 31.5 10.1 41.1 1.3 34.6 4.6 47.4 2.8 ' +
        '40.9 6.1 75.7 9.6 71.1 11.9 71.3 13.5 66.8 15.9 67 7.6 62.4 9.9 71.3 3.7 ' +
        '66.8 6 78.8 16.4 72.9 19.4 78.8 3.3 72.9 6.2 86.5 5.1 80.6 8 86.5 18.2 ' +
        '80.6 21.2 86.3 9.4 83.7 4.4 80.8 5.9 83.5 10.8 93.5 3.2 95.3 0 93 1.2 91.2 ' +
        '4.4 100 8.1 83.7 19.7 86.3 16 83.5 17.5 80.8 21.2 95.3 30 93.5 25.9 91.2 ' +
        '27 93 31.1 100 25.7';
    const ARM_E1 =
        '0 2 2 4 4 6 6 0 1 3 3 5 5 7 7 1 0 1 2 3 4 5 6 7 8 10 10 12 12 14 14 8 9 11 ' +
        '11 13 13 15 15 9 8 9 10 11 12 13 14 15 0 8 1 9 2 10 3 11 4 12 5 13 6 14 7 ' +
        '15 16 18 18 20 20 22 22 16 17 19 19 21 21 23 23 17 16 17 18 19 20 21 22 23 ' +
        '24 26 26 28 28 30 30 24 25 27 27 29 29 31 31 25 24 25 26 27 28 29 30 31 32 ' +
        '34 34 36 36 38 38 40 40 42 42 32 33 35 35 37 37 39 39 41 41 43 43 33 32 33 ' +
        '34 35 36 37 38 39 40 41 42 43 44 46 46 48 48 50 50 52 52 54 54 44 45 47 47 ' +
        '49 49 51 51 53 53 55 55 45 44 45 46 47 48 49 50 51 52 53 54 55 56 58 58 60 ' +
        '60 62 62 56 57 59 59 61 61 63 63 57 56 57 58 59 60 61 62 63 12 32 14 38 13 ' +
        '33 15 39 16 34 17 35 20 44 21 45 24 50 25 51 28 56 29 57 64 66 66 68 68 70 ' +
        '70 64 65 67 67 69 69 71 71 65 64 65 66 67 68 69 70 71 56 64 57 65 60 66 61 ' +
        '67 72 73 73 74 74 75 75 72 76 77 77 78 78 79 79 76 72 76 73 77 74 78 75 79 ' +
        '76 80 77 80 78 80 79 80 81 82 82 83 83 84 84 81 85 86 86 87 87 88 88 85 81 ' +
        '85 82 86 83 87 84 88 85 89 86 89 87 89 88 89 70 72 71 75 68 82 69 83';

    const GRAPH_FIGURES = {
        brainGraph: {
            raw: [[BRAIN_GRAPH_XY0, BRAIN_GRAPH_E0], [BRAIN_GRAPH_XY1, BRAIN_GRAPH_E1],
                  [BRAIN_GRAPH_XY2, BRAIN_GRAPH_E2]],
            kind: 'bio',
            fitW: 'BRAIN_FIT_W', fitH: 'BRAIN_FIT_H', scale: 0.85,
            // The source graphic faces left and the figure has to face the
            // page's content, which is on the right. Mirroring here rather than
            // in the coordinates keeps the extracted data faithful to the
            // source, and mirroring about the figure's own centre leaves the
            // offsets and the edge list untouched.
            mirror: true,
        },
        armGraph: {
            kind: 'ai',
            // The fine level is 90 nodes and the ai half is EXACTLY 90
            // (NEURON_COUNT 200 x AI_RATIO 0.45), so this figure sits right on
            // its budget with nothing to spare — and there is no middle level
            // to fall back to, because a 3D arm cannot go below ~74 nodes
            // without losing a box. Anything that lowers the ai count by one
            // drops the whole stage to the 29-node COARSE level, which is not a
            // sparser arm but a different and much worse one. That is why the
            // kind split is exact rather than a coin flip; see init().
            raw: [[ARM_XY0, ARM_E0], [ARM_XY1, ARM_E1]],
            fitW: 'ARM_FIT_W', fitH: 'ARM_FIT_H',
            // The figure is authored facing right and stage 7 puts it on the
            // right of the viewport, so it has to turn and face the copy. Same
            // flip the brain uses, and for the same reason.
            mirror: true,
            // An ai cell is a plain circle with no dendrites, so the somata
            // never smear the way the head's did: this can run near the
            // brain's size rather than the head's.
            scale: 0.8,
            // A MACHINE is read from its rails and its rings, and both are
            // line work — where the brain is a blob whose sparse wiring still
            // reads as a mesh, an arm drawn in hairlines over 650px reads as
            // scaffolding with nothing built on it. The preview that this
            // figure was signed off on strokes at ~1% of the figure's width;
            // WIRE_WIDTH_FORM at that size is a fifth of that. Some of the gap
            // is closed here and the rest by ARM_FIT_*, which shrinks the
            // figure so the same ink covers more of it.
            wireAlpha: 1.15, wireWidth: 1.5,
        },
        headGraph: {
            kind: 'bio',
            raw: [[HEAD_MESH_XY, HEAD_MESH_E, HEAD_MESH_D]],
            fitW: 'HEAD_GRAPH_FIT_W', fitH: 'HEAD_GRAPH_FIT_H',
            // More vertices than cells. Cells take an even spread of them and
            // the rest are bare junctions the mesh's wire runs through — see
            // buildGraphShape and drawJunctionWires.
            junctions: true,
            // Cells are spread evenly, so they all have room: one size — and
            // a small one, because here the MESH is the figure and the cells
            // are what lives on it. At the brain's size they read as noise
            // over the features.
            scale: 0.75,
            // Faces the viewer's left in the source; turned toward the copy.
            mirror: true,
            // The FRONT wire's weight; depth thins it toward the back
            // (JUNCTION_WIDTH_BACK, JUNCTION_ALPHA_BACK), so the near cheek
            // is drawn at ~2px and the far side at a hairline.
            wireAlpha: 1.15, wireWidth: 1.6,
        },
    };

    // Which half of the mesh a figure is made of — for the lane the figure
    // rides, and for deciding which neurons a formation is allowed to fade out.
    function figureKind(name) {
        if (!name) return null;
        if (name === 'network') return 'ai';
        if (GRAPH_FIGURES[name]) return GRAPH_FIGURES[name].kind || 'bio';
        return null;
    }

    function graphLevels(name, count) {
        const def = GRAPH_FIGURES[name];
        if (!def) return null;
        if (!def.levels) {
            def.levels = def.raw.map(([xy, ed, dp]) => {
                const f = xy.split(' ').map(Number), nodes = [];
                for (let i = 0; i + 1 < f.length; i += 2) nodes.push({ x: f[i], y: f[i + 1] });
                const e = ed.split(' ').map(Number), edges = [];
                for (let i = 0; i + 1 < e.length; i += 2) edges.push([e[i], e[i + 1]]);
                // Optional: one depth digit per edge, 0 (back) .. 9 (front).
                const depth = dp ? Array.from(dp, Number) : null;
                return { nodes, edges, depth };
            });
        }
        let pick = def.levels[0];
        for (const lv of def.levels) if (lv.nodes.length <= count) pick = lv;
        // A figure with junctions never needs a cell per vertex, so it always
        // takes its densest level.
        if (def.junctions) pick = def.levels[def.levels.length - 1];
        return { def, level: pick };
    }

    // Per-node cell size, from the edges that meet each node.
    //
    // A node's local edge length is a direct measure of how much room it has:
    // a feature IS its short edges — an eye ring, a nostril, a lip — while the
    // cranium and cheek panels span the long ones. So the median incident edge
    // length, against the median across the figure, says how big that cell may
    // be without covering what it sits on.
    //
    // GRAPH_CELL_GAMMA is above 1, which WIDENS the ratio rather than taming it.
    // That is the opposite of the first version, and the first version was
    // wrong: the head's raw ratios only span 0.81 to 1.88, so a gamma under 1
    // compressed an already narrow range and the face stayed a mush. The clamp
    // holds both ends — nothing smaller than a dot, nothing wider than the
    // brain's own cells.
    function nodeCellScales(g) {
        const P = g.nodes;
        const len = g.edges.map(([a, b]) => Math.hypot(P[a].x - P[b].x, P[a].y - P[b].y));
        const inc = P.map(() => []);
        g.edges.forEach(([a, b], i) => { inc[a].push(len[i]); inc[b].push(len[i]); });
        const med = (arr) => {
            if (!arr.length) return 0;
            const s = arr.slice().sort((p, q) => p - q), h = s.length >> 1;
            return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2;
        };
        const per = inc.map(med);
        const ref = med(per.filter(v => v > 0)) || 1;
        const shape = (v) => Math.min(CFG.GRAPH_CELL_MAX, Math.max(CFG.GRAPH_CELL_MIN,
            Math.pow((v || ref) / ref, CFG.GRAPH_CELL_GAMMA)));
        return { node: per.map(shape), edge: len.map(shape) };
    }

    // Lay `count` neuron targets on a graph.
    //
    // Nodes come FIRST and are never dropped. Whatever is left over is spread
    // along the edges BY LENGTH rather than per edge, so the cells are evenly
    // spaced instead of bunching on the short ones, and the rounding remainder
    // is carried along the list or the total lands tens of cells short.
    function buildGraphShape(name, count) {
        const got = graphLevels(name, count || 0);
        if (!got) return null;
        const { def, level: g } = got;
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (const n of g.nodes) {
            x0 = Math.min(x0, n.x); x1 = Math.max(x1, n.x);
            y0 = Math.min(y0, n.y); y1 = Math.max(y1, n.y);
        }
        const bw = Math.max(1, x1 - x0), bh = Math.max(1, y1 - y0);
        const fitW = stacked() ? CFG.STACK_FIT_W : CFG[def.fitW];
        const fitH = stacked() ? CFG.STACK_FIT_H : CFG[def.fitH];
        const k = Math.min((W * fitW) / bw, (H * fitH) / bh);
        const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
        const sx = def.mirror ? -1 : 1;
        const at = (n, s) => ({ x: sx * (n.x - cx) * k, y: (n.y - cy) * k, z: 0, g: 1, s: s || 1 });

        // Junctions: more vertices than cells. Pick `count` of them spread as
        // evenly as possible (farthest-point sampling, deterministic), put
        // those first so a cell's slot IS its vertex index, and return the
        // rest as bare junctions. Edges keep pointing into the reordered list,
        // so an edge with an end past pts.length runs to a junction; those are
        // drawn by drawJunctionWires, and buildConnections simply finds no
        // neuron for them.
        if (def.junctions && count > 0 && g.nodes.length > count) {
            // Cells stay one density whatever size the figure is drawn at.
            // On a phone the face is half its desktop height, and all ~110
            // cells on a quarter of the area buried the mesh in somata; the
            // cells left without a slot simply fade, as on stage 3.
            const area = Math.pow(bh * k / CFG.JUNCTION_REF_H, 2);
            count = Math.max(1, Math.round(count * Math.min(1, Math.max(0.3, area))));
            const N = g.nodes.length, P = g.nodes;
            // Each vertex's degree, and its depth: the nearest of the wires
            // that meet it (an edge with no depth counts as the front).
            const deg = new Int32Array(N), nd = new Uint8Array(N);
            g.edges.forEach(([a, b], i) => {
                deg[a]++; deg[b]++;
                const v = g.depth ? g.depth[i] : 9;
                if (v > nd[a]) nd[a] = v;
                if (v > nd[b]) nd[b] = v;
            });
            // Cells go on REAL junctions only, where three or more runs meet,
            // and never on the far side. A degree-2 vertex is a point along a
            // traced curve, and a cell there sits in the middle of a line.
            const ok = new Uint8Array(N);
            let eligible = 0;
            for (let i = 0; i < N; i++) if (deg[i] >= 3 && nd[i] > 0) { ok[i] = 1; eligible++; }
            count = Math.min(count, eligible);
            const d = new Float64Array(N).fill(Infinity);
            let mx = 0, my = 0;
            for (let i = 0; i < N; i++) if (ok[i]) { mx += P[i].x; my += P[i].y; }
            mx /= eligible || 1; my /= eligible || 1;
            let cur = -1, best = Infinity;
            for (let i = 0; i < N; i++) {
                if (!ok[i]) continue;
                const v = (P[i].x - mx) ** 2 + (P[i].y - my) ** 2;
                if (v < best) { best = v; cur = i; }
            }
            const order = [], taken = new Uint8Array(N);
            for (let c = 0; c < count && cur >= 0; c++) {
                order.push(cur); taken[cur] = 1;
                let far = -1, fd = -1;
                for (let i = 0; i < N; i++) {
                    if (taken[i] || !ok[i]) continue;
                    const v = (P[i].x - P[cur].x) ** 2 + (P[i].y - P[cur].y) ** 2;
                    if (v < d[i]) d[i] = v;
                    if (d[i] > fd) { fd = d[i]; far = i; }
                }
                cur = far;
            }
            const cells = order.length;
            for (let i = 0; i < N; i++) if (!taken[i]) order.push(i);
            const pos = new Int32Array(N);
            order.forEach((v, i) => { pos[v] = i; });
            // A cell is sized by its depth as the wires are: nearer, larger.
            const all = order.map((i, o) => at(P[i], o < cells
                ? CFG.JUNCTION_CELL_BACK + (1 - CFG.JUNCTION_CELL_BACK) * nd[i] / 9 : 1));
            return {
                pts: all.slice(0, cells),
                junctions: all.slice(cells),
                edges: g.edges.map(([a, b]) => [pos[a], pos[b]]),
                depth: g.depth, drawnH: bh * k,
                scale: def.scale, sizeByEdge: false,
            };
        }

        // `s` is a per-cell multiplier on the figure's own scale, 1 where the
        // figure does not ask for it.
        const cell = def.sizeByEdge ? nodeCellScales(g) : null;
        const pts = g.nodes.map((n, i) => at(n, cell ? cell.node[i] : 1));
        const extra = Math.max(0, (count || 0) - pts.length);
        if (extra > 0) {
            const P = g.nodes;
            const len = g.edges.map(([a, b]) => Math.hypot(P[a].x - P[b].x, P[a].y - P[b].y));
            const total = len.reduce((m, v) => m + v, 0) || 1;
            let carry = 0;
            for (let i = 0; i < g.edges.length; i++) {
                const want = (len[i] / total) * extra + carry;
                const take = Math.floor(want);
                carry = want - take;
                if (take <= 0) continue;
                const [a, b] = g.edges[i];
                for (let j = 1; j <= take; j++) {
                    const t = j / (take + 1);
                    // A cell sitting ON an edge takes that edge's own size, so
                    // the fill along a lip stays as fine as the lip's nodes.
                    pts.push(at({ x: P[a].x + (P[b].x - P[a].x) * t,
                                  y: P[a].y + (P[b].y - P[a].y) * t },
                                cell ? cell.edge[i] : 1));
                }
            }
        }
        return { pts, edges: g.edges, scale: def.scale, sizeByEdge: !!def.sizeByEdge };
    }

    // A structured feed-forward network: evenly spaced columns of nodes with
    // explicit layer-to-layer edges, so in this formation the mesh is wired
    // like the diagram rather than by proximity.
    // Two levels, picked by the ai budget the way the graph figures pick
    // theirs — 25 nodes cannot fill a band this wide, and a phone cannot fill
    // 58. Edges are the product across each consecutive pair, so the count
    // climbs fast: [6,10,13,13,10,6] is 58 nodes and 549 wires.
    // Density has a ceiling that node count reaches long before edge count
    // does: [6,10,13,13,10,6] is 58 nodes but 549 wires, and across a band
    // 270px tall every fan-out overlapped the next into a solid moiré ribbon
    // with the layers no longer legible inside it. Fewer, wider-spaced columns
    // read as a network; more of them read as hatching.
    const NETWORK_LEVELS = [
        [5, 9, 11, 9, 5],
        [4, 6, 7, 5],
    ];
    function networkLevel(budget) {
        for (const lv of NETWORK_LEVELS) {
            let n = 0;
            for (const c of lv) n += c;
            if (n <= budget) return lv;
        }
        return NETWORK_LEVELS[NETWORK_LEVELS.length - 1];
    }

    function buildNetworkShape(layers, spanX, spanY, fanout) {
        const pts = [], edges = [];
        const cols = layers.length;
        const layerIdx = [];
        // Each layer's vertical extent scales with its node count, so the net
        // bulges through the middle. That is not decoration: with every layer
        // spanning the full height, all five columns share a top, a bottom and
        // (every count being odd) a centre node at exactly the same y, and the
        // fan then draws three dead-straight rails right across the viewport.
        // Different extents mean no edge is horizontal.
        let lo = Infinity, hi = 0;
        for (const c of layers) { if (c < lo) lo = c; if (c > hi) hi = c; }
        for (let c = 0; c < cols; c++) {
            const count = layers[c];
            const x = (c / (cols - 1) - 0.5) * spanX;
            const ext = hi === lo ? 1 : 0.55 + 0.45 * (count - lo) / (hi - lo);
            const idxs = [];
            for (let r = 0; r < count; r++) {
                const y = count === 1 ? 0 : (r / (count - 1) - 0.5) * spanY * ext;
                idxs.push(pts.length);
                pts.push({ x, y, z: 0 });
            }
            layerIdx.push(idxs);
        }
        // Each node fans to the FANOUT nodes nearest its own height in the next
        // layer, not to all of them. All-to-all is 288 wires across a 270px
        // band, which overlap into a mat: stage 3 measured 18.6% of the
        // viewport lit at mean alpha 26.8, against 4.2-12.5% and 5.3-7.9 for
        // every other stage — 3.4x the ink of the next heaviest. It also
        // destroys the thing it is meant to show, because no layer is legible
        // inside the crossing. A banded fan leaves the diagonals visible.
        for (let c = 0; c < cols - 1; c++) {
            const from = layerIdx[c], to = layerIdx[c + 1];
            const k = Math.max(1, Math.min(fanout, to.length));
            const wired = new Set();
            for (let a = 0; a < from.length; a++) {
                const centre = from.length === 1
                    ? (to.length - 1) / 2
                    : (a / (from.length - 1)) * (to.length - 1);
                const start = Math.max(0, Math.min(to.length - k, Math.round(centre - (k - 1) / 2)));
                for (let t = start; t < start + k; t++) {
                    edges.push([from[a], to[t]]);
                    wired.add(t);
                }
            }
            // A node with no incoming edge sits on the diagram unwired, which
            // reads as a mistake rather than as sparsity.
            for (let t = 0; t < to.length; t++) {
                if (wired.has(t)) continue;
                const src = Math.round((t / Math.max(1, to.length - 1)) * (from.length - 1));
                edges.push([from[src], to[t]]);
            }
        }
        return { pts, edges };
    }

    // Scroll positions (in phase units) at which the mesh visibly snaps apart.
    // These sit just past PHASE_HOLD, so the tear fires exactly when the stage
    // stops holding and starts morphing into the next one.
    const RUPTURE_POINTS = [0.58, 1.58, 2.58, 3.58, 4.58, 5.58, 6.58, 7.58];

    let canvas, ctx, W, H, dpr;
    let neurons = [], connections = [], signals = [], numberBubbles = [];
    let frameCount = 0, lastTime = 0, paused = false;
    // The mesh ANIMATES on the landing route only. Everywhere else it is a
    // static texture behind body text.
    //
    // It used to drift at ~55fps on every reading page, and `reset()` parks it
    // at phase 0 — the full undivided mesh, the most expensive state there is.
    // Measured on /blog at 4x CPU: median 36.1ms with it against 22.8ms
    // without, and 61 of 76 frames over 32ms against 1. A reader scrolling an
    // article was paying for an animation they had no reason to look at.
    //
    // Defaults to FALSE, not true. Starting active and letting the landing
    // route's Cleanup switch it off would leave the loop running forever for
    // anyone who opened a post link directly, which is most inbound traffic.
    // init paints one frame either way, so the canvas still has its texture.
    let active = false;
    // ── Phase state ──
    // `phase` is the scroll-driven target (0..PHASE_STOPS.length-1). Presence
    // and lane offsets ease toward the interpolated stop every frame, so the
    // mesh never teleports even if the visitor scroll-jumps.
    let phase = 0, lastPhase = 0;
    let bioPresence = 1, aiPresence = 1;
    let rupture = 0;
    let severed = [];
    // Formation state: which figure the visible neurons are gathering into,
    // how strongly, and the sampled target points per shape (keyed by name,
    // cleared on resize).
    let shapeCache = {};
    let formAmount = 0, formShapeName = null, formEdges = null, formMemberCount = 0;
    // Signal weather, asked for by the held shape and faded in with it. 1 is
    // the ambient behaviour every other stage runs at.
    let formDirected = false, sigSpeedMul = 1, sigSpawnMul = 1, sigMaxMul = 1;
    // Per-shape wire weight. A figure whose wiring is sparse wants the full
    // WIRE_ALPHA_FORM; one that covers the screen in lines does not, and the
    // per-point `g` cannot express that because wire alpha is already at its
    // 0.95 clamp — scaling underneath the clamp moved the band's mean ink by
    // 4% where cutting the base moved it by a third.
    let formWireAlpha = 1, formWireWidth = 1;
    // Whether the held figure wants its short wires tapered — see WIRE_FINE_LEN
    // and the gate in updatePhase.
    let formWireFine = false;
    // A figure with bare junctions (GRAPH_FIGURES.junctions): its shape entry
    // while held, the neuron on each cell slot, and the clock the junctions
    // float on — advanced like pulsePhase, so junctions and cells breathe at
    // the same rate and a wire between the two never visibly stretches.
    let formJunctionShape = null, formSlotNeuron = null, junctionClock = 0;
    let junctionPos = null;   // per-frame scratch, drawJunctionWires
    // The surface wave a junction figure floats on, in figure space, unit
    // amplitude. Same clock multiples as a formed cell's orbit, plus a phase
    // that travels across the figure.
    const junctionWaveX = (x, y) =>
        Math.sin(junctionClock * 0.35 + (x * 1.3 + y * 0.8) * CFG.JUNCTION_WAVE);
    const junctionWaveY = (x, y) =>
        Math.cos(junctionClock * 0.27 + (x * 0.7 - y * 1.2) * CFG.JUNCTION_WAVE);
    const WIRE_FINE_LEN2 = CFG.WIRE_FINE_LEN * CFG.WIRE_FINE_LEN;
    // Lane offset the current figure is assembling in. The drawn shell and
    // the neurons inside it both read this, so they can never separate.
    let formLaneX = 0;
    // Global fallback. Every neuron also carries n.formShrink, which is this
    // value except for a cell formed into a figure that sizes per node — see
    // GRAPH_FIGURES.sizeByEdge. Draw sites read the per-neuron one.
    let formShrink = 1;      // radius/neurite multiplier, 1 = free, FORM_SCALE = formed
    // Reused per-frame buffers — avoid per-frame array allocations (a major
    // GC pressure source that shows up as jitter).
    let projSx = null, projSy = null, projS = null;
    let zSortedIdx = null;   // Int32Array of neuron indices sorted by z asc
    let bubbleFontCache = null;
    // Reused point pool for soma outlines — grown once, mutated per draw.
    const somaScratch = [];
    // Adaptive perf state — if frames take too long, we shed work.
    // Pinned at 1, permanently. Every branch guarded by `perfLevel === 1` sheds
    // something that IS the figure — cell halos, the soma and nucleus
    // gradients, dendrite sub-branches, axon terminals, signal trails. Those
    // are not "extras" around the brain, the network, the face and the arm;
    // they are what those four are drawn out of.
    //
    // It was also measured worthless: forcing 0.5 for a whole scroll at 4x CPU
    // moved the median from 131.9ms to 133.7ms. It cost the look and bought
    // nothing, which is the worst possible trade.
    const perfLevel = 1;
    let slowFrames = 0, fastFrames = 0;
    // FIDELITY IS NOT NEGOTIABLE — see the note at the top of CFG.
    // Nothing may step the backing store down, on any device.
    const scaleMayDrop = false;

    // Frames to let pass before the adaptive loop is allowed to judge anything.
    // ~1.5s at 60fps, re-armed every time the mesh becomes active.
    let warmupFrames = 90;
    // Index into CFG.DPR_STEPS. Never rises above what the display can show.
    //
    // Always the top step. There WAS a device guess here — cores, deviceMemory
    // and a phone query picking a lower starting rung — and it is gone for the
    // same reason the stepping is: a phone that guesses itself down starts the
    // page with a soft figure and never recovers, which is exactly the outcome
    // this file is no longer allowed to produce.
    let dprStep = 0;
    const isMobile = !!ENV.isMobile;
    const reducedMotion = !!ENV.reducedMotion;
    const neuronCount = reducedMotion
        ? Math.floor((isMobile ? CFG.NEURON_COUNT_MOBILE : CFG.NEURON_COUNT) * 0.5)
        : (isMobile ? CFG.NEURON_COUNT_MOBILE : CFG.NEURON_COUNT);

    // ── 3D → 2D Projection ──
    function project(x, y, z) {
        const s = CFG.PERSPECTIVE / (CFG.PERSPECTIVE + z);
        return { sx: x * s + W / 2, sy: y * s + H / 2, s };
    }

    function rgba(c, a) { return `rgba(${c[0]},${c[1]},${c[2]},${a})`; }

    // Glowing tissue has a dark page to bloom against; on white it washes
    // out, so the light theme needs the points carrying more of it.
    // The theme itself is watched by the bootstrap, which owns the DOM.
    let tissueBoost = 1;
    let darkTheme = !!ENV.dark;
    function refreshInk() {
        tissueBoost = darkTheme ? 1 : 1.45;
    }

    function rand(min, max) { return min + Math.random() * (max - min); }

    // ── Organic path helpers ──
    //
    // Cell bodies, dendrites and axons in real tissue have no straight edges
    // or hard corners, so nothing bio-side is drawn with lineTo.

    // Trace a closed, smooth curve through `pts` ([{x,y}, …]).
    // Each input point becomes a quadratic control point and the midpoint of
    // every edge becomes an on-curve anchor, which turns a wobbly polygon into
    // a continuous lobed blob for the same number of path operations.
    function traceSmoothClosed(pts, len) {
        if (len < 3) return;
        let prev = pts[len - 1];
        let cur = pts[0];
        ctx.moveTo((prev.x + cur.x) * 0.5, (prev.y + cur.y) * 0.5);
        for (let i = 0; i < len; i++) {
            cur = pts[i];
            const next = pts[(i + 1) % len];
            ctx.quadraticCurveTo(cur.x, cur.y, (cur.x + next.x) * 0.5, (cur.y + next.y) * 0.5);
        }
        ctx.closePath();
    }

    // Trace a neurite (dendrite / axon) as a closed ribbon that tapers from
    // `halfW` at the base to a point at the tip, following the same quadratic
    // the stroked version used. Filling this gives a continuous taper, which a
    // constant-width stroke cannot express.
    function traceTaperedNeurite(bx, by, cpx, cpy, tipX, tipY, perpX, perpY, halfW) {
        const ox = perpX * halfW, oy = perpY * halfW;
        // Control offset is halved so the ribbon narrows smoothly toward the tip.
        const cox = perpX * halfW * 0.5, coy = perpY * halfW * 0.5;
        ctx.moveTo(bx + ox, by + oy);
        ctx.quadraticCurveTo(cpx + cox, cpy + coy, tipX, tipY);
        ctx.quadraticCurveTo(cpx - cox, cpy - coy, bx - ox, by - oy);
        // Round the base off across the soma side rather than closing flat.
        ctx.quadraticCurveTo(bx - ox * 0.4, by - oy * 0.4, bx + ox, by + oy);
        ctx.closePath();
    }

    // ── Neuron Creation ──
    //
    // Bio neuron: soma (cell body) + nucleus + nucleolus + branching dendrite
    //             tree + a single longer axon ending in a terminal bulb.
    // AI neuron:  hexagon ('node') or hex-with-inner-hex ('layer'), crisp edges.
    function createNeuron(isAI) {
        const kind = isAI ? 'ai' : 'bio';
        let subtype, radius, color;

        if (isAI) {
            subtype = Math.random() < 0.33 ? 'layer' : 'node';
            radius = subtype === 'layer' ? rand(5, 7) : rand(3, 4.5);
            color = CFG.COLOR_AI;
        } else {
            // 'pyramidal' (large) vs 'interneuron' (small) — both look cell-like.
            subtype = Math.random() < 0.5 ? 'pyramidal' : 'interneuron';
            radius = subtype === 'pyramidal' ? rand(6, 9) : rand(3.5, 5);
            color = CFG.COLOR_BIO;
        }

        const halfD = CFG.DEPTH_RANGE / 2;
        const bvx = rand(-CFG.DRIFT_SPEED, CFG.DRIFT_SPEED);
        const bvy = rand(-CFG.DRIFT_SPEED, CFG.DRIFT_SPEED);
        const bvz = rand(-CFG.DRIFT_SPEED * 0.3, CFG.DRIFT_SPEED * 0.3);
        const n = {
            x: rand(-W / 2, W / 2),
            y: rand(-H / 2, H / 2),
            z: rand(-halfD, halfD),
            vx: bvx, vy: bvy, vz: bvz,
            // Baseline drift, restored after a rupture impulse decays.
            bvx, bvy, bvz,
            radius, kind, subtype, color,
            // Phase-driven display state. `presence` fades the neuron in/out,
            // `laneX` slides it sideways without disturbing drift/wrap logic
            // (which still operates on the untouched x).
            presence: 1,
            laneX: 0,
            // Display position (drift + lane + formation), refreshed each
            // frame in updatePhase. Seeded here so the first connection build
            // has real coordinates to work with.
            wx: 0, wy: 0, wz: 0,
            formIdx: -1,      // slot in the active formation, -1 = not taking part
            formGlow: 1,      // per-path brightness within a formation
            pulsePhase: rand(0, Math.PI * 2),
            rotation: rand(0, Math.PI * 2),    // for AI hex orientation
            soma: null,
            dendrites: null,
            axon: null,
            nucleus: null,
        };

        if (isAI) {
            // Random orientation for hex variety. The halo is the widest part.
            n.reach = radius * 2.2;
            return n;
        }

        // ── Build bio anatomy ──

        // Fixed first: the soma is shaped around this axis and the dendrites
        // are distributed away from it.
        const axonAngle = rand(0, Math.PI * 2);

        // Nucleus inside soma, slightly off-center.
        n.nucleus = {
            offX: rand(-0.15, 0.15) * radius,
            offY: rand(-0.15, 0.15) * radius,
            r: radius * 0.45,
            nucleolusR: radius * 0.13,
        };

        // Branching dendrite tree.
        const dendCount = subtype === 'pyramidal'
            ? Math.floor(rand(5, 8))
            : Math.floor(rand(3, 5));

        // Dendrites are biased away from the axon (so they don't overlap).
        n.dendrites = [];
        for (let i = 0; i < dendCount; i++) {
            // Distribute dendrites in the half-plane opposite the axon.
            const baseAngle = axonAngle + Math.PI + rand(-Math.PI * 0.65, Math.PI * 0.65);
            const length = rand(2.0, 3.4) * radius;
            const dend = {
                angle: baseAngle,
                length,
                curve: rand(-0.5, 0.5),
                width: rand(0.5, 0.9),
                branches: [],
            };
            // Each dendrite has 0–2 sub-branches starting at ~60–80% of length.
            const subCount = Math.random() < 0.7 ? Math.floor(rand(1, 3)) : 0;
            for (let j = 0; j < subCount; j++) {
                dend.branches.push({
                    fromT: rand(0.55, 0.85),
                    angleOff: rand(-Math.PI * 0.45, Math.PI * 0.45),
                    length: length * rand(0.35, 0.6),
                    curve: rand(-0.4, 0.4),
                });
            }
            n.dendrites.push(dend);
        }

        // Axon: 1 long line opposite the dendrite cluster, ending in a terminal bulb.
        n.axon = {
            angle: axonAngle,
            length: rand(4.5, 7) * radius,
            curve: rand(-0.25, 0.25),
            width: rand(0.7, 1.0),
            terminalR: radius * 0.35,
            // Optional: 0–2 small terminal branches (axon arborization)
            terminals: Math.random() < 0.5 ? Math.floor(rand(1, 3)) : 0,
        };

        n.soma = buildSoma(n, radius, subtype, axonAngle);
        // How far anything this cell draws can reach from its centre, at
        // ps = pulse = 1: the axon with its terminal arbor, a dendrite with a
        // sub-branch forking off its far end, or the glow. render() skips a
        // cell whose reach is entirely off-screen — and only then, so the cut
        // is invisible.
        let dend = 0;
        for (const d of n.dendrites) dend = Math.max(dend, d.length * 1.5);
        n.reach = Math.max(n.axon.length * 1.25 + n.axon.terminalR, dend, radius * 3.2);
        return n;
    }

    // ── Soma outline ──
    //
    // Built last, because its shape is a consequence of where the neurites
    // leave the cell. A real multipolar soma is not an oval: the membrane
    // flares outward into each dendrite root and falls away *inward* between
    // adjacent roots, so the outline is a scalloped rounded star. Deriving it
    // from the neurite angles is what makes dendrites look grown out of the
    // body rather than pasted onto it.
    //
    // Vertices are placed where they matter instead of at uniform angles: a
    // peak on every neurite, a valley in every gap between neighbours. Wide
    // gaps get extra valley points so the spline doesn't sag across them.
    // Returns offsets in pixels, ready to scale — no trigonometry per frame.
    function buildSoma(n, radius, subtype, axonAngle) {
        const PEAK = subtype === 'pyramidal' ? 1.16 : 1.1;   // bulge at a root
        const VALLEY = subtype === 'pyramidal' ? 0.66 : 0.72; // dip between roots
        const MAX_GAP = 1.15;                                 // rad before subdividing

        // Collect neurite directions, axon included — the axon hillock is a
        // flare too, usually a slightly narrower one.
        const roots = [{ angle: axonAngle, weight: 0.9 }];
        for (const d of n.dendrites) roots.push({ angle: d.angle, weight: 1 });

        // Normalise to [0, 2π) and order around the cell.
        for (const r of roots) {
            r.angle = ((r.angle % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
        }
        roots.sort((a, b) => a.angle - b.angle);

        const verts = [];
        const push = (angle, rr) => {
            verts.push({ dx: Math.cos(angle) * rr, dy: Math.sin(angle) * rr });
        };

        for (let i = 0; i < roots.length; i++) {
            const cur = roots[i];
            const next = roots[(i + 1) % roots.length];

            // Peak at this root. Two dendrites leaving close together share one
            // broad flare rather than each getting a spike, so the bulge is
            // damped when a neighbour is very near.
            let gapPrev = cur.angle - roots[(i - 1 + roots.length) % roots.length].angle;
            if (gapPrev < 0) gapPrev += Math.PI * 2;
            const crowd = Math.min(1, gapPrev / 0.5);
            push(cur.angle, radius * (1 + (PEAK - 1) * cur.weight * crowd) * rand(0.94, 1.06));

            // Valley(s) spanning the gap to the next root.
            let gap = next.angle - cur.angle;
            if (gap <= 0) gap += Math.PI * 2;
            const steps = Math.max(1, Math.ceil(gap / MAX_GAP));
            for (let s = 1; s <= steps; s++) {
                const t = s / (steps + 1);
                // Dip hardest mid-gap; a wide gap stays fuller so the cell
                // doesn't collapse into a thin sliver on its axon side.
                const depth = Math.sin(t * Math.PI);
                const fullness = Math.min(1, 1.6 / gap);
                const rr = radius * (1 - (1 - VALLEY) * depth * fullness) * rand(0.95, 1.05);
                push(cur.angle + gap * t, rr);
            }
        }
        return verts;
    }

    // ── Init ──
    function init() {
        canvas = ENV.canvas;
        if (!canvas) return;
        ctx = canvas.getContext('2d');
        dpr = renderScale();

        resize(ENV.width, ENV.height, ENV.deviceRatio);

        // Spawn neurons. The ai/bio split is EXACT, not a coin flip per cell.
        //
        // `Math.random() < AI_RATIO` gives Binomial(200, 0.45): a mean of 90
        // with a standard deviation near 7, so the ai half was anywhere from
        // about 76 to 104 between reloads. Every figure budget in this file is
        // reasoned against a fixed 90/110 — and the arm's fine level is exactly
        // 90 nodes, so it fell back to the 29-node COARSE level on more than
        // half of all loads. That does not look like a sparser arm; it looks
        // like a different, broken one, and it is invisible in code review
        // because the same build renders correctly on the next reload.
        //
        // Shuffled after, so the kinds are still interleaved in draw order.
        const aiTotal = Math.round(neuronCount * CFG.AI_RATIO);
        const kinds = [];
        for (let i = 0; i < neuronCount; i++) kinds.push(i < aiTotal);
        for (let i = kinds.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            const t = kinds[i]; kinds[i] = kinds[j]; kinds[j] = t;
        }
        for (let i = 0; i < neuronCount; i++) {
            const n = createNeuron(kinds[i]);
            n.wx = n.x; n.wy = n.y; n.wz = n.z;
            neurons.push(n);
        }

        // Pre-allocate reusable per-frame buffers.
        projSx = new Float32Array(neuronCount);
        projSy = new Float32Array(neuronCount);
        projS  = new Float32Array(neuronCount);
        zSortedIdx = new Int32Array(neuronCount);
        for (let i = 0; i < neuronCount; i++) zSortedIdx[i] = i;

        // The font string is resolved once, by the bootstrap — reading a
        // custom property is a style lookup, and a worker cannot do it at all.
        const monoFamily = ENV.monoFamily || 'monospace';
        bubbleFontCache = `500 11px ${monoFamily}, 'JetBrains Mono', monospace`;

        refreshInk();

        lastTime = performance.now();
        // One frame unconditionally, so a reading route gets the mesh as a
        // still texture. The loop itself only runs once a route asks for it.
        buildConnections();
        render(lastTime);
        schedule();
    }

    // The backing-store scale: the display's own ratio, capped, and stepped
    // down again by the adaptive loop. Never ABOVE the device ratio — painting
    // more pixels than the screen can show is pure waste.
    function renderScale() {
        const device = deviceRatio || 1;
        return Math.min(device, CFG.DPR_STEPS[dprStep]);
    }

    // Re-scale the backing store WITHOUT touching W/H. Shapes are sampled in
    // CSS pixels, so the figures do not move and shapeCache stays valid — this
    // is the whole reason the scale can be changed mid-scroll without the mesh
    // reshuffling under the reader.
    function applyRenderScale() {
        const next = renderScale();
        if (next === dpr || !canvas) return;
        dpr = next;
        canvas.width = Math.round(W * dpr);
        canvas.height = Math.round(H * dpr);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    // ── Wiring reach, scaled to the screen ──
    //
    // Every viewport scatters the same 200 cells, and proximity wiring joined
    // any two within a fixed 220px. On a 390x844 phone that is a quarter of a
    // desktop's area holding the same cells, so each had ~4x the neighbours in
    // reach: the drifting mesh — exactly the state BETWEEN figures — measured
    // 2,000-4,000 wires on a phone against ~900 at 1440x900, and its frames
    // were the slowest on the page by far. That was the jitter during every
    // transition on a phone.
    //
    // The reach now scales with the cube root of the area (neighbours in a
    // depth slab of fixed thickness go as reach^3 / area), so a smaller screen
    // gets the same wire density as the reference, drawn proportionally finer.
    // Capped at 1: a screen larger than the reference keeps 220. The figures
    // supply their own edge lists and are untouched; this is the drifting
    // stages' wiring, which the fidelity note names as fair game.
    let connDist = CFG.CONNECTION_DIST;
    function wiringReach() {
        const k = Math.cbrt((W * H) / CFG.CONNECTION_REF_AREA);
        connDist = CFG.CONNECTION_DIST * Math.min(1, k);
    }

    // Viewport size and device ratio come from the bootstrap: a worker has no
    // window to read them from. It also sets the element's CSS size, because
    // the canvas this engine holds may be an OffscreenCanvas with no style.
    let deviceRatio = ENV.deviceRatio || 1;
    function resize(w, h, ratio) {
        W = w;
        H = h;
        if (ratio) deviceRatio = ratio;
        wiringReach();
        dpr = renderScale();
        // Shapes are sampled in viewport units, so they must be rebuilt and
        // re-assigned when the viewport changes.
        shapeCache = {};
        if (formShapeName) assignFormationTargets(formShapeName);
        canvas.width = W * dpr;
        canvas.height = H * dpr;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    // ── Phase system ──

    // Below the CSS stacking breakpoint figures head their stage rather than
    // riding a lane beside it — see STACK_* in CFG.
    function stacked() { return W < CFG.STACK_BELOW; }

    function smoothstep(t) { return t * t * (3 - 2 * t); }

    // Resolve the interpolated stop for the current phase value.
    function phaseTargets() {
        const maxI = PHASE_STOPS.length - 1;
        const p = Math.max(0, Math.min(maxI, phase));
        const i = Math.min(maxI - 1, Math.floor(p));
        // Hold this stage's state for the first PHASE_HOLD of its scroll range,
        // then morph to the next stop over the remainder.
        const raw = Math.max(0, Math.min(1, p - i));
        const hold = CFG.PHASE_HOLD;
        const f = smoothstep(Math.max(0, Math.min(1, (raw - hold) / (1 - hold))));
        const a = PHASE_STOPS[i], b = PHASE_STOPS[i + 1] || PHASE_STOPS[maxI];
        const lane = stacked() ? 0 : W * CFG.LANE_FRACTION, exit = W * CFG.EXIT_FRACTION;
        // bioX/aiX are authored as multiples of the lane width; values beyond
        // ±1 push the departing kind off toward the exit distance instead.
        const toPx = (v) => (Math.abs(v) <= 1 ? v * lane : Math.sign(v) * exit);
        // Formation does not morph one figure directly into the next — it
        // falls to zero mid-transition so the mesh scatters and re-gathers.
        // That gives the rupture something to tear apart and keeps two
        // unrelated silhouettes from sliding through each other.
        const formShape = f < 0.5 ? a.shape : b.shape;
        const formAmt = f < 0.5
            ? (a.shape ? 1 - f * 2 : 0)
            : (b.shape ? f * 2 - 1 : 0);

        return {
            bio:  a.bio + (b.bio - a.bio) * f,
            ai:   a.ai  + (b.ai  - a.ai)  * f,
            bioX: toPx(a.bioX) + (toPx(b.bioX) - toPx(a.bioX)) * f,
            aiX:  toPx(a.aiX)  + (toPx(b.aiX)  - toPx(a.aiX))  * f,
            shape: formShape,
            form: Math.max(0, Math.min(1, formAmt)),
        };
    }

    // Resolve (and memoise) a shape's target points at the current viewport
    // size. Sampled once per shape per member-count per resize, never per frame.
    //
    // Head figures place their neurons *inside* the brain, not along an
    // outline, so a slot going unfilled costs nothing — the shell is drawn
    // separately and is never made of neurons.
    function getShapePoints(name, count) {
        if (!name) return null;
        const key = name + ':' + (count || 0);
        if (shapeCache[key]) return shapeCache[key];

        let entry = null;
        if (GRAPH_FIGURES[name]) {
            const shape = buildGraphShape(name, count || neuronCount);
            if (!shape) return null;
            // The lane offset alone parks the figure at LANE_FRACTION from the
            // centre, which is not the middle of the half it has to fill. This
            // nudge centres it there, which is what lets BRAIN_FIT_W reach 0.46
            // without the figure crossing the centre line or the viewport edge.
            //
            // The SIGN follows the side the figure rides on. It was a bare
            // negative while every figure sat left; the arm is the first on the
            // right, and left there it would have been nudged further right
            // still, off the viewport edge rather than into the middle of its
            // own half.
            const side = figureKind(name) === 'ai' ? 1 : -1;
            const dx = stacked() ? 0 : side * (0.25 - CFG.LANE_FRACTION) * W;
            const dy = ((stacked() ? CFG.STACK_CENTER_Y : CFG.HEAD_CENTER_Y) - 0.5) * H;
            const def = GRAPH_FIGURES[name];
            entry = { pts: shape.pts.map(q => ({ ...q, x: q.x + dx, y: q.y + dy,
                                                g: CFG.FORM_GLOW })),
                      edges: shape.edges,
                      scale: shape.scale * (stacked() ? CFG.STACK_CELL : 1),
                      // sizeByEdge reaches the draw loop through here: it gates
                      // both the per-node neurite allowance and the short-wire
                      // taper, and the head is the only figure that wants either.
                      sizeByEdge: shape.sizeByEdge,
                      wireAlpha: def.wireAlpha, wireWidth: def.wireWidth };
            if (shape.junctions) {
                // Junction positions, placed exactly as the cells are, and
                // EVERY edge of the figure, sorted into one bucket per depth
                // digit — drawJunctionWires strokes each bucket once, at its
                // own width and alpha, so cell-to-cell wires take their depth
                // like the rest. An edge with no depth is the front.
                const nc = shape.pts.length;
                entry.junctions = shape.junctions.map(q => ({ x: q.x + dx, y: q.y + dy }));
                entry.jBuckets = Array.from({ length: 10 }, () => []);
                shape.edges.forEach((e, i) => {
                    entry.jBuckets[shape.depth ? shape.depth[i] : 9].push(e);
                });
                entry.cellCount = nc;
                // A wire's width is authored for the figure at JUNCTION_REF_H.
                // Drawn smaller (a phone draws the face at a third of that) the
                // same stroke fills the eye rings and lips in solid, so it
                // thins with the figure — slower than the figure shrinks, or
                // the mesh goes faint before it goes legible.
                entry.wireScale = Math.pow(Math.max(0.3,
                    Math.min(1, shape.drawnH / CFG.JUNCTION_REF_H)), 0.7);
                // The cells shrink with it, for the same reason.
                entry.scale *= entry.wireScale;
            }
        } else if (name === 'network') {
            // A band across the whole viewport, with the copy below it — not a
            // figure in a lane. Edges are authored layer c -> layer c+1 and
            // buildConnections preserves that order into conn.i/j, which is
            // what `directed` then spends: signals run with the network
            // instead of a coin flip per signal.
            const net = buildNetworkShape(
                networkLevel(Math.round((count || neuronCount) * 0.9)),
                W * CFG.NET_FIT_W,
                Math.min(H * (stacked() ? CFG.STACK_FIT_H : CFG.NET_FIT_H), 300), CFG.NET_FANOUT);
            const dy = ((stacked() ? CFG.STACK_CENTER_Y : CFG.NET_CENTER_Y) - 0.5) * H;
            entry = {
                // Less emphasis than the graph figures, not more: the band's
                // wires supply their own weight by sheer count, and at
                // FORM_GLOW it turned into a solid block of colour.
                pts: net.pts.map(q => ({ ...q, y: q.y + dy, g: 0.95 })),
                edges: net.edges,
                scale: CFG.NET_FORM_SCALE * (stacked() ? CFG.STACK_CELL : 1),
                // The band covers the whole viewport in lines where the graph
                // figures occupy a corner of it, so it is drawn lighter and
                // thinner. Same wires, a third of the ink.
                wireAlpha: 0.55, wireWidth: 0.8,
                directed: true,
                // Tuned for this stage alone. Raising SIGNAL_SPEED and
                // SIGNAL_SPAWN_RATE globally would change stage 0's character
                // and its cost; a formation can ask for its own weather.
                sigSpeed: 2.6, sigSpawn: 9, sigMax: 1.7,
            };
        }
        shapeCache[key] = entry;
        return entry;
    }

    // The mesh "breaks": cut every cross-kind wire into recoiling stubs, kick
    // every neuron outward toward the lane it is heading for, and drop signals
    // that were mid-flight along wires which no longer exist.
    function triggerRupture(targets) {
        if (reducedMotion) return;
        rupture = 1;

        severed.length = 0;
        for (let c = 0; c < connections.length && severed.length < CFG.MAX_SEVERED; c++) {
            const conn = connections[c];
            if (conn.type !== 'bridge') continue;
            severed.push({ i: conn.i, j: conn.j, life: CFG.SEVER_FRAMES });
        }

        // Scaled with the wiring reach, so the tear covers the same share of
        // the screen everywhere: ~70px of travel is 5% of a desktop and 18% of
        // a phone, where it read as the whole mesh being shaken.
        const kick = CFG.RUPTURE_IMPULSE * (connDist / CFG.CONNECTION_DIST);
        // A stacked layout has no lanes, so every target is 0 and the direction
        // fell to a coin flip per cell — a scatter, not a tear. There the two
        // kinds part from each other instead.
        const stack = stacked();
        for (const n of neurons) {
            const lane = n.kind === 'ai' ? targets.aiX : targets.bioX;
            const dir = Math.sign(lane || 0)
                || (stack ? (n.kind === 'ai' ? 1 : -1) : (Math.random() < 0.5 ? -1 : 1));
            n.vx += dir * kick * rand(0.5, 1.4);
            n.vy += rand(-kick, kick) * 0.7;
            n.vz += rand(-kick, kick) * 0.5;
        }

        signals.length = 0;
        buildConnections();
    }

    // Called by the landing page with a continuous scroll-derived value.
    function setPhase(p) {
        if (typeof p !== 'number' || !isFinite(p)) return;
        const maxI = PHASE_STOPS.length - 1;
        phase = Math.max(0, Math.min(maxI, p));

        // Fire a rupture whenever the scroll crosses a break point, in either
        // direction, so scrolling back up breaks the mesh again.
        const targets = phaseTargets();
        for (const t of RUPTURE_POINTS) {
            const crossedDown = lastPhase < t && phase >= t;
            const crossedUp   = lastPhase > t && phase <= t;
            if (crossedDown || crossedUp) { triggerRupture(targets); break; }
        }
        lastPhase = phase;
    }

    // Ease per-neuron presence / lane offset toward the current phase targets.
    function updatePhase(dt) {
        const t = phaseTargets();
        // PHASE_EASE is authored per frame at 60fps; dt is already frames at
        // 60fps, so compounding it over dt keeps the ease running at the same
        // speed in wall-clock time whatever the frame rate. Without this the
        // mesh eased half as fast on a 30fps device as on a 60fps one — the
        // last frame-rate-dependent update left in the file.
        const e = reducedMotion ? 1 : 1 - Math.pow(1 - CFG.PHASE_EASE, dt);
        bioPresence += (t.bio - bioPresence) * e;
        aiPresence  += (t.ai  - aiPresence)  * e;

        // Fading applies to the FORMING kind only. The receding half has no
        // formation slots by definition, so fading every slotless neuron took
        // the ghost field to zero and emptied the screen exactly as before.
        const formKind = t.form > 0 ? figureKind(t.shape) : null;
        for (const n of neurons) {
            let tp = n.kind === 'ai' ? t.ai  : t.bio;
            const tx = n.kind === 'ai' ? t.aiX : t.bioX;
            // A visible neuron with no slot in the active figure would drift
            // across it and blur the silhouette, so it fades for the duration.
            if (t.form > 0 && n.formIdx < 0 && n.kind === formKind) tp *= 1 - t.form;
            n.presence += (tp - n.presence) * e;
            n.laneX    += (tx - n.laneX)    * e;
        }

        // Formation strength eases; the shape identity switches only while the
        // mesh is scattered (form ≈ 0), so a figure never snaps into another.
        formAmount += (t.form - formAmount) * e;
        if (t.shape !== formShapeName && (formAmount < 0.02 || t.form > formAmount)) {
            formShapeName = t.shape;
            assignFormationTargets(formShapeName);
        }

        // World-space display positions: free drift, slid by the lane offset,
        // then pulled toward the formation. Everything downstream (projection,
        // connections, signals) reads these rather than the raw x/y/z, so the
        // wiring follows what is actually on screen.
        const shape = formAmount > 0.001 ? getShapePoints(formShapeName, formMemberCount) : null;
        formEdges = (shape && shape.edges && formAmount > 0.35) ? shape.edges : null;
        formDirected = !!(formEdges && shape.directed);
        const mix = (v) => 1 + ((v || 1) - 1) * formAmount;
        sigSpeedMul = shape ? mix(shape.sigSpeed) : 1;
        sigSpawnMul = shape ? mix(shape.sigSpawn) : 1;
        sigMaxMul   = shape ? mix(shape.sigMax)   : 1;
        formWireAlpha = shape ? mix(shape.wireAlpha) : 1;
        formWireWidth = shape ? mix(shape.wireWidth) : 1;
        // The short-wire taper is per figure, on the same gate as the neurite
        // allowance and for the same reason. It was written for the head, where
        // the short edges are the eye rings, nostrils and lips and thinning them
        // is what makes the face legible. On the ARM the short edges are the
        // joint rings and the claw — the mechanism itself — so the same taper
        // erased exactly the feature that makes it read as articulated. A figure
        // that never asked for per-node sizing does not want its wires graded
        // by length either.
        formWireFine = !!(shape && shape.sizeByEdge);
        formJunctionShape = (formEdges && shape.junctions) ? shape : null;
        // Per shape, not global: graph figures declare their own cell size.
        // Computed before the loop because each cell now scales off it.
        const fScale = (shape && shape.scale) || CFG.FORM_SCALE;
        formShrink = 1 - (1 - fScale) * formAmount;

        const k = formAmount;
        for (const n of neurons) {
            const fx = n.x + n.laneX, fy = n.y, fz = n.z;
            if (shape && n.formIdx >= 0) {
                const tgt = shape.pts[n.formIdx % shape.pts.length];
                // Each formed cell carries its own shrink, easing in with the
                // figure like the global one so a scatter is unaffected.
                const cs = tgt.s || 1;
                n.formShrink = 1 - (1 - fScale * cs) * formAmount;
                // ...and its own neurite allowance, on the same easing — but
                // ONLY where the shape sizes per node. Every other figure
                // reports s = 1, which lands mid-ramp and quietly cut the
                // brain's dendrites by 58%: a figure that never asked for this
                // must not pay for it.
                if (shape.sizeByEdge) {
                    const u = Math.min(1, Math.max(0, (cs - CFG.GRAPH_NEURITE_MIN)
                        / (CFG.GRAPH_NEURITE_FULL - CFG.GRAPH_NEURITE_MIN)));
                    n.formNeurite = 1 - (1 - (u * u * (3 - 2 * u))) * formAmount;
                } else {
                    n.formNeurite = 1;
                }
                const tx = tgt.x + n.laneX;   // figure assembles inside the lane
                // Orbit the target rather than sitting on it. pulsePhase is
                // already seeded per neuron and advanced with dt, so two
                // different multiples of it give a slow, per-cell, frame-rate
                // independent wander without another field or another clock.
                const amp = CFG.FORM_FLOAT * k;
                if (shape.junctions) {
                    // On a junction figure a cell is one vertex of a traced
                    // mesh, so it rides the same surface wave as the bare
                    // vertices beside it (junctionWave) or its wires would
                    // stretch and kink against theirs.
                    n.wx = fx + (tx - fx) * k + junctionWaveX(tgt.x, tgt.y) * amp;
                    n.wy = fy + (tgt.y - fy) * k + junctionWaveY(tgt.x, tgt.y) * amp;
                } else {
                    n.wx = fx + (tx - fx) * k + Math.sin(n.pulsePhase * 0.35) * amp;
                    n.wy = fy + (tgt.y - fy) * k + Math.cos(n.pulsePhase * 0.27) * amp;
                }
                n.wz = fz + (tgt.z - fz) * k;
            } else {
                n.wx = fx; n.wy = fy; n.wz = fz;
                n.formShrink = formShrink;
                n.formNeurite = 1;
            }
        }

        // The shell rides the same lane as the neurons forming inside it.
        const laneTarget = figureKind(formShapeName) === 'ai' ? t.aiX : t.bioX;
        formLaneX += (laneTarget - formLaneX) * e;

        if (rupture > 0) rupture = Math.max(0, rupture - CFG.RUPTURE_DECAY);
        for (let k2 = severed.length - 1; k2 >= 0; k2--) {
            if (--severed[k2].life <= 0) severed.splice(k2, 1);
        }
    }

    // Hand out formation slots. Only the neurons that are actually visible in
    // this stage take part, and they are matched to targets in angular order
    // around the centre so the swarm converges without threading through
    // itself. Runs once per shape change, never per frame.
    function assignFormationTargets(name) {
        for (const n of neurons) n.formIdx = -1;
        if (!name) return;

        // Take the stop that OWNS this shape, not the one nearest the current
        // phase. The two disagree, and only in one direction: `phaseTargets`
        // switches shape when the eased fraction f crosses 0.5, which happens
        // at raw 0.775 of a stage's range (f = smoothstep((raw - PHASE_HOLD) /
        // (1 - PHASE_HOLD))), while Math.round(phase) flips at raw 0.5. Coming
        // DOWN into stage 3 that lands on stop 3 and is right; going UP into it
        // the phase reads 3.775, rounds to 4 — a stop where both kinds are
        // present — so every neuron became a member, bio cells took network
        // slots, and since bio is invisible at stage 3 those nodes simply did
        // not appear. Measured: 124 cells drawn arriving downward, 112 upward.
        const stop = PHASE_STOPS.find(st => st.shape === name) || PHASE_STOPS[0];
        const members = neurons.filter(n =>
            (n.kind === 'ai' ? stop.ai : stop.bio) > 0.5);
        if (!members.length) return;

        const shape = getShapePoints(name, members.length);
        if (!shape) return;
        formMemberCount = members.length;

        // Both sides are sorted by angle around the centre before being
        // paired, so the swarm converges without threading through itself.
        // The target ORDER is a permutation, not a reindexing — formIdx stays
        // the real point index, which is what the formation edges refer to.
        members.sort((p, q) => Math.atan2(p.y, p.x) - Math.atan2(q.y, q.x));
        const total = shape.pts.length;
        const order = [];
        for (let i = 0; i < total; i++) order.push(i);
        order.sort((i, j) =>
            Math.atan2(shape.pts[i].y, shape.pts[i].x) -
            Math.atan2(shape.pts[j].y, shape.pts[j].x));

        for (let m = 0; m < members.length; m++) {
            // One neuron per point while points last; any surplus (the
            // structured network has far fewer nodes than neurons) sits out —
            // stacking neurons on a node only thickens it, and leaving them
            // adrift smears the figure. They fade instead, see updatePhase.
            const slot = m < total ? order[m] : -1;
            members[m].formIdx = slot;
            members[m].formGlow = slot >= 0 ? (shape.pts[slot].g || 1) : 1;
        }
    }

    // ── Update Neurons ──
    function updateNeurons(dt) {
        const halfW = W / 2 + 100, halfH = H / 2 + 100, halfD = CFG.DEPTH_RANGE / 2;
        junctionClock += 0.02 * dt;
        for (const n of neurons) {
            n.x += n.vx * dt; n.y += n.vy * dt; n.z += n.vz * dt;
            n.pulsePhase += 0.02 * dt;

            // Bleed any rupture impulse back off toward the baseline drift, so
            // the mesh settles instead of scattering permanently.
            n.vx += (n.bvx - n.vx) * 0.035 * dt;
            n.vy += (n.bvy - n.vy) * 0.035 * dt;
            n.vz += (n.bvz - n.vz) * 0.035 * dt;

            // Wrap around bounds
            if (n.x < -halfW) n.x = halfW;
            else if (n.x > halfW) n.x = -halfW;
            if (n.y < -halfH) n.y = halfH;
            else if (n.y > halfH) n.y = -halfH;
            if (n.z < -halfD) n.z = halfD;
            else if (n.z > halfD) n.z = -halfD;
        }
    }

    // ── Build Connections (throttled) ──
    // First pass: collect pairs within CONNECTION_DIST. Second pass: force-add
    // MIN_NEIGHBORS-nearest for any under-connected neuron so nothing floats.
    // Allocates only per-recalc (every CONN_RECALC_INTERVAL frames), never per
    // frame, so the GC stays quiet.
    const _connTypeOf = (a, b) =>
        (a.kind === 'ai' && b.kind === 'ai') ? 'ai'
        : (a.kind === 'bio' && b.kind === 'bio') ? 'bio'
        : 'bridge';

    function buildConnections() {
        connections.length = 0;

        // In a structured formation the wiring is the diagram's, not
        // proximity's: every node of one layer joins every node of the next.
        if (formEdges) {
            const slot = new Map();
            for (let i = 0; i < neurons.length; i++) {
                if (neurons[i].formIdx >= 0) slot.set(neurons[i].formIdx, i);
            }
            formSlotNeuron = slot;
            for (const [from, to] of formEdges) {
                const i = slot.get(from), j = slot.get(to);
                if (i === undefined || j === undefined) continue;
                const a = neurons[i], b = neurons[j];
                const dx = a.wx - b.wx, dy = a.wy - b.wy, dz = a.wz - b.wz;
                connections.push({
                    i, j,
                    dist: Math.sqrt(dx * dx + dy * dy + dz * dz),
                    type: _connTypeOf(a, b),
                    structured: true,
                });
            }
            // The ghost field still wires. This branch replaces proximity
            // wiring wholesale, so without a pass of its own the receding half
            // is a scatter of unconnected dots. Restricted to neurons with no
            // formation slot, and to same-kind pairs, so it can never throw a
            // wire across the figure: ~90 ghosts is 4k pairs against 20k for
            // the full mesh, and the degree cap keeps a clump from mattting.
            const gd2 = connDist * connDist;
            const ghosts = [];
            for (let g = 0; g < neurons.length; g++) {
                const n = neurons[g];
                if (n.formIdx < 0 && n.presence >= CFG.PRESENCE_CONNECT_MIN) ghosts.push(g);
            }
            const gdeg = new Int32Array(neurons.length);
            for (let ga = 0; ga < ghosts.length; ga++) {
                const i = ghosts[ga], na = neurons[i];
                if (gdeg[i] >= CFG.MIN_NEIGHBORS) continue;
                for (let gb = ga + 1; gb < ghosts.length; gb++) {
                    const j = ghosts[gb], nb = neurons[j];
                    if (na.kind !== nb.kind || gdeg[j] >= CFG.MIN_NEIGHBORS) continue;
                    const gx = na.wx - nb.wx, gy = na.wy - nb.wy, gz = na.wz - nb.wz;
                    const d2 = gx * gx + gy * gy + gz * gz;
                    if (d2 > gd2) continue;
                    gdeg[i]++; gdeg[j]++;
                    connections.push({
                        i, j, dist: Math.sqrt(d2), type: _connTypeOf(na, nb),
                    });
                    if (gdeg[i] >= CFG.MIN_NEIGHBORS) break;
                }
            }
            return;
        }

        const dist2 = connDist * connDist;
        const N = neurons.length;
        // Bitset-style flat buffer for "is pair connected" — much cheaper than
        // a Set of composite keys.
        const seen = new Uint8Array(N * N);
        const degree = new Int32Array(N);
        // Phase gating: faded-out neurons make no wires, and the bio↔ai bridge
        // wires only exist while both halves of the mesh are actually present.
        const minP = CFG.PRESENCE_CONNECT_MIN;
        const crossOk = Math.min(bioPresence, aiPresence) >= CFG.PRESENCE_CROSS_MIN;
        const allowed = (a, b) =>
            a.presence >= minP && b.presence >= minP &&
            (crossOk || a.kind === b.kind);

        for (let i = 0; i < N; i++) {
            const a = neurons[i];
            if (a.presence < minP) continue;
            const ax = a.wx, ay = a.wy, az = a.wz;
            for (let j = i + 1; j < N; j++) {
                const b = neurons[j];
                if (!allowed(a, b)) continue;
                const dx = ax - b.wx, dy = ay - b.wy, dz = az - b.wz;
                const d2 = dx * dx + dy * dy + dz * dz;
                if (d2 < dist2) {
                    seen[i * N + j] = 1;
                    connections.push({ i, j, dist: Math.sqrt(d2), type: _connTypeOf(a, b) });
                    degree[i]++; degree[j]++;
                }
            }
        }

        // Top up neurons that are still under-connected. Compute distances on
        // demand only for these (typically a small fraction of N).
        const minN = CFG.MIN_NEIGHBORS;
        for (let i = 0; i < N; i++) {
            if (degree[i] >= minN) continue;
            const a = neurons[i];
            if (a.presence < minP) continue;
            // Gather candidate distances into a small typed array.
            const cand = [];
            for (let j = 0; j < N; j++) {
                if (j === i) continue;
                const lo = i < j ? i : j, hi = i < j ? j : i;
                if (seen[lo * N + hi]) continue;
                const b = neurons[j];
                if (!allowed(a, b)) continue;
                const dx = a.wx - b.wx, dy = a.wy - b.wy, dz = a.wz - b.wz;
                cand.push(j, Math.sqrt(dx * dx + dy * dy + dz * dz));
            }
            // Pair-sort: cand is [idx, dist, idx, dist, …].
            const pairs = [];
            for (let k = 0; k < cand.length; k += 2) pairs.push([cand[k], cand[k + 1]]);
            pairs.sort((p, q) => p[1] - q[1]);
            for (const [j, d] of pairs) {
                if (degree[i] >= minN) break;
                const lo = i < j ? i : j, hi = i < j ? j : i;
                if (seen[lo * N + hi]) continue;
                seen[lo * N + hi] = 1;
                connections.push({ i, j, dist: d, type: _connTypeOf(a, neurons[j]) });
                degree[i]++; degree[j]++;
            }
        }
    }

    // ── Update Signals ──
    // A signal outlives the wire it was fired down. Connections are rebuilt
    // every CONN_RECALC_INTERVAL frames — proximity pairs drift apart, and a
    // formation replaces proximity wiring wholesale with its own edge list — so
    // a pair joined a moment ago may not be joined now. The signal keeps
    // travelling between the two cells with nothing drawn under it, which reads
    // as a dot shooting across open space rather than down a wire. Measured
    // over a full scroll of the landing page before this existed: 20% of live
    // signals were in that state, and some frames were 100% of them.
    //
    // Called right after every rebuild, which is the only moment a wire can
    // disappear. Dropping is what rupture already does to every signal at once.
    function cullOrphanSignals() {
        if (!signals.length) return;
        const live = new Set();
        for (const c of connections) {
            const lo = c.i < c.j ? c.i : c.j, hi = c.i < c.j ? c.j : c.i;
            live.add(lo * 10000 + hi);
        }
        for (let k = signals.length - 1; k >= 0; k--) {
            const s = signals[k];
            const lo = s.fromIdx < s.toIdx ? s.fromIdx : s.toIdx;
            const hi = s.fromIdx < s.toIdx ? s.toIdx : s.fromIdx;
            if (!live.has(lo * 10000 + hi)) signals.splice(k, 1);
        }
    }

    function updateSignals(dt) {
        // Advance existing
        for (let k = signals.length - 1; k >= 0; k--) {
            const sig = signals[k];
            sig.progress += sig.speed * dt;

            // Record trail point (current 3D pos)
            const a = neurons[sig.fromIdx], b = neurons[sig.toIdx];
            if (a && b) {
                const t = sig.progress;
                sig.trail.push({
                    x: a.wx + (b.wx - a.wx) * t,
                    y: a.wy + (b.wy - a.wy) * t,
                    z: a.wz + (b.wz - a.wz) * t,
                });
                if (sig.trail.length > CFG.TRAIL_LENGTH) sig.trail.shift();
            }

            if (signals[k].progress >= 1) {
                triggerArrival(signals[k].toIdx);
                // Bridge cascade: spawn 1 follow-up signal from target
                const s = signals[k];
                if (s.type === 'bridge' && signals.length < CFG.MAX_SIGNALS) {
                    const targetIdx = s.toIdx;
                    const targetKind = neurons[targetIdx].kind;
                    // Find a connection from target to same-kind neighbor
                    const candidates = connections.filter(c =>
                        (c.i === targetIdx || c.j === targetIdx) && c.type === targetKind
                    );
                    if (candidates.length > 0) {
                        const pick = candidates[Math.floor(Math.random() * candidates.length)];
                        const fromI = pick.i === targetIdx ? pick.i : pick.j;
                        const toI = pick.i === targetIdx ? pick.j : pick.i;
                        signals.push({
                            fromIdx: fromI, toIdx: toI,
                            progress: 0, speed: CFG.SIGNAL_SPEED * rand(0.8, 1.2),
                            type: targetKind,
                            trail: [],
                        });
                    }
                }
                signals.splice(k, 1);
            }
        }

        // Spawn new signals
        const sigCap = Math.round(CFG.MAX_SIGNALS * sigMaxMul);
        if (connections.length > 0 && signals.length < sigCap) {
            const rate = CFG.SIGNAL_SPAWN_RATE * sigSpawnMul / 60;
            for (const conn of connections) {
                if (Math.random() < rate) {
                    // Don't fire down a wire whose endpoints are fading out.
                    const na = neurons[conn.i], nb = neurons[conn.j];
                    if (!na || !nb) continue;
                    if (Math.min(na.presence, nb.presence) < 0.5) continue;
                    // A directed formation already knows which way its wires
                    // run — formEdges is authored layer c -> layer c+1 and
                    // buildConnections keeps that order in conn.i/j. A coin
                    // flip here sent half the network's signals BACKWARDS
                    // through it. Proximity wiring has no direction to respect,
                    // so it keeps the flip.
                    const dir = (formDirected && conn.structured) || Math.random() < 0.5;
                    signals.push({
                        fromIdx: dir ? conn.i : conn.j,
                        toIdx: dir ? conn.j : conn.i,
                        progress: 0,
                        speed: CFG.SIGNAL_SPEED * sigSpeedMul * rand(0.7, 1.3),
                        type: conn.type,
                        trail: [],   // 3D positions of recent points (for afterglow)
                    });
                    if (signals.length >= sigCap) break;
                }
            }
        }
    }

    // Random readable float for a "neuron is computing" feel.
    // Returns strings like "0.482", "-0.193", "1.024".
    function randomFloatText() {
        const v = (Math.random() * 2 - 1) * (Math.random() < 0.15 ? 10 : 1);
        const fixed = v.toFixed(Math.random() < 0.5 ? 3 : 4);
        // Use a real minus sign for typographic crispness.
        return fixed.replace('-', '−');
    }

    // Spawn a small floating-point number bubble at a neuron position.
    function spawnNumberBubble(idx) {
        const n = neurons[idx];
        if (!n || numberBubbles.length >= CFG.MAX_BUBBLES) return;
        if (perfLevel < 1) return;     // skip extras on degraded perf
        // A neuron in the hidden lane is skipped by the draw loop but still
        // receives signals, so without this its numbers print into empty space
        // with nothing anywhere near them — which is most of what read as the
        // bubbles being detached from the cells.
        if (n.presence < 0.35) return;
        // Spawn on the DISPLAY position, not the raw drift one. `n.x/y/z` is
        // where the neuron would be with no lane offset and no formation pull;
        // during a head stage that is most of a screen away from where the cell
        // is actually drawn, and the number pops off on its own in open space.
        // Everything else downstream reads n.wx/wy/wz — so does this.
        const r = n.radius * (n.formShrink ?? formShrink);
        numberBubbles.push({
            x: n.wx + rand(-r, r),
            y: n.wy - r * 1.6,
            z: n.wz,
            vx: rand(-0.15, 0.15),
            vy: -CFG.BUBBLE_RISE - rand(0, 0.25),
            text: randomFloatText(),
            kind: n.kind,
            // The cell can keep fading after the bubble is spawned; carry its
            // presence so the number goes with it instead of outliving it.
            presence: n.presence,
            age: 0,
            maxAge: CFG.BUBBLE_LIFE_FRAMES,
        });
    }

    // Trigger an arrival "ping" on the target neuron when a signal completes.
    function triggerArrival(idx) {
        const n = neurons[idx];
        if (!n) return;
        n.pulseUntil = frameCount + CFG.ARRIVAL_PULSE_FRAMES;
        // ~70% of arrivals show a floating number — sparse enough to feel alive,
        // not noisy. Skipped entirely under reduced motion.
        if (!reducedMotion && Math.random() < 0.7) spawnNumberBubble(idx);
    }

    // Stroke the wire from a→b. Bio↔bio wires are slightly curved for an
    // axon-like feel; ai/bridge wires are straight (PCB-trace style).
    // Raw form takes coords directly (no proj-object alloc).
    function drawWirePathRaw(conn, ax, ay, bx, by) {
        ctx.beginPath();
        // A junction figure is a mesh of straight edges, so its cell-to-cell
        // wires stay straight too, or they would not meet the junction wires
        // drawn beside them.
        if (conn.type === 'bio' && !(conn.structured && formJunctionShape)) {
            const mx = (ax + bx) * 0.5 + (ay - by) * 0.1;
            const my = (ay + by) * 0.5 + (bx - ax) * 0.1;
            ctx.moveTo(ax, ay);
            ctx.quadraticCurveTo(mx, my, bx, by);
        } else {
            ctx.moveTo(ax, ay);
            ctx.lineTo(bx, by);
        }
        ctx.stroke();
    }

    // Every wire of a junction figure (GRAPH_FIGURES.junctions). Most run to a
    // bare vertex, with no neuron at one end or either, so they are not
    // connections: no signal runs on them and buildConnections never sees
    // them. The cell-to-cell ones are drawn here too, so the whole mesh takes
    // one depth treatment; the wire loop draws those again only while a
    // signal lights them.
    //
    // DEPTH: one stroke per depth digit, nearer wires wider and stronger.
    // Ten draw calls for ~1600 segments, and the depth is what turns a traced
    // outline into a surface: the near cheek and eye come forward, the
    // silhouette and the far side seen through the mask fall back.
    function drawJunctionWires() {
        const shape = formJunctionShape;
        if (!shape || !formSlotNeuron) return;
        const t = Math.min(1, Math.max(0, (formAmount - 0.35) / 0.5));
        const fade = t * t * (3 - 2 * t);
        const alpha = Math.min(0.95, CFG.WIRE_ALPHA_FORM * formWireAlpha * fade
            * bioPresence * tissueBoost);
        if (alpha < 0.02) return;
        const nc = shape.cellCount, J = shape.junctions;
        const amp = CFG.FORM_FLOAT * formAmount;
        const cx = W / 2 + formLaneX, cy = H / 2;
        const width = CFG.WIRE_WIDTH_FORM * formWireWidth * shape.wireScale;
        // Bare vertices ride the same surface wave as the formed cells. Placed
        // once per frame, not once per edge end: ~1200 vertices against ~3300
        // ends.
        if (!junctionPos || junctionPos.length < J.length * 2) {
            junctionPos = new Float32Array(J.length * 2);
        }
        const jp = junctionPos;
        for (let k = 0; k < J.length; k++) {
            const q = J[k];
            jp[2 * k] = q.x + cx + junctionWaveX(q.x, q.y) * amp;
            jp[2 * k + 1] = q.y + cy + junctionWaveY(q.x, q.y) * amp;
        }
        for (let dep = 0; dep < 10; dep++) {
            const list = shape.jBuckets[dep];
            if (!list.length) continue;
            const u = dep / 9;
            ctx.beginPath();
            for (const [a, b] of list) {
                let ax, ay, bx, by;
                if (a < nc) {
                    const i = formSlotNeuron.get(a);
                    if (i === undefined) continue;
                    ax = projSx[i]; ay = projSy[i];
                } else { ax = jp[2 * (a - nc)]; ay = jp[2 * (a - nc) + 1]; }
                if (b < nc) {
                    const i = formSlotNeuron.get(b);
                    if (i === undefined) continue;
                    bx = projSx[i]; by = projSy[i];
                } else { bx = jp[2 * (b - nc)]; by = jp[2 * (b - nc) + 1]; }
                ctx.moveTo(ax, ay);
                ctx.lineTo(bx, by);
            }
            ctx.strokeStyle = rgba(CFG.COLOR_BIO,
                alpha * (CFG.JUNCTION_ALPHA_BACK + (1 - CFG.JUNCTION_ALPHA_BACK) * u));
            ctx.lineWidth = width * (CFG.JUNCTION_WIDTH_BACK + (1 - CFG.JUNCTION_WIDTH_BACK) * u);
            ctx.stroke();
        }
    }

    // ── Update Number Bubbles ──
    function updateNumberBubbles(dt) {
        for (let k = numberBubbles.length - 1; k >= 0; k--) {
            const b = numberBubbles[k];
            b.x += b.vx * dt;
            b.y += b.vy * dt;
            b.age += dt;
            // Decelerate and fade over time
            b.vy *= 0.985;
            if (b.age >= b.maxAge) numberBubbles.splice(k, 1);
        }
    }

    // ── Render ──

    function render(time) {
        ctx.clearRect(0, 0, W, H);

        const N = neurons.length;

        // Project all neurons into the reused Float32Arrays (no per-frame
        // object allocation).
        for (let i = 0; i < N; i++) {
            const n = neurons[i];
            const s = CFG.PERSPECTIVE / (CFG.PERSPECTIVE + n.wz);
            // wx/wy/wz are the display positions computed in updatePhase:
            // drift + lane offset + formation pull. n.x/y/z stay untouched so
            // drift and edge-wrapping keep working underneath.
            projSx[i] = n.wx * s + W / 2;
            projSy[i] = n.wy * s + H / 2;
            projS[i]  = s;
        }

        // Insertion-sort indices by z. We reuse the array across frames, so it
        // is already nearly sorted — insertion sort is O(N) on near-sorted
        // input, far faster than a fresh map+sort each frame.
        for (let i = 1; i < N; i++) {
            const cur = zSortedIdx[i];
            const cz = neurons[cur].wz;
            let j = i - 1;
            while (j >= 0 && neurons[zSortedIdx[j]].wz > cz) {
                zSortedIdx[j + 1] = zSortedIdx[j];
                j--;
            }
            zSortedIdx[j + 1] = cur;
        }

        // Build a set of "wire is currently carrying a signal" pairs so we can
        // light those wires up as the data travels through them. Plain object
        // is faster than Set for these small lookups.
        const activeWires = Object.create(null);
        for (let s = 0; s < signals.length; s++) {
            const sig = signals[s];
            const lo = sig.fromIdx < sig.toIdx ? sig.fromIdx : sig.toIdx;
            const hi = sig.fromIdx < sig.toIdx ? sig.toIdx : sig.fromIdx;
            activeWires[lo * 10000 + hi] = 1;
        }

        ctx.lineCap = 'round';
        // Draw connections (wires) — visible enough to read as a network.
        for (let c = 0; c < connections.length; c++) {
            const conn = connections[c];
            const i = conn.i, j = conn.j;
            const a = neurons[i], b = neurons[j];
            const sax = projSx[i], say = projSy[i], sa = projS[i];
            const sbx = projSx[j], sby = projSy[j], sb = projS[j];
            // A wire wholly beyond one edge draws nothing. The pad covers the
            // bio wire's curve (its bulge is a tenth of its span at most) and
            // the widest stroke, active halo included.
            const wpad = 0.1 * (Math.abs(sbx - sax) + Math.abs(sby - say)) + 8;
            if ((sax < -wpad && sbx < -wpad) || (sax > W + wpad && sbx > W + wpad) ||
                (say < -wpad && sby < -wpad) || (say > H + wpad && sby > H + wpad)) continue;
            const avgScale = (sa + sb) * 0.5;
            const distFalloff = conn.structured
                ? 1                                  // diagram wiring, not proximity
                : Math.max(0.15, 1 - conn.dist / connDist);
            const lo = i < j ? i : j, hi = i < j ? j : i;
            const isActive = activeWires[lo * 10000 + hi] === 1;
            // A junction figure strokes its own edges, cell-to-cell ones
            // included, by depth (drawJunctionWires). Here only a wire a signal
            // is lighting is drawn again, as the highlight.
            if (conn.structured && formJunctionShape && !isActive) continue;

            // A formation's own wiring *is* the picture, so it is drawn far
            // stronger than ambient proximity wiring, which is only texture.
            const wireBase = conn.structured
                ? (isActive ? CFG.WIRE_ALPHA_ACTIVE : CFG.WIRE_ALPHA_FORM * formWireAlpha)
                : (isActive ? CFG.WIRE_ALPHA_ACTIVE : CFG.WIRE_ALPHA_BASE);
            const wireGlow = 1 + (Math.min(a.formGlow, b.formGlow) - 1) * formAmount;
            // tissueBoost belongs here as much as on the dust. It used to apply
            // to dust alone, which is why the light theme looked washed out the
            // moment a figure was made of wires and cells rather than fill.
            const baseAlpha = Math.min(0.95, wireBase * distFalloff * avgScale
                * Math.min(a.presence, b.presence) * wireGlow * tissueBoost);
            if (baseAlpha < 0.04) continue;       // skip near-invisible wires
            // A figure's own wiring is drawn thicker as well as brighter. At
            // WIRE_WIDTH_BASE the line antialiases to a grey smear and the
            // figure reads as a stain rather than a diagram, whatever its alpha.
            //
            // A figure that asks for it (formWireFine) is also drawn FINER where
            // its wires are short. This is what makes the head's face legible:
            // its features are built out of edges a third the length of the
            // cranium's, and at one width every stroke in the eye rings,
            // nostrils and lips merges into a solid tangle long before the
            // somata matter. Screen length rather than the authored edge,
            // because that is what actually overlaps.
            // Squared first, so a long wire — most of them — never pays for a
            // square root. This is per structured wire per frame, and stage 3's
            // band has the most of any stage.
            let fine = 1;
            if (formWireFine && conn.structured && formAmount > 0.001) {
                const dxw = sbx - sax, dyw = sby - say, d2w = dxw * dxw + dyw * dyw;
                if (d2w < WIRE_FINE_LEN2) {
                    const t = Math.sqrt(d2w) / CFG.WIRE_FINE_LEN;
                    fine = 1 - (1 - (CFG.WIRE_FINE_MIN + (1 - CFG.WIRE_FINE_MIN) * t)) * formAmount;
                }
            }
            const restWidth = conn.structured
                ? CFG.WIRE_WIDTH_FORM * formWireWidth * fine : CFG.WIRE_WIDTH_BASE;
            const baseWidth = (isActive ? CFG.WIRE_WIDTH_ACTIVE : restWidth) * avgScale;

            // Bridge connections used to allocate a linear gradient per frame
            // (very expensive). Use the average kind color instead — visually
            // similar at this opacity.
            if (conn.type === 'bridge') {
                ctx.strokeStyle = rgba(CFG.COLOR_SIGNAL_BRIDGE, baseAlpha);
            } else if (conn.type === 'ai') {
                ctx.strokeStyle = rgba(CFG.COLOR_AI, baseAlpha);
            } else {
                ctx.strokeStyle = rgba(CFG.COLOR_BIO, baseAlpha);
            }
            ctx.lineWidth = baseWidth;

            // Active wires get a cheap "halo" via a wider, softer over-stroke
            // instead of shadowBlur (which is 5–10× slower on canvas).
            if (isActive && perfLevel === 1) {
                const glowColor = conn.type === 'bridge' ? CFG.COLOR_SIGNAL_BRIDGE
                    : conn.type === 'ai' ? CFG.COLOR_SIGNAL_AI : CFG.COLOR_SIGNAL_BIO;
                ctx.lineWidth = baseWidth + 3 * avgScale;
                ctx.strokeStyle = rgba(glowColor, baseAlpha * 0.35);
                drawWirePathRaw(conn, sax, say, sbx, sby);
                ctx.lineWidth = baseWidth;
                ctx.strokeStyle = conn.type === 'bridge' ? rgba(CFG.COLOR_SIGNAL_BRIDGE, baseAlpha)
                    : conn.type === 'ai' ? rgba(CFG.COLOR_AI, baseAlpha)
                    : rgba(CFG.COLOR_BIO, baseAlpha);
            }
            drawWirePathRaw(conn, sax, say, sbx, sby);
        }

        drawJunctionWires();

        // ── Severed wires ──
        // On a phase rupture every bio↔ai wire is cut. Each stub retracts from
        // the break point back toward its own neuron and fades, so the split
        // reads as the mesh tearing rather than the halves drifting apart.
        for (let s = 0; s < severed.length; s++) {
            const cut = severed[s];
            const i = cut.i, j = cut.j;
            if (i >= N || j >= N) continue;
            const t = cut.life / CFG.SEVER_FRAMES;        // 1 → 0 over its life
            const ax = projSx[i], ay = projSy[i];
            const bx = projSx[j], by = projSy[j];
            const scale = (projS[i] + projS[j]) * 0.5;
            // Stub length collapses toward each endpoint as it retracts.
            const reach = 0.5 * t;
            ctx.strokeStyle = rgba(CFG.COLOR_SIGNAL_BRIDGE, t * 0.9);
            ctx.lineWidth = (CFG.WIRE_WIDTH_ACTIVE + 0.6) * scale * t;
            ctx.beginPath();
            ctx.moveTo(ax, ay);
            ctx.lineTo(ax + (bx - ax) * reach, ay + (by - ay) * reach);
            ctx.moveTo(bx, by);
            ctx.lineTo(bx + (ax - bx) * reach, by + (ay - by) * reach);
            ctx.stroke();

            // Spark at each retracting tip while the cut is fresh.
            if (perfLevel === 1 && t > 0.45) {
                const spark = (t - 0.45) / 0.55;
                ctx.fillStyle = rgba(CFG.COLOR_SIGNAL_BRIDGE, spark);
                const tipR = 1.8 * scale * spark;
                ctx.beginPath();
                ctx.arc(ax + (bx - ax) * reach, ay + (by - ay) * reach, tipR, 0, Math.PI * 2);
                ctx.arc(bx + (ax - bx) * reach, by + (ay - by) * reach, tipR, 0, Math.PI * 2);
                ctx.fill();
            }
        }

        // Draw signals (with motion trails)
        for (let s = 0; s < signals.length; s++) {
            const sig = signals[s];
            const a = neurons[sig.fromIdx], b = neurons[sig.toIdx];
            if (!a || !b) continue;
            const t = sig.progress;
            const sx = a.wx + (b.wx - a.wx) * t;
            const sy = a.wy + (b.wy - a.wy) * t;
            const sz = a.wz + (b.wz - a.wz) * t;
            const ps = CFG.PERSPECTIVE / (CFG.PERSPECTIVE + sz);
            const px = sx * ps + W / 2;
            const py = sy * ps + H / 2;

            let color, r, glowR;
            if (sig.type === 'bridge') {
                color = CFG.COLOR_SIGNAL_BRIDGE; r = 3 * ps; glowR = 9 * ps;
            } else if (sig.type === 'ai') {
                color = CFG.COLOR_SIGNAL_AI; r = 2.2 * ps; glowR = 6 * ps;
            } else {
                color = CFG.COLOR_SIGNAL_BIO; r = 2.5 * ps; glowR = 7 * ps;
            }

            // Trail — fading line through trail points (skip when degraded).
            if (perfLevel === 1 && sig.trail.length > 1) {
                const tl = sig.trail.length;
                for (let i = 1; i < tl; i++) {
                    const t0 = sig.trail[i - 1], t1 = sig.trail[i];
                    const ps0 = CFG.PERSPECTIVE / (CFG.PERSPECTIVE + t0.z);
                    const ps1 = CFG.PERSPECTIVE / (CFG.PERSPECTIVE + t1.z);
                    const x0 = t0.x * ps0 + W / 2, y0 = t0.y * ps0 + H / 2;
                    const x1 = t1.x * ps1 + W / 2, y1 = t1.y * ps1 + H / 2;
                    const segAlpha = (i / tl) * 0.45 * ps;
                    ctx.strokeStyle = rgba(color, segAlpha);
                    ctx.lineWidth = (i / tl) * r * 1.4;
                    ctx.beginPath();
                    ctx.moveTo(x0, y0);
                    ctx.lineTo(x1, y1);
                    ctx.stroke();
                }
            }

            // Glow — radial gradient is one of the more expensive ops, but we
            // only have a few signals so this is acceptable.
            if (perfLevel === 1) {
                const grd = ctx.createRadialGradient(px, py, 0, px, py, glowR);
                grd.addColorStop(0, rgba(color, 0.7 * ps));
                grd.addColorStop(1, rgba(color, 0));
                ctx.fillStyle = grd;
                ctx.beginPath();
                ctx.arc(px, py, glowR, 0, Math.PI * 2);
                ctx.fill();
            }

            // Core
            ctx.fillStyle = rgba(color, Math.min(1, 0.95 * ps));
            ctx.beginPath();
            ctx.arc(px, py, r, 0, Math.PI * 2);
            ctx.fill();
        }

        // Draw neurons (sorted back to front, indices reused across frames).
        for (let k = 0; k < N; k++) {
            const idx = zSortedIdx[k];
            const n = neurons[idx];
            const px = projSx[idx], py = projSy[idx], ps = projS[idx];
            let pulse = 1 + Math.sin(n.pulsePhase) * 0.08;
            // Arrival burst: brief expand + flash when a signal hits this neuron.
            let arrival = 0;
            if (n.pulseUntil && frameCount < n.pulseUntil) {
                const left = (n.pulseUntil - frameCount) / CFG.ARRIVAL_PULSE_FRAMES;
                arrival = left;
                pulse += 0.6 * left;
            }
            const r = n.radius * ps * pulse * (n.formShrink ?? formShrink);
            const glow = 1 + (n.formGlow - 1) * formAmount;
            const alpha = Math.min(0.95, Math.min(ps * 0.8, 0.85) * n.presence * glow * tissueBoost);
            if (r < 0.3 || alpha < 0.02) continue;
            // Entirely off-screen: skip it. About 12-17% of visible cells at
            // any moment, more on a phone, where wrap margins and perspective
            // push the drifting mesh well past a narrow viewport. Pixel-for-
            // pixel identical — the reach covers everything the cell draws.
            const reach = n.reach * ps * pulse + (arrival > 0 ? 18 * ps : 0) + 2;
            if (px < -reach || px > W + reach || py < -reach || py > H + reach) continue;

            // Arrival ring (fades outward)
            if (arrival > 0) {
                const ringR = r + (1 - arrival) * 18 * ps;
                const ringColor = n.kind === 'ai' ? CFG.COLOR_AI_GLOW : CFG.COLOR_BIO_GLOW;
                ctx.strokeStyle = rgba(ringColor, arrival * 0.7);
                ctx.lineWidth = 1.2 * ps;
                ctx.beginPath();
                ctx.arc(px, py, ringR, 0, Math.PI * 2);
                ctx.stroke();
            }

            if (n.kind === 'ai') {
                drawAINeuron(n, px, py, ps, r, alpha);
            } else {
                drawBioNeuron(n, px, py, ps, r, alpha, pulse);
            }
        }

        // ── Number bubbles (rendered last so they sit on top) ──
        ctx.font = bubbleFontCache;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        // Skip the bubble layer entirely on degraded perf — it's the most
        // expensive text/effect work in the loop.
        if (perfLevel === 1) {
            for (let i = 0; i < numberBubbles.length; i++) {
                const b = numberBubbles[i];
                const ps = CFG.PERSPECTIVE / (CFG.PERSPECTIVE + b.z);
                if (ps < 0.2) continue;
                const px = b.x * ps + W / 2;
                const py = b.y * ps + H / 2;
                const lifeFrac = 1 - b.age / b.maxAge;
                const alpha = Math.min(1, lifeFrac * 1.4) * ps * b.presence;
                if (alpha < 0.02) continue;

                const color = b.kind === 'ai' ? CFG.COLOR_SIGNAL_AI : CFG.COLOR_SIGNAL_BIO;
                // shadowBlur is the single most expensive 2D-canvas op per draw;
                // a darker outer color stop gives the same legibility for ~free.
                ctx.fillStyle = rgba(color, Math.min(1, alpha * 1.1));
                ctx.fillText(b.text, px, py);
            }
        }
        ctx.textAlign = 'start';
        ctx.textBaseline = 'alphabetic';
    }

    // ── AI neuron drawing — hexagons & nested hexagons ──
    function drawAINeuron(n, sx, sy, ps, r, alpha) {
        const sides = 6;
        const rot = n.rotation;

        // Outer glow halo (skipped on degraded perf — biggest fill area).
        if (perfLevel === 1) {
            const halo = ctx.createRadialGradient(sx, sy, 0, sx, sy, r * 2.2);
            halo.addColorStop(0, rgba(CFG.COLOR_AI_GLOW, alpha * 0.25));
            halo.addColorStop(1, rgba(CFG.COLOR_AI_GLOW, 0));
            ctx.fillStyle = halo;
            ctx.beginPath();
            ctx.arc(sx, sy, r * 2.2, 0, Math.PI * 2);
            ctx.fill();
        }

        // Filled hexagon body
        ctx.beginPath();
        for (let i = 0; i < sides; i++) {
            const a = rot + (i / sides) * Math.PI * 2;
            const x = sx + Math.cos(a) * r;
            const y = sy + Math.sin(a) * r;
            i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
        }
        ctx.closePath();
        ctx.fillStyle = rgba(n.color, alpha * 0.9);
        ctx.fill();

        // Crisp outer stroke
        ctx.strokeStyle = rgba(CFG.COLOR_AI_GLOW, alpha);
        ctx.lineWidth = Math.max(0.6, 0.8 * ps);
        ctx.stroke();

        if (n.subtype === 'layer') {
            // Inner hex (smaller, rotated 30°) for "layer node" look
            ctx.beginPath();
            for (let i = 0; i < sides; i++) {
                const a = rot + Math.PI / sides + (i / sides) * Math.PI * 2;
                const x = sx + Math.cos(a) * r * 0.55;
                const y = sy + Math.sin(a) * r * 0.55;
                i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
            }
            ctx.closePath();
            ctx.strokeStyle = rgba(CFG.COLOR_AI_GLOW, alpha * 0.85);
            ctx.lineWidth = Math.max(0.5, 0.7 * ps);
            ctx.stroke();
        }

        // Center dot — pulse anchor
        ctx.fillStyle = rgba(CFG.COLOR_AI_GLOW, alpha);
        ctx.beginPath();
        ctx.arc(sx, sy, Math.max(0.8, r * 0.18), 0, Math.PI * 2);
        ctx.fill();
    }

    // ── Bio neuron drawing — soma + nucleus + dendrite tree + axon ──
    function drawBioNeuron(n, sx, sy, ps, r, alpha, pulse) {
        // Soft cell-body glow (only for larger pyramidal cells, full perf only).
        if (n.subtype === 'pyramidal' && perfLevel === 1) {
            const grd = ctx.createRadialGradient(sx, sy, 0, sx, sy, r * 3.2);
            grd.addColorStop(0, rgba(CFG.COLOR_BIO_GLOW, alpha * 0.2));
            grd.addColorStop(1, rgba(CFG.COLOR_BIO_GLOW, 0));
            ctx.fillStyle = grd;
            ctx.beginPath();
            ctx.arc(sx, sy, r * 3.2, 0, Math.PI * 2);
            ctx.fill();
        }

        // ── Dendrites (drawn first so soma sits on top of their roots) ──
        if (n.dendrites && (n.formNeurite ?? 1) > 0.06) {
            for (const d of n.dendrites) {
                const baseLen = d.length * ps * pulse * (n.formShrink ?? formShrink) * (n.formNeurite ?? 1);
                const cosA = Math.cos(d.angle), sinA = Math.sin(d.angle);
                // Tangent unit perpendicular for curving control point
                const perpX = -sinA, perpY = cosA;
                const endX = sx + cosA * baseLen;
                const endY = sy + sinA * baseLen;
                const cpX = sx + cosA * baseLen * 0.55 + perpX * d.curve * baseLen * 0.45;
                const cpY = sy + sinA * baseLen * 0.55 + perpY * d.curve * baseLen * 0.45;

                // Real dendrites are thick at the soma and taper to a fine
                // tip. A stroke has one width for its whole length, so at full
                // perf the neurite is a filled ribbon instead; degraded perf
                // falls back to the cheaper constant-width stroke.
                if (perfLevel === 1) {
                    const halfW = Math.max(0.35, d.width * ps * 1.5);
                    ctx.fillStyle = rgba(n.color, alpha * 0.65);
                    ctx.beginPath();
                    traceTaperedNeurite(sx, sy, cpX, cpY, endX, endY, perpX, perpY, halfW);
                    ctx.fill();
                } else {
                    ctx.strokeStyle = rgba(n.color, alpha * 0.65);
                    ctx.lineWidth = Math.max(0.4, d.width * ps);
                    ctx.beginPath();
                    ctx.moveTo(sx, sy);
                    ctx.quadraticCurveTo(cpX, cpY, endX, endY);
                    ctx.stroke();
                }

                // Sub-branches — skip when degraded.
                if (perfLevel < 1) continue;
                for (const b of d.branches) {
                    // Quadratic-bezier point at parameter t
                    const t = b.fromT, mt = 1 - t;
                    const bx = mt * mt * sx + 2 * mt * t * cpX + t * t * endX;
                    const by = mt * mt * sy + 2 * mt * t * cpY + t * t * endY;
                    const childAngle = d.angle + b.angleOff;
                    const cLen = b.length * ps * pulse * (n.formShrink ?? formShrink) * (n.formNeurite ?? 1);
                    const childCosA = Math.cos(childAngle), childSinA = Math.sin(childAngle);
                    const childPerpX = -childSinA, childPerpY = childCosA;
                    const cEndX = bx + childCosA * cLen;
                    const cEndY = by + childSinA * cLen;
                    const cCpX = bx + childCosA * cLen * 0.55 + childPerpX * b.curve * cLen * 0.5;
                    const cCpY = by + childSinA * cLen * 0.55 + childPerpY * b.curve * cLen * 0.5;
                    // Branches taper too, and start narrower than their parent
                    // so the fork reads as a smooth split rather than a joint.
                    const cHalfW = Math.max(0.25, d.width * ps * 0.95);
                    ctx.fillStyle = rgba(n.color, alpha * 0.55);
                    ctx.beginPath();
                    traceTaperedNeurite(bx, by, cCpX, cCpY, cEndX, cEndY, childPerpX, childPerpY, cHalfW);
                    ctx.fill();
                }
            }
        }

        // ── Axon (single long curved line + terminal bulb) ──
        if (n.axon && (n.formNeurite ?? 1) > 0.06) {
            const a = n.axon;
            const len = a.length * ps * pulse * (n.formShrink ?? formShrink) * (n.formNeurite ?? 1);
            const cosA = Math.cos(a.angle), sinA = Math.sin(a.angle);
            const perpX = -sinA, perpY = cosA;
            const endX = sx + cosA * len;
            const endY = sy + sinA * len;
            const cpX = sx + cosA * len * 0.5 + perpX * a.curve * len * 0.4;
            const cpY = sy + sinA * len * 0.5 + perpY * a.curve * len * 0.4;

            // The axon keeps a near-constant calibre for most of its length,
            // so it tapers far less than a dendrite — hence the tip is pulled
            // back to a stub width rather than a point.
            if (perfLevel === 1) {
                const halfW = Math.max(0.4, a.width * ps * 0.9);
                const stubX = endX - cosA * len * 0.06;
                const stubY = endY - sinA * len * 0.06;
                ctx.fillStyle = rgba(n.color, alpha * 0.55);
                ctx.beginPath();
                traceTaperedNeurite(sx, sy, cpX, cpY, stubX, stubY, perpX, perpY, halfW);
                ctx.fill();
            } else {
                ctx.strokeStyle = rgba(n.color, alpha * 0.55);
                ctx.lineWidth = Math.max(0.5, a.width * ps);
                ctx.beginPath();
                ctx.moveTo(sx, sy);
                ctx.quadraticCurveTo(cpX, cpY, endX, endY);
                ctx.stroke();
            }

            // Terminal bulb (synaptic bouton)
            const bulbR = Math.max(0.6, a.terminalR * ps);
            ctx.fillStyle = rgba(CFG.COLOR_BIO_GLOW, alpha * 0.85);
            ctx.beginPath();
            ctx.arc(endX, endY, bulbR, 0, Math.PI * 2);
            ctx.fill();

            // Optional: tiny axon-terminal branches (skipped on degraded perf).
            if (perfLevel === 1 && a.terminals > 0) {
                ctx.strokeStyle = rgba(n.color, alpha * 0.45);
                ctx.lineWidth = Math.max(0.3, a.width * ps * 0.6);
                for (let i = 0; i < a.terminals; i++) {
                    const spread = (i - (a.terminals - 1) / 2) * 0.6;
                    const ta = a.angle + spread;
                    const tlen = len * 0.18;
                    const tx = endX + Math.cos(ta) * tlen;
                    const ty = endY + Math.sin(ta) * tlen;
                    // Curved, not straight: the terminal arborises away from
                    // the axon's own heading rather than kinking off it.
                    const tCpX = endX + cosA * tlen * 0.5;
                    const tCpY = endY + sinA * tlen * 0.5;
                    ctx.beginPath();
                    ctx.moveTo(endX, endY);
                    ctx.quadraticCurveTo(tCpX, tCpY, tx, ty);
                    ctx.stroke();
                    ctx.beginPath();
                    ctx.arc(tx, ty, bulbR * 0.6, 0, Math.PI * 2);
                    ctx.fillStyle = rgba(CFG.COLOR_BIO_GLOW, alpha * 0.7);
                    ctx.fill();
                }
            }
        }

        // ── Soma (cell body) — irregular polygon, gradient-filled ──
        if (n.soma && n.soma.length) {
            // Reused scratch array — this runs for every bio neuron every
            // frame, so it must not allocate.
            const count = n.soma.length;
            while (somaScratch.length < count) somaScratch.push({ x: 0, y: 0 });
            // Offsets are baked at creation, so this is a scale — no
            // trigonometry in the per-frame path.
            //
            // The soma has never followed formShrink: only its gradient,
            // neurites and glow did, and every figure's cell size was chosen
            // on that basis. A junction figure is the exception: its cells
            // sit on a dense traced mesh and have to come out smaller than a
            // whole soma, or they cover the lines they sit on. So there, and
            // only there, the outline shrinks with the rest of the cell.
            const k = ps * pulse * (formJunctionShape && n.formIdx >= 0
                ? (n.formShrink ?? formShrink) : 1);
            for (let i = 0; i < count; i++) {
                const v = n.soma[i];
                const p = somaScratch[i];
                p.x = sx + v.dx * k;
                p.y = sy + v.dy * k;
            }
            ctx.beginPath();
            traceSmoothClosed(somaScratch, count);
            // Gradient on degraded perf becomes a flat fill — visually similar
            // at this scale, far cheaper.
            if (perfLevel === 1) {
                const bodyGrd = ctx.createRadialGradient(sx, sy, 0, sx, sy, r);
                bodyGrd.addColorStop(0, rgba(CFG.COLOR_BIO_GLOW, alpha * 0.95));
                bodyGrd.addColorStop(1, rgba(n.color, alpha));
                ctx.fillStyle = bodyGrd;
            } else {
                ctx.fillStyle = rgba(n.color, alpha * 0.95);
            }
            ctx.fill();
            // Faint cell-membrane outline
            ctx.strokeStyle = rgba(n.color, alpha * 0.6);
            ctx.lineWidth = Math.max(0.4, 0.5 * ps);
            ctx.stroke();
        }

        // ── Nucleus + nucleolus inside the soma ──
        if (n.nucleus) {
            const nx = sx + n.nucleus.offX * ps;
            const ny = sy + n.nucleus.offY * ps;
            const nr = n.nucleus.r * ps * pulse;

            // Nucleus — flat fill on degraded perf.
            if (perfLevel === 1) {
                const nucGrd = ctx.createRadialGradient(nx, ny, 0, nx, ny, nr);
                nucGrd.addColorStop(0, rgba([255, 220, 250], alpha * 0.55));
                nucGrd.addColorStop(1, rgba(n.color, alpha * 0.4));
                ctx.fillStyle = nucGrd;
            } else {
                ctx.fillStyle = rgba(n.color, alpha * 0.45);
            }
            ctx.beginPath();
            ctx.arc(nx, ny, nr, 0, Math.PI * 2);
            ctx.fill();

            // Nucleolus (small dark spot inside nucleus)
            ctx.fillStyle = rgba([90, 30, 110], alpha * 0.65);
            ctx.beginPath();
            ctx.arc(nx, ny, Math.max(0.5, n.nucleus.nucleolusR * ps), 0, Math.PI * 2);
            ctx.fill();
        }
    }

    // ── Animation Loop ──
    // ── Frame scheduling: ONE loop, ever ──
    //
    // Every path that (re)starts the loop goes through schedule(), and
    // schedule() refuses while a frame is already queued. Before this, each
    // caller queued its own requestAnimationFrame, and two of them could
    // overlap with the loop that was already running:
    //
    //   - setActive(false) then setActive(true) in the same tick — the route
    //     tearing down and rebuilding the landing page — left the old frame
    //     still queued, and it saw `active` true again when it fired. Measured:
    //     57 animate calls a second, then 96 after one re-render and 102 after
    //     two, while the page fell from 57fps to 34. The canvas was being
    //     painted two and three times per displayed frame.
    //   - Hiding the tab does not drop a queued frame, it holds it. Coming back
    //     queued a second one beside it, so every tab switch could add a loop.
    //
    // Workers have requestAnimationFrame where OffscreenCanvas does; the
    // timeout is only for an engine that has neither.
    let frameQueued = false;
    const raf = typeof requestAnimationFrame === 'function'
        ? (f) => requestAnimationFrame(f)
        : (f) => setTimeout(() => f(performance.now()), 16);
    function schedule() {
        if (frameQueued || paused || !active) return;
        frameQueued = true;
        raf(animate);
    }

    // Wiring is rebuilt on a clock, and IMMEDIATELY whenever the figure's own
    // edge list comes or goes. It used to wait for the next frameCount % 60,
    // i.e. a full second at 60fps and two or three at the frame rates this
    // canvas actually ran at, so a figure assembled under the drifting mesh's
    // 860 proximity wires — bridges thrown right across the screen — and only
    // snapped to its own 168-300 edges well after it had arrived. That reads
    // as the graphic lagging the scroll, and it was also the most expensive
    // state there is: the figure's cells AND the full mesh's wiring at once.
    //
    // The clock counts dt (frames at 60fps), not frames, so it means the same
    // interval at any frame rate.
    let connClock = 0, wiredEdges = null;

    // ── Frame pacing: an EVEN rate beats a higher, uneven one ──
    //
    // Most Android phones refresh at 90 or 120Hz, so requestAnimationFrame
    // asks for a frame every 8-11ms. A frame that takes a little longer than
    // that is shown twice while its neighbours are shown once, and the motion
    // comes out in uneven steps: reported as a slight jitter even after the
    // frame rate itself had improved. The same happens on a 60Hz screen that
    // can hold 45fps but not 60.
    //
    // So the engine draws on every k-th vsync and picks k from what it can
    // actually hold. It starts at 1 (the display's own rate). If more than a
    // fifth of a window of drawn frames arrive late, k steps up — on a 120Hz
    // phone 120 -> 60 -> 40 -> 30fps, every frame on screen for the same time.
    // After a long clean run it tries one step back down, waiting twice as
    // long before the next try each time a step down fails, so a device on
    // its limit does not oscillate. A machine that keeps up never leaves k=1.
    //
    // Motion is unaffected: every update takes dt from the frames actually
    // drawn, so a skipped vsync changes the sampling, never the speed.
    let vsync = 16.667;          // estimated display interval, ms
    let lastRaf = 0;             // previous rAF callback, drawn or skipped
    let paceK = 1;               // draw every paceK-th vsync
    let paceDrawn = 0, paceLate = 0, paceClean = 0;
    let paceRetryAt = 0, paceBackoff = 1;
    const PACE_WINDOW = 24;      // drawn frames per verdict
    const PACE_LATE_SHARE = 0.2; // late share that steps k up
    const PACE_MAX_MS = 34;      // never pace below ~30fps
    function resetPacing(now) {
        lastRaf = 0;
        paceDrawn = paceLate = paceClean = 0;
        paceRetryAt = now + 2000;
    }
    // True when this vsync should be skipped rather than drawn.
    function paceSkip(now) {
        const raw = lastRaf ? now - lastRaf : 0;
        lastRaf = now;
        // The display interval is the SHORTEST gap rAF ever delivers; it
        // creeps up slowly so a refresh-rate change is followed, not ignored.
        if (raw > 4 && raw < 50) vsync = raw < vsync ? raw : vsync + (raw - vsync) * 0.002;
        if (!lastTime || warmupFrames > 0) return false;
        return now - lastTime < paceK * vsync - vsync * 0.5;
    }
    function paceVerdict(now, interval) {
        if (warmupFrames > 0) return;
        const target = paceK * vsync;
        if (interval > target + vsync * 0.5) paceLate++;
        if (++paceDrawn < PACE_WINDOW) return;
        const lateShare = paceLate / paceDrawn;
        paceDrawn = paceLate = 0;
        if (lateShare > PACE_LATE_SHARE && (paceK + 1) * vsync <= PACE_MAX_MS) {
            // A step down that failed straight away doubles the next wait.
            if (paceClean === 0 && paceK > 1) paceBackoff = Math.min(paceBackoff * 2, 16);
            paceK++;
            paceClean = 0;
            paceRetryAt = now + 3000 * paceBackoff;
        } else if (lateShare === 0) {
            paceClean++;
            if (paceK > 1 && now > paceRetryAt) { paceK--; paceClean = 0; }
        } else {
            paceClean = 0;
        }
    }

    function animate(now) {
        frameQueued = false;
        if (paused || !active) return;
        if (!reducedMotion && paceSkip(now)) { schedule(); return; }
        const frameMs = lastTime ? now - lastTime : 16.667;
        const dt = Math.min(frameMs / 16.667, 3); // normalize to ~60fps, cap at 3
        if (!reducedMotion && lastTime) paceVerdict(now, frameMs);
        lastTime = now;

        // Adaptive load shedding, in the order the costs actually rank.
        //
        // RESOLUTION FIRST. Measured at 4x CPU, forcing perfLevel 0.5 for a
        // whole scroll moved the median from 131.9ms to 133.7ms — the halos,
        // trails, bubbles and gradients it sheds are worth nothing, because
        // the page is paint-bound and they are a rounding error against the
        // 5.18 megapixels underneath them. Dropping the backing store one step
        // is worth 30-40% on its own. perfLevel is kept as a second, later
        // step; it is nearly free to keep and it does help a little once the
        // resolution floor is reached.
        //
        // 20 frames of hysteresis each way, and a step at a time, so a single
        // slow patch cannot visibly re-scale the canvas under the reader.
        // Ignore the first stretch entirely. Script parse, style resolution,
        // font swap and the first route render all land in the same window as
        // the opening frames, and they are slow for reasons that have nothing
        // to do with this canvas — but the loop read them as "this device
        // cannot cope" and cost the mesh a resolution step it then kept for
        // the whole visit. That is what made the figure look worse: not the
        // cap, a load burst being mistaken for a weak machine.
        if (warmupFrames > 0) { warmupFrames--; }
        else if (frameMs > CFG.SLOW_FRAME_MS) {
            slowFrames++; fastFrames = 0;
            // scaleMayDrop is false on a desktop — see its declaration.
            // SUSTAINED, not momentary. 8 frames was enough for a scroll-start
            // hitch or a garbage collection to cost the figure a resolution
            // step it never got back inside the same visit. Half a second of
            // genuinely bad frames is the bar now, and recovery below is
            // deliberately slower still.
            if (slowFrames > 30) {
                if (scaleMayDrop && dprStep < CFG.DPR_STEPS.length - 1) {
                    dprStep++; applyRenderScale(); slowFrames = 0;
                }
            }
        } else if (frameMs < CFG.FAST_FRAME_MS) {
            fastFrames++; slowFrames = 0;
            // Recovery is deliberately slow and in the reverse order: the
            // cheap extras come back first, and only a sustained run of
            // healthy frames buys the pixels back.
            if (fastFrames > 240 && dprStep > 0) { dprStep--; applyRenderScale(); fastFrames = 0; }
        } else {
            // CONSECUTIVE, not cumulative. Decaying by one meant a page that
            // ran at a mediocre-but-fine 25ms accumulated slow frames faster
            // than it shed them, and eventually stepped its own resolution
            // down over a long scroll even though it was never actually
            // struggling. Any frame inside the healthy band clears the count.
            slowFrames = 0;
            fastFrames = Math.max(0, fastFrames - 1);
        }

        // Phase easing runs even under reduced motion (it snaps instantly
        // there), so the landing page still shows the correct split state.
        updatePhase(dt);

        // Reduced-motion users get a (mostly) static frame: no drift, slow signals.
        if (!reducedMotion) updateNeurons(dt);

        frameCount++;
        connClock += dt;
        if (connClock >= CFG.CONN_RECALC_INTERVAL || formEdges !== wiredEdges) {
            connClock = 0;
            wiredEdges = formEdges;
            buildConnections();
            cullOrphanSignals();
        }

        if (!reducedMotion) {
            updateSignals(dt);
            updateNumberBubbles(dt);
        }
        render(now);

        // Throttle to ~30fps when motion is reduced (still draw, but cheaper).
        // The frame stays marked as queued across the timeout, so nothing can
        // slip a second loop in while it waits.
        if (reducedMotion) {
            frameQueued = true;
            setTimeout(() => { frameQueued = false; schedule(); }, 33);
        } else {
            schedule();
        }
    }

    // ── Engine API ──
    // What the bootstrap drives, on whichever thread the engine lives. The
    // page itself only ever sees window.NeuralBG, defined further down.
    return {
        init,
        setPhase,
        // Called by the router: true on the landing route, false everywhere
        // else. Going idle paints one last frame so the canvas keeps its
        // texture rather than blanking, then stops the loop entirely — the
        // point is to stop PAINTING, not to hide the mesh.
        setActive(on) {
            const next = !!on;
            if (next === active) return;
            active = next;
            if (active) { lastTime = 0; resetPacing(performance.now()); warmupFrames = 90; schedule(); }
            else render(performance.now());
        },
        setPaused(p) {
            paused = !!p;
            if (!paused) { lastTime = 0; resetPacing(performance.now()); schedule(); }
        },
        setTheme(dark) { darkTheme = !!dark; refreshInk(); },
        resize(w, h, ratio) {
            if (!canvas) return;
            resize(w, h, ratio);
            // Resizing clears the backing store; an idle canvas would stay
            // blank until the next route asked for a frame.
            if (!active) render(performance.now());
        },
        phaseCount: PHASE_STOPS.length,
    };
}


// ════════════════════════════════════════════════════════════════════
// Off the main thread
// ════════════════════════════════════════════════════════════════════
//
// The engine draws from a dedicated Worker wherever the browser can hand it
// the canvas (transferControlToOffscreen + a 2D OffscreenCanvas context), and
// on the main thread everywhere else. Nothing about the drawing changes — it is
// the same engine, the same frame, the same pixels — only the thread it costs.
//
// Why it matters more than any single drawing saving: the page's own scroll
// work runs on the main thread too. Measured at 1440x900, dpr 2, a scroll down
// the landing page spent ~42ms of main-thread time per frame, 37 of them in the
// canvas, so the settle glide (a scrollTo per frame), the scroll -> phase
// mapping and every reveal were all queued behind a frame of drawing. That is
// the latency that reads as the page lagging the wheel. With the engine in a
// worker the main thread only maps scroll to a number and posts it.
//
// The worker is THIS file again: one fetch, already in the HTTP cache, and no
// second copy of the engine to keep in step.

if (IN_WORKER) {
    let engine = null;
    self.onmessage = (e) => {
        const m = e.data || {};
        if (m.type === 'init') {
            m.env.canvas = m.canvas;
            engine = createEngine(m.env);
            engine.init();
            self.postMessage({ type: 'ready', phaseCount: engine.phaseCount });
            return;
        }
        if (!engine) return;
        switch (m.type) {
            case 'phase':  engine.setPhase(m.p); break;
            case 'active': engine.setActive(m.on); break;
            case 'paused': engine.setPaused(m.paused); break;
            case 'theme':  engine.setTheme(m.dark); break;
            case 'resize': engine.resize(m.w, m.h, m.ratio); break;
        }
    };
    return;
}

// ── Main thread: the bootstrap, and the page-facing API ──

// Captured now: currentScript is only set while this script first executes.
const scriptSrc = document.currentScript && document.currentScript.src;
const mqDark = window.matchMedia('(prefers-color-scheme: dark)');
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function isDarkTheme() {
    const attr = document.documentElement.getAttribute('data-theme');
    return attr === 'dark' || (attr !== 'light' && mqDark.matches);
}

// ── A canvas that ignores the phone's toolbars ──
//
// On a phone the address bar slides away as you scroll down and back as you
// scroll up, and every slide fires `resize` with a new innerHeight. Each one
// re-fitted the figure to the new height (it moved and rescaled under the
// reader), reallocated the backing store, and stretched the old bitmap to the
// new CSS size for a frame until the engine caught up — mid-scroll, which is
// exactly when it was seen.
//
// So the canvas is sized to the LARGE viewport — the height with the toolbars
// retracted — from the start. When the toolbars are showing it simply runs
// under them. A height change only counts when the width changes too (a
// rotation, a real window resize) or, on a desktop, when it is not a touch
// screen's toolbar at all.
const touchScreen = window.matchMedia('(pointer: coarse)').matches;
let stableW = 0, stableH = 0;
function largeViewportHeight() {
    let lvh = 0;
    if (window.CSS && CSS.supports && CSS.supports('height', '100lvh')) {
        const probe = document.createElement('div');
        probe.style.cssText = 'position:fixed;top:0;left:0;width:0;height:100lvh;visibility:hidden;pointer-events:none';
        document.body.appendChild(probe);
        lvh = probe.getBoundingClientRect().height;
        probe.remove();
    }
    return Math.max(window.innerHeight, Math.round(lvh));
}
function viewportSize() {
    const w = window.innerWidth, h = window.innerHeight;
    if (w !== stableW || !stableH) {
        stableW = w;
        stableH = touchScreen ? largeViewportHeight() : h;
    } else if (!touchScreen || h > stableH) {
        stableH = h;
    }
    return { w: stableW, h: stableH };
}

// Everything the engine used to read from window and document, read once.
function environment() {
    const size = viewportSize();
    return {
        width: size.w,
        height: size.h,
        deviceRatio: window.devicePixelRatio || 1,
        isMobile: window.matchMedia('(max-width: 768px)').matches,
        reducedMotion,
        dark: isDarkTheme(),
        monoFamily: (getComputedStyle(document.documentElement)
            .getPropertyValue('--font-mono') || 'monospace').trim(),
    };
}

const canOffload = !!scriptSrc
    && typeof Worker === 'function'
    && typeof HTMLCanvasElement !== 'undefined'
    && typeof HTMLCanvasElement.prototype.transferControlToOffscreen === 'function'
    && typeof OffscreenCanvasRenderingContext2D !== 'undefined';

// What the page last asked for, so whichever backend ends up drawing — or a
// fallback that replaces a worker that never started — begins in that state.
const wanted = { phase: 0, active: false };
let backend = null;

// The element's CSS size. The engine cannot set it: in a worker it holds an
// OffscreenCanvas, which has no style.
function sizeElement(el) {
    el.style.width = stableW + 'px';
    el.style.height = stableH + 'px';
}

function startOnMainThread(el) {
    const env = environment();
    env.canvas = el;
    const engine = createEngine(env);
    engine.init();
    if (wanted.phase) engine.setPhase(wanted.phase);
    engine.setActive(wanted.active);
    api.phaseCount = engine.phaseCount;
    api.thread = 'main';
    return engine;
}

function startInWorker(el) {
    const worker = new Worker(scriptSrc);
    let off;
    try { off = el.transferControlToOffscreen(); }
    catch (err) { worker.terminate(); return null; }
    worker.postMessage({ type: 'init', canvas: off, env: environment() }, [off]);
    let ready = false;
    worker.onmessage = (e) => {
        if (e.data && e.data.type === 'ready') { ready = true; api.phaseCount = e.data.phaseCount; }
    };
    // A worker that fails to START (blocked, 404, a throw during init) has
    // already taken the canvas with it — a transferred canvas cannot be drawn
    // from this side again. A fresh element takes its place and the engine runs
    // here instead, so the mesh is never simply missing.
    worker.onerror = (e) => {
        if (ready) return;
        if (e && e.preventDefault) e.preventDefault();
        worker.terminate();
        const fresh = el.cloneNode(false);
        el.replaceWith(fresh);
        sizeElement(fresh);
        backend = startOnMainThread(fresh);
    };
    api.thread = 'worker';
    const post = (m) => worker.postMessage(m);
    return {
        setPhase(p) { post({ type: 'phase', p }); },
        setActive(on) { post({ type: 'active', on }); },
        setPaused(p) { post({ type: 'paused', paused: p }); },
        setTheme(dark) { post({ type: 'theme', dark }); },
        resize(w, h, ratio) { post({ type: 'resize', w, h, ratio }); },
    };
}

function start() {
    const el = document.getElementById('neural-bg');
    if (!el) return;
    viewportSize();
    sizeElement(el);
    if (canOffload) {
        try { backend = startInWorker(el); } catch (err) { backend = null; }
    }
    if (!backend) backend = startOnMainThread(document.getElementById('neural-bg'));

    let lastW = stableW, lastH = stableH, lastRatio = window.devicePixelRatio || 1;
    window.addEventListener('resize', () => {
        const { w, h } = viewportSize();
        const ratio = window.devicePixelRatio || 1;
        // A toolbar sliding lands here and changes nothing; only a real change
        // of size or ratio reaches the engine, which clears the canvas.
        if (w === lastW && h === lastH && ratio === lastRatio) return;
        lastW = w; lastH = h; lastRatio = ratio;
        const cur = document.getElementById('neural-bg');
        if (cur) sizeElement(cur);
        backend.resize(w, h, ratio);
    });
    document.addEventListener('visibilitychange', () => backend.setPaused(document.hidden));
    const pushTheme = () => backend.setTheme(isDarkTheme());
    new MutationObserver(pushTheme).observe(document.documentElement,
        { attributes: true, attributeFilter: ['data-theme'] });
    if (mqDark.addEventListener) mqDark.addEventListener('change', pushTheme);
    else if (mqDark.addListener) mqDark.addListener(pushTheme);
}

// ── Public API ──
// The landing page drives `setPhase` from scroll position; every other route
// resets to phase 0 so the mesh returns to its normal full state. The calls are
// the same whichever thread draws; in a worker they are posted, not run.
const api = window.NeuralBG = {
    setPhase(p) {
        wanted.phase = p;
        if (backend) backend.setPhase(p);
    },
    reset() {
        wanted.phase = 0;
        if (backend) backend.setPhase(0);
    },
    setActive(on) {
        wanted.active = !!on;
        if (backend) backend.setActive(!!on);
    },
    // Filled in once an engine exists; nothing in the page reads it.
    phaseCount: undefined,
    reducedMotion,
    // 'worker' or 'main' — which thread is drawing. For diagnostics and tests.
    thread: null,
};

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
} else {
    start();
}
})();
