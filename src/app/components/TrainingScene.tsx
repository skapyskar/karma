import { TrainingFigure } from "./TrainingMascot";
import type { SceneReaction } from "./MascotScene";

const circuits = {
  "today-skar": { label: "Strength studio: Scout presses a barbell while Skar lifts a kettlebell", height: 320,
    stations: [["welcome", 45, 50, .86, "blink"], ["working", 200, 15, .88, "grump"]] },
  "focus-skar": { label: "Focus studio: Tock does incline push-ups and Skar trains to the beat", height: 307,
    stations: [["listen", 22, 31, .85, "beat"], ["sleeping", 214, 66, .78, "blink"]] },
  "fam-skar": { label: "Team circuit: Pip skips rope, Link and Loop train together, and Scout presses a barbell", height: 246,
    stations: [["firefly", -11, 13, .72, "blink"], ["working", 264, -12, .74, "clock"], ["team", 112, 36, .74, "blink"]] },
} as const;
export type CircuitRole = keyof typeof circuits;
export const circuitLabel = (role: CircuitRole) => circuits[role].label;

/** A shared training floor, bleacher marks and station equipment; no external images. */
function TrainingFloor({ height }: { height: number }) {
  return <g aria-hidden="true" pointerEvents="none" transform={`translate(0 ${height - 58})`}>
    <path d="M16 31 121 -3 445 2 467 12 356 50 40 48Z" fill="#213b3d" opacity=".92" />
    <path d="M26 33 122 2 435 6 351 39Z" fill="#345656"/>
    <path d="m53 36 84-27m32 29 82-27m37 30 84-27" fill="none" stroke="#79a29a" opacity=".65" strokeWidth="2" />
    <path d="m43 43 22-7m-9 8 22-7m-9 8 22-7" fill="none" stroke="#dbed8c" strokeWidth="3" strokeLinecap="round" />
    <path d="m364 43 87-29" fill="none" stroke="#ff986f" strokeWidth="3" strokeLinecap="round" />
  </g>;
}

export default function TrainingScene({ role, className, interactive = false, onTap, reaction, replay = 0 }: {
  role: CircuitRole; className?: string; interactive?: boolean;
  onTap?: (action: SceneReaction) => void; reaction?: SceneReaction | null; replay?: number;
}) {
  const circuit = circuits[role];
  return <svg className={className} viewBox={`0 0 480 ${circuit.height}`}
    width="480" height={circuit.height} preserveAspectRatio={role === "today-skar" ? "xMaxYMax meet" : "xMidYMax meet"}
    role={interactive ? undefined : "img"} aria-hidden={interactive || undefined}
    aria-label={interactive ? undefined : circuit.label}>
    <TrainingFloor height={circuit.height} />
    {circuit.stations.map(([pose, x, y, scale, action]) => <g key={pose} transform={`translate(${x} ${y}) scale(${scale})`}>
      <g key={reaction === action ? replay : "idle"} className={reaction === action ? "karma-training-cheer" : undefined}>
        <TrainingFigure pose={pose} />
      </g>
      {interactive && <rect x="24" y="30" width="270" height="248" fill="transparent" className="field-mascot-hotspot"
        onClick={event => { event.stopPropagation(); onTap?.(action); }} />}
    </g>)}
  </svg>;
}
