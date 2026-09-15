// Flashes on each hit: a fresh element per pulse restarts the CSS animation, no state needed.
export function Led({ pulse, open }: { pulse: number; open: boolean }) {
  return <span key={pulse} className={`led ${pulse > 0 ? "flash" : ""} ${open ? "open" : ""}`} title={open ? "gate open" : "gate closed"} />;
}
