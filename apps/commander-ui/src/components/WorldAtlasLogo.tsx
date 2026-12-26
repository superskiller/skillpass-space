import React from "react";

interface WorldAtlasLogoProps {
  size?: number;
  className?: string;
}

/**
 * Canonical WorldAtlasOfAI globe mark (matching worldatlasofai.com/favicon.svg)
 * with scoped gradient/clipPath IDs so multiple instances render cleanly.
 */
export const WorldAtlasLogo: React.FC<WorldAtlasLogoProps> = ({ size = 20, className = "" }) => {
  const uid = React.useId().replace(/:/g, "");
  const ringId = `wa-ring-${uid}`;
  const oceanId = `wa-ocean-${uid}`;
  const clipId = `wa-clip-${uid}`;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 100 100"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={ringId} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#f59e0b" />
          <stop offset="22%" stopColor="#f97316" />
          <stop offset="42%" stopColor="#ef4444" />
          <stop offset="62%" stopColor="#7c3aed" />
          <stop offset="80%" stopColor="#2563eb" />
          <stop offset="100%" stopColor="#10b981" />
        </linearGradient>
        <radialGradient id={oceanId} cx="38%" cy="32%" r="74%">
          <stop offset="0%" stopColor="#ffffff" />
          <stop offset="100%" stopColor="#f1f5f9" />
        </radialGradient>
        <clipPath id={clipId}>
          <circle cx="50" cy="50" r="36.5" />
        </clipPath>
      </defs>
      <circle cx="50" cy="50" r="45.5" fill="#ffffff" stroke={`url(#${ringId})`} strokeWidth="6" />
      <g clipPath={`url(#${clipId})`}>
        <circle cx="50" cy="50" r="36.5" fill={`url(#${oceanId})`} />
        <path d="M35,17 L41,15 L44,19 L40,24 L36,22 Z" fill="#10b981" stroke="#e2e8f0" strokeWidth="0.7" strokeLinejoin="round" />
        <path d="M13,27 L19,22 L28,20 L35,23 L38,28 L34,34 L36,37 L33,40 L30,39 L28,43 L25,42 L26,46 L23,46 L19,41 L16,35 L12,32 Z" fill="#10b981" stroke="#e2e8f0" strokeWidth="0.7" strokeLinejoin="round" />
        <path d="M27,48 L33,48 L38,53 L40,59 L37,65 L33,73 L30,79 L28,77 L27,69 L25,60 L24,53 Z" fill="#facc15" stroke="#e2e8f0" strokeWidth="0.7" strokeLinejoin="round" />
        <path d="M46.5,27 L48.2,26.5 L49,29 L47.2,30 Z" fill="#2563eb" stroke="#e2e8f0" strokeWidth="0.7" strokeLinejoin="round" />
        <path d="M49,21 L54,17 L59,18 L60,23 L57,25 L61,27 L60,33 L56,34 L54,38 L52.5,38 L52,34 L48.5,35 L46.5,34 L46.5,31 L49.5,29 L49.5,25 Z" fill="#2563eb" stroke="#e2e8f0" strokeWidth="0.7" strokeLinejoin="round" />
        <path d="M45,39 L53,39 L59,41 L61,46 L65,50 L62,55 L59,63 L56,72 L52,73 L49,66 L48,58 L44,54 L42,48 L43,43 Z" fill="#f97316" stroke="#e2e8f0" strokeWidth="0.7" strokeLinejoin="round" />
        <path d="M62.5,61 L64.5,61 L64,67 L62,66 Z" fill="#f97316" stroke="#e2e8f0" strokeWidth="0.7" strokeLinejoin="round" />
        <path d="M60,20 L70,18 L81,22 L88,28 L87,34 L82,36 L83,42 L79,45 L76,51 L73,50 L72,44 L69,49 L66,48 L65,41 L62,44 L59,40 L61,35 L58,31 L60,25 Z" fill="#ef4444" stroke="#e2e8f0" strokeWidth="0.7" strokeLinejoin="round" />
        <path d="M84.5,34 L86.5,32.5 L87,36 L85,38 Z" fill="#ef4444" stroke="#e2e8f0" strokeWidth="0.7" strokeLinejoin="round" />
        <path d="M74,54 L80,55 L79,57.5 L73,56.5 Z" fill="#ef4444" stroke="#e2e8f0" strokeWidth="0.7" strokeLinejoin="round" />
        <path d="M74,62 L81,60 L86,64 L85,71 L80,74 L74,72 L72,67 Z" fill="#7c3aed" stroke="#e2e8f0" strokeWidth="0.7" strokeLinejoin="round" />
        <path d="M81,76 L83,76 L82.5,78 L80.5,77.5 Z" fill="#7c3aed" stroke="#e2e8f0" strokeWidth="0.7" strokeLinejoin="round" />
      </g>
      <circle cx="50" cy="50" r="36.5" fill="none" stroke="#0f172a" strokeOpacity="0.08" strokeWidth="1" />
    </svg>
  );
};
