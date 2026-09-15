// Value display for knobs, by unit label.
export function formatValue(value: number, label: string): string {
  switch (label) {
    case "Hz":
      return value >= 1000 ? `${(value / 1000).toFixed(value >= 10000 ? 1 : 2)} kHz` : `${value.toFixed(value < 100 ? 1 : 0)} Hz`;
    case "ms":
      return value >= 1000 ? `${(value / 1000).toFixed(2)} s` : `${value.toFixed(value < 10 ? 1 : 0)} ms`;
    case "dB":
      return `${value.toFixed(1)} dB`;
    case "%":
      return `${Math.round(value)} %`;
    case "st":
      return `${value > 0 ? "+" : ""}${Math.round(value)} st`;
    case "x":
      return `${value.toFixed(1)}×`;
    default:
      return Number.isInteger(value) ? String(value) : value.toFixed(2);
  }
}

const names = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
export function noteName(midi: number): string {
  const n = Math.round(midi);
  return `${names[((n % 12) + 12) % 12]}${Math.floor(n / 12) - 2}`;
}
