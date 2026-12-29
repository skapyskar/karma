"use client";

import TrainingMascot from "./TrainingMascot";
import { useTheme } from "./theme";

const artwork = {
  welcome: { file: "skar.svg", width: 320, height: 320 },
  rest: { file: "moss.svg", width: 320, height: 320 },
  listen: { file: "skar-assistant.svg", width: 320, height: 320 },
  firefly: { file: "pip.svg", width: 320, height: 320 },
  working: { file: "scout.svg", width: 320, height: 320 },
  celebrating: { file: "skar-celebration.svg", width: 320, height: 320 },
  team: { file: "link-and-loop.svg", width: 320, height: 320 },
  sleeping: { file: "tock.svg", width: 320, height: 320 },
} as const;

export default function Mascot({ pose, className = "", alt = "" }: {
  pose: keyof typeof artwork;
  className?: string;
  alt?: string;
}) {
  const { skin, mascotStyle } = useTheme();
  const { file, width, height } = artwork[pose];
  if (mascotStyle === "gym") return <TrainingMascot pose={pose} className={`field-mascot field-mascot-${pose} ${className}`} alt={alt} />;
  // Each palette ships its own recolored version of the original Karma mascot.
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={`/mascots/themes/${skin}/${file}`} className={`field-mascot field-mascot-${pose} ${className}`} width={width} height={height} alt={alt} decoding="async" />;
}
