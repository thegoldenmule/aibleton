import { useCallback, useRef } from "react";
import type { ParamId } from "../../bridge/ids.ts";
import { useSlider } from "../../bridge/bridge.ts";
import { formatValue } from "../../bridge/format.ts";

interface Props {
  id: ParamId;
  name: string;
  size?: number;
  format?: (value: number) => string;
}

const SWEEP = 270;
const START = 135; // degrees, clockwise from 12 o'clock: 7 o'clock

function arc(cx: number, cy: number, r: number, fromDeg: number, toDeg: number): string {
  const a0 = ((fromDeg - 90) * Math.PI) / 180;
  const a1 = ((toDeg - 90) * Math.PI) / 180;
  const x0 = cx + r * Math.cos(a0), y0 = cy + r * Math.sin(a0);
  const x1 = cx + r * Math.cos(a1), y1 = cy + r * Math.sin(a1);
  const large = toDeg - fromDeg > 180 ? 1 : 0;
  return `M ${x0} ${y0} A ${r} ${r} 0 ${large} 1 ${x1} ${y1}`;
}

// A knob: vertical drag, 200 px for the full range, shift for fine, double-click
// resets to the middle of the range (the host owns the true default).
export function Knob({ id, name, size = 40, format }: Props) {
  const s = useSlider(id);
  const drag = useRef<{ y: number; norm: number } | null>(null);

  const onPointerDown = useCallback(
    (e: React.PointerEvent<SVGSVGElement>) => {
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = { y: e.clientY, norm: s.norm };
      s.begin();
    },
    [s],
  );
  const onPointerMove = useCallback(
    (e: React.PointerEvent<SVGSVGElement>) => {
      if (!drag.current) return;
      const px = e.shiftKey ? 1200 : 200;
      s.setNorm(drag.current.norm + (drag.current.y - e.clientY) / px);
    },
    [s],
  );
  const onPointerUp = useCallback(
    (e: React.PointerEvent<SVGSVGElement>) => {
      if (!drag.current) return;
      drag.current = null;
      e.currentTarget.releasePointerCapture(e.pointerId);
      s.end_();
    },
    [s],
  );
  const onDoubleClick = useCallback(() => {
    s.begin();
    s.setNorm(0.5);
    s.end_();
  }, [s]);
  const onWheel = useCallback(
    (e: React.WheelEvent<SVGSVGElement>) => {
      s.setNorm(s.norm - e.deltaY / (e.shiftKey ? 6000 : 1000));
    },
    [s],
  );

  const c = size / 2, r = size / 2 - 4;
  const to = START + SWEEP * s.norm;
  return (
    <div className="knob" title={name}>
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onDoubleClick={onDoubleClick}
        onWheel={onWheel}
        style={{ cursor: "ns-resize", touchAction: "none" }}
      >
        <path d={arc(c, c, r, START, START + SWEEP)} stroke="var(--line)" strokeWidth={3} fill="none" strokeLinecap="round" />
        {s.norm > 0.001 && (
          <path d={arc(c, c, r, START, to)} stroke="var(--accent)" strokeWidth={3} fill="none" strokeLinecap="round" />
        )}
        <circle cx={c} cy={c} r={r - 6} fill="var(--panel-2)" stroke="var(--line)" />
        <line
          x1={c}
          y1={c}
          x2={c + (r - 6) * Math.cos(((to - 90) * Math.PI) / 180)}
          y2={c + (r - 6) * Math.sin(((to - 90) * Math.PI) / 180)}
          stroke="var(--text)"
          strokeWidth={2}
          strokeLinecap="round"
        />
      </svg>
      <div className="knob-value">{format ? format(s.value) : formatValue(s.value, s.label)}</div>
      <div className="knob-name">{name}</div>
    </div>
  );
}
