// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Atharv Remeshan. Part of Better Search: see LICENSE, and NOTICE for the additional terms.

// The Update page's figure: an isometric hairline drawing (after the iso-glow
// skill) of the release server sending an update down a wire to this computer.
// It follows the real update state; only what is live takes the red accent.

export type FigureState = "idle" | "checking" | "latest" | "available" | "downloading" | "installing" | "error";

// Isometric kernel: +x down-right, +y down-left, +z up.
const C = Math.cos(Math.PI / 6);
const S = Math.sin(Math.PI / 6);
type V3 = [number, number, number];
const P = (x: number, y: number, z: number): [number, number] => [(x - y) * C, (x + y) * S - z];
const D = P; // no offset: the viewBox does the framing
const plane = (o: V3, u: V3, v: V3) => {
  const [ox, oy] = P(...o);
  const [ux, uy] = D(...u);
  const [vx, vy] = D(...v);
  return `matrix(${ux} ${uy} ${vx} ${vy} ${ox} ${oy})`;
};
const TOP = (x: number, y: number, z: number) => plane([x, y, z], [1, 0, 0], [0, 1, 0]);
const FRONT = (x: number, y: number, z: number) => plane([x, y, z], [1, 0, 0], [0, 0, -1]);
const SIDE = (x: number, y: number, z: number) => plane([x, y, z], [0, -1, 0], [0, 0, -1]);
const pts = (list: V3[]) => list.map((p) => P(...p).map((n) => n.toFixed(2)).join(" "));
const line = (list: V3[]) => "M" + pts(list).join(" L");

/** A box's three visible faces, back to front. */
function Box({ at: [x, y, z], size: [w, d, h], top = "face top" }: { at: V3; size: V3; top?: string }) {
  return (
    <>
      <rect className={top} transform={TOP(x, y, z + h)} width={w} height={d} />
      <rect className="face" transform={FRONT(x, y + d, z + h)} width={w} height={h} />
      <rect className="face side" transform={SIDE(x + w, y + d, z + h)} width={d} height={h} />
    </>
  );
}

// Everything the frame must hold, the tallest points included.
const FRAME: V3[] = [
  [0, 0, 0], [290, 0, 0], [0, 130, 0], [290, 130, 0], [0, 0, 6], [290, 0, 6],
  [20, 30, 96], [80, 30, 96], [195, 60, 84], [265, 60, 84],
];
const VIEWBOX = (() => {
  const xy = FRAME.map((p) => P(...p));
  const xs = xy.map((p) => p[0]);
  const ys = xy.map((p) => p[1]);
  const pad = 8;
  const x0 = Math.min(...xs) - pad;
  const y0 = Math.min(...ys) - pad;
  return `${x0.toFixed(1)} ${y0.toFixed(1)} ${(Math.max(...xs) - x0 + pad).toFixed(1)} ${(Math.max(...ys) - y0 + pad).toFixed(1)}`;
})();

// Server front face to the monitor's stand, along the plate.
const WIRE = line([
  [50, 70, 6],
  [50, 84, 6],
  [230, 84, 6],
  [230, 74, 6],
]);

const CSS = `
.uf { --line: #3a3a3e; --detail: #26262a; --face: #0b0b0c; --top: #111113; --glass: #060607;
      --accent: #ef4444; --accent-hi: #fca5a5; }
.uf * { vector-effect: non-scaling-stroke; }
.uf .face { fill: var(--face); stroke: var(--line); stroke-width: 1; stroke-linejoin: round; }
.uf .face.top { fill: var(--top); }
.uf .face.side { fill: #090909; }
.uf .detail { fill: none; stroke: var(--detail); stroke-width: 1; }
.uf .bay { fill: var(--glass); stroke: var(--line); stroke-width: 1; }
.uf .glass { fill: var(--glass); stroke: var(--line); stroke-width: 1; transition: fill .4s, stroke .4s; }
.uf .glass.hot { fill: color-mix(in srgb, var(--accent) 22%, var(--glass)); stroke: var(--accent); }
.uf .halo { fill: var(--accent); opacity: 0; transition: opacity .4s; }
.uf .halo.hot { opacity: .35; }
.uf .led { fill: #1c1c1f; stroke: var(--line); stroke-width: 1; transition: fill .3s; }
.uf .led.hot { fill: var(--accent-hi); stroke: var(--accent); }
.uf .led.blink { animation: uf-blink 1s steps(1) infinite; }
.uf .wire { fill: none; stroke: #2e2e32; stroke-width: 1.5; stroke-linejoin: round; transition: stroke .4s; }
.uf .wire.hot { stroke: color-mix(in srgb, var(--accent) 55%, #2e2e32); }
.uf .pulse { fill: none; stroke: var(--accent-hi); stroke-width: 2.5; stroke-linecap: round;
             stroke-dasharray: 70 930; stroke-dashoffset: 70; animation: uf-run 1.3s linear infinite; }
.uf .scr { fill: none; stroke: #3f3f46; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; }
.uf .scr.hot { stroke: var(--accent-hi); }
.uf .track { fill: #18181b; }
.uf .fill { fill: var(--accent); transition: width .3s; }
.uf .dot { fill: var(--accent-hi); animation: uf-blink 1.2s steps(1) infinite; }
@keyframes uf-run { to { stroke-dashoffset: -930; } }
@keyframes uf-blink { 50% { opacity: .15; } }
@media (prefers-reduced-motion: reduce) { .uf .pulse, .uf .led.blink, .uf .dot { animation: none; } }
`;

