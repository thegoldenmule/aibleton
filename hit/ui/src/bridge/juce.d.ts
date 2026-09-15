// The object JUCE injects into the page when native integration is on.
// The npm package defines a placeholder when it is missing (a plain browser).
interface JuceBackend {
  addEventListener(eventId: string, fn: (payload: unknown) => void): number;
  removeEventListener(id: number): void;
  emitEvent(eventId: string, object: unknown): void;
}

interface JuceGlobal {
  backend: JuceBackend;
  initialisationData?: Record<string, unknown[]>;
  postMessage?: (message: string) => void;
}

declare global {
  interface Window {
    __JUCE__?: JuceGlobal;
  }
}

export {};
