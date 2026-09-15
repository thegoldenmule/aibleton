import type { ReactNode } from "react";

export function Section({ title, children, right, className }: { title: string; children: ReactNode; right?: ReactNode; className?: string }) {
  return (
    <section className={`section ${className ?? ""}`}>
      <header className="section-head">
        <h2>{title}</h2>
        {right}
      </header>
      <div className="section-body">{children}</div>
    </section>
  );
}