export function UpdateFigure({ state, percent }: { state: FigureState; percent: number | null }) {
  const serverLit = state === "available" || state === "downloading" || state === "installing";
  const flowing = state === "checking" || state === "downloading";
  const screenLit = state === "installing";
  const progress = state === "installing" ? 1 : state === "downloading" ? (percent ?? 0) / 100 : 0;

  return (
    <svg
      className="uf mx-auto block h-auto w-full max-w-[340px]"
      viewBox={VIEWBOX}
      role="img"
      aria-label="The update server sending an update down a wire to this computer."
    >
      <style>{CSS}</style>
      <defs>
        <filter id="uf-glow" filterUnits="userSpaceOnUse" x="-400" y="-400" width="1200" height="1200">
          <feGaussianBlur stdDeviation="2.2" result="b" />
          <feMerge>
            <feMergeNode in="b" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
        <filter id="uf-bloom" filterUnits="userSpaceOnUse" x="-400" y="-400" width="1200" height="1200">
          <feGaussianBlur stdDeviation="10" />
        </filter>
      </defs>

      {/* Ground plate, with an inset line. */}
      <Box at={[0, 0, 0]} size={[290, 130, 6]} />
      <rect className="detail" transform={TOP(0, 0, 6)} x={8} y={8} width={274} height={114} rx={6} />

      {/* Release server: drive bays on the front, vents on the side, a light when an update is waiting. */}
      <Box at={[20, 30, 6]} size={[60, 40, 90]} />
      <g transform={FRONT(20, 70, 96)}>
        {[10, 26, 42, 58].map((y, i) => (
          <g key={y}>
            <rect className="bay" x={7} y={y} width={46} height={11} rx={1.5} />
            <line className="detail" x1={11} y1={y + 5.5} x2={34} y2={y + 5.5} />
            <circle
              className={`led ${serverLit && i === 0 ? "hot" : ""} ${state === "checking" && i === 0 ? "hot blink" : ""}`}
              filter={serverLit && i === 0 ? "url(#uf-glow)" : undefined}
              cx={46}
              cy={y + 5.5}
              r={2}
            />
          </g>
        ))}
      </g>
      <g transform={SIDE(80, 70, 96)}>
        {[8, 13, 18, 23, 28, 33].map((u) => (
          <line key={u} className="detail" x1={u} y1={12} x2={u} y2={74} />
        ))}
      </g>
      <rect className="detail" transform={TOP(20, 30, 96)} x={6} y={6} width={48} height={28} rx={2} />

      {/* The wire, and the light travelling down it while there's traffic. */}
      <path className={`wire ${flowing || serverLit ? "hot" : ""}`} d={WIRE} />
      {flowing && <path className="pulse" d={WIRE} pathLength={1000} filter="url(#uf-glow)" />}

      {/* This computer: stand, monitor, keyboard. */}
      <Box at={[222, 62, 6]} size={[16, 12, 20]} />
      <Box at={[195, 60, 26]} size={[70, 10, 58]} />
      <rect
        className={`halo ${screenLit ? "hot" : ""}`}
        transform={FRONT(195, 70, 84)}
        x={0}
        y={0}
        width={70}
        height={48}
        filter="url(#uf-bloom)"
      />
      <g transform={FRONT(195, 70, 84)}>
        <rect
          className={`glass ${screenLit || serverLit ? "hot" : ""}`}
          filter={screenLit ? "url(#uf-glow)" : undefined}
          x={4}
          y={4}
          width={62}
          height={44}
          rx={2}
        />
        {(state === "available" || state === "downloading") && (
          <path className="scr hot" d="M35 11 V25 M29.5 19.5 L35 25 L40.5 19.5" filter="url(#uf-glow)" />
        )}
        {state === "latest" && <path className="scr hot" d="M27.5 24 L33 29.5 L43 17.5" filter="url(#uf-glow)" />}
        {state === "checking" &&
          [27, 35, 43].map((cx, i) => (
            <circle key={cx} className="dot" cx={cx} cy={24} r={2} style={{ animationDelay: `${i * 0.2}s` }} />
          ))}
        {(state === "idle" || state === "error") && <path className="scr" d="M27 24 H43" />}
        {(state === "downloading" || state === "installing") && (
          <>
            <rect className="track" x={12} y={36} width={46} height={3} rx={1.5} />
            <rect className="fill" x={12} y={36} width={46 * progress} height={3} rx={1.5} filter="url(#uf-glow)" />
          </>
        )}
        <circle className="led" cx={35} cy={53} r={1.2} />
      </g>
      <Box at={[200, 92, 6]} size={[60, 22, 3]} />
      <g transform={TOP(200, 92, 9)}>
        {[5, 10, 15].map((y) => (
          <line key={y} className="detail" x1={5} y1={y} x2={55} y2={y} />
        ))}
      </g>
    </svg>
  );
}
