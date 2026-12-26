import { useId } from "react";

export type SceneReaction = "blink" | "grump" | "beat" | "clock";
export const characterArtwork = {
  "today-skar": { src: "/theme-art/characters/today-skar-scout.webp", width: 1536, height: 1024, frameHeight: 320 },
  "focus-skar": { src: "/theme-art/characters/focus-tock-skar.webp", width: 1568, height: 1003, frameHeight: 307 },
  "fam-skar": { src: "/theme-art/characters/fam-group.webp", width: 1752, height: 897, frameHeight: 246 },
} as const;
type Role = keyof typeof characterArtwork;

type Eye = [x: number, y: number, paint: string, angle?: number];
const todaySkar: Eye[] = [[162, 141, "#b5d394", 2], [214, 133, "#b7d497", 2]];
const todayScout: Eye[] = [[269, 122, "#e5a15c", 11], [327, 136, "#e4a359", 11]];
const focusTock: Eye[] = [[273, 115, "#c1d991", 19], [322, 125, "#c1d792", 14]];
const famLink: Eye[] = [[198, 151, "#bfd58c"], [230, 149, "#bad384"]];
const famScout: Eye[] = [[304, 100, "#e69c54", 11], [352, 110, "#e39b53", 9]];

function EyeFrame({ eyes, grumpy = false }: { eyes: Eye[]; grumpy?: boolean }) {
  return eyes.map(([x, y, paint, angle = 0], index) => <g key={x} transform={`translate(${x} ${y}) rotate(${angle})`}>
    <ellipse rx="9.5" ry="14" fill={paint} />
    <path d={grumpy && index === 0 ? "M-7 -3 Q0 -2 6 3" : grumpy ? "M-6 3 Q0 -1 7 -3" : "M-6 1 Q0 7 6 1"}
      fill="none" stroke="#243321" strokeWidth="2.8" strokeLinecap="round" />
  </g>);
}

export default function MascotScene({ role, reaction, replay, onTap }: {
  role: Role; reaction: SceneReaction | null; replay: number; onTap: (reaction: SceneReaction) => void;
}) {
  const id = useId();
  const { src, frameHeight } = characterArtwork[role];
  const head = "M73 25 L135 1 L206 7 L239 31 L264 64 L250 101 L242 136 L221 155 Q162 183 105 170 L77 151 L65 115 L67 76 Z";
  const moving = role === "focus-skar" && reaction === "beat";
  const blink = reaction === "blink";
  const grumpy = reaction === "grump";
  const tapZone = (x: number, width: number, action: SceneReaction) =>
    <rect x={x} y="0" width={width} height={frameHeight} fill="transparent" className="field-mascot-hotspot"
      onClick={event => { event.stopPropagation(); onTap(action); }} />;

  return <svg viewBox={`0 0 480 ${frameHeight}`} preserveAspectRatio={role === "today-skar" ? "xMaxYMax meet" : "xMidYMax meet"}
    aria-hidden="true" className="field-mascot-frame">
    {role === "focus-skar" && <defs>
      <clipPath id={`${id}-head`}><path d={head} /></clipPath>
      <mask id={`${id}-body`} maskUnits="userSpaceOnUse" x="0" y="0" width="480" height={frameHeight}>
        <rect width="480" height={frameHeight} fill="white" />
        <path d={head} fill="black" />
      </mask>
    </defs>}
    <image href={src} width="480" height={frameHeight} mask={moving ? `url(#${id}-body)` : undefined} />
    {role === "today-skar" && <>
      <g key={blink ? `blink-${replay}` : "idle-skar"} className={blink ? "field-eye-blink" : "field-eye-idle"}>
        <EyeFrame eyes={todaySkar} />
      </g>
      <g key={grumpy ? `grump-${replay}` : "idle-scout"} className={grumpy ? "field-eye-grump" : "field-eye-idle field-eye-stagger"}>
        <EyeFrame eyes={todayScout} grumpy={grumpy} />
        {grumpy && <g fill="none" stroke="#bd632b" strokeLinecap="round">
          <path d="M259 107 L278 114 M317 126 L338 118" strokeWidth="4" />
          <path d="M366 99 l7 -6 m-3 14 l9 -1" stroke="#ef6b63" strokeWidth="3" />
        </g>}
      </g>
      {tapZone(20, 218, "blink")}
      {tapZone(238, 226, "grump")}
    </>}
    {role === "focus-skar" && <>
      {moving && <g key={replay} className="field-mascot-nod">
        <image href={src} width="480" height={frameHeight} clipPath={`url(#${id}-head)`} />
      </g>}
      <g key={blink ? replay : "idle-tock"} className={blink ? "field-eye-blink" : "field-eye-idle field-eye-stagger"}>
        <EyeFrame eyes={focusTock} />
      </g>
      {moving && <text x="50" y="87" className="field-mascot-note">♪</text>}
      {tapZone(30, 217, "beat")}
      {tapZone(247, 212, "blink")}
    </>}
    {role === "fam-skar" && <>
      <g key={blink ? replay : "idle-family"} className={blink ? "field-eye-blink" : "field-eye-idle"}>
        <EyeFrame eyes={famLink} />
        <EyeFrame eyes={famScout} />
      </g>
      <g transform="translate(347 160) rotate(-16)">
        <path d="M0 -15 v-5" stroke="#e6b768" strokeWidth="5" strokeLinecap="round" />
        <circle r="16" fill="#77522b" />
        <circle r="14" fill="#f8d694" stroke="#a56a34" strokeWidth="2" />
        <path d="M0 -10 v2 M10 0 h-2 M0 10 v-2 M-10 0 h2" stroke="#805835" strokeWidth="1.5" />
        <path key={reaction === "clock" ? replay : "idle-clock"} d="M0 -8 V0 L5 3" stroke="#583520" strokeWidth="2"
          strokeLinecap="round" fill="none" className={reaction === "clock" ? "field-mascot-clock" : undefined} />
        <circle r="1.6" fill="#583520" />
      </g>
      {tapZone(16, 254, "blink")}
      {tapZone(270, 200, "clock")}
    </>}
  </svg>;
}
