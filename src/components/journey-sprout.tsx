import { useId } from "react";

import type { SproutStage } from "@/lib/sprout-stage";

/**
 * A semente dourada da RISE (Onda 4). Cada pilar é uma fase da planta:
 * 1 brota · 2 folhas · 3 caule firme · 4 a estrela acende.
 * Desenho em SVG (~2 KB): substitui imagem pesada e respeita prefers-reduced-motion.
 */
export function JourneySprout({
  stage,
  size = 200,
  animate = true,
  label,
}: {
  stage: SproutStage;
  size?: number;
  animate?: boolean;
  label?: string;
}) {
  const raw = useId().replace(/:/g, "");
  const glow = `sg-${raw}`;
  const leaf = `sl-${raw}`;
  const halo = `sh-${raw}`;
  return (
    <svg
      className={`journey-sprout journey-sprout--s${stage}${animate ? " is-growing" : ""}`}
      viewBox="0 0 230 220"
      width={size}
      height={Math.round(size * 0.956)}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      <defs>
        <filter id={glow} x="-50%" y="-50%" width="200%" height="200%">
          <feGaussianBlur stdDeviation="2.2" result="b" />
          <feMerge>
            <feMergeNode in="b" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
        <linearGradient id={leaf} x1="0" y1="1" x2="1" y2="0">
          <stop offset="0" style={{ stopColor: "var(--sprout-accent)", stopOpacity: 0.45 }} />
          <stop offset="1" style={{ stopColor: "var(--sprout-accent)", stopOpacity: 0.08 }} />
        </linearGradient>
        <radialGradient id={halo}>
          <stop offset="0" style={{ stopColor: "var(--sprout-accent)", stopOpacity: 0.4 }} />
          <stop offset="1" style={{ stopColor: "var(--sprout-accent)", stopOpacity: 0 }} />
        </radialGradient>
      </defs>
      <circle className="journey-sprout__halo" cx="128" cy="178" r="72" fill={`url(#${halo})`} />
      <path className="journey-sprout__ground" d="M10 190 C 70 172, 160 172, 222 186" />
      <path
        className="journey-sprout__ground"
        d="M30 204 C 90 192, 150 192, 210 202"
        opacity=".5"
      />
      <ellipse className="journey-sprout__seed" cx="128" cy="181" rx="7" ry="4.5" />
      <g filter={`url(#${glow})`}>
        <path
          className="journey-sprout__stem"
          d="M128 180 C 127 150, 132 120, 128 92 C 125 70, 129 52, 128 38"
        />
        <path
          className="journey-sprout__leaf journey-sprout__leaf--1"
          fill={`url(#${leaf})`}
          d="M127 140 C 104 140, 84 128, 76 112 C 98 110, 118 120, 127 140 Z"
        />
        <path
          className="journey-sprout__leaf journey-sprout__leaf--2"
          fill={`url(#${leaf})`}
          d="M129 116 C 150 112, 168 96, 172 78 C 150 80, 133 96, 129 116 Z"
        />
        <path
          className="journey-sprout__leaf journey-sprout__leaf--3"
          fill={`url(#${leaf})`}
          d="M128 86 C 112 82, 102 68, 102 54 C 117 60, 126 72, 128 86 Z"
        />
        <path
          className="journey-sprout__leaf journey-sprout__leaf--4"
          fill={`url(#${leaf})`}
          d="M129 66 C 142 60, 150 48, 150 36 C 138 40, 131 52, 129 66 Z"
        />
        <path
          className="journey-sprout__star"
          d="M128 16 L131 29 L144 32 L131 35 L128 48 L125 35 L112 32 L125 29 Z"
        />
      </g>
    </svg>
  );
}
