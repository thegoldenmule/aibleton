import { useEffect, useRef } from "react";

// Input level (dB) as a bar, drawn imperatively at 30 Hz from the meter event.
export function Meter({ peakDb, envDb, openDb }: { peakDb: number; envDb: number; openDb: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const envRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const pct = (db: number) => `${Math.max(0, Math.min(100, ((db + 60) / 60) * 100))}%`;
    if (ref.current) ref.current.style.width = pct(peakDb);
    if (envRef.current) envRef.current.style.width = pct(envDb);
  }, [peakDb, envDb]);
  const thr = Math.max(0, Math.min(100, ((openDb + 60) / 60) * 100));
  return (
    <div className="meter" title="input peak (top), band envelope (bottom), open threshold (tick)">
      <div className="meter-track">
        <div ref={ref} className="meter-fill peak" />
      </div>
      <div className="meter-track">
        <div ref={envRef} className="meter-fill env" />
        <div className="meter-thr" style={{ left: `${thr}%` }} />
      </div>
    </div>
  );
}
