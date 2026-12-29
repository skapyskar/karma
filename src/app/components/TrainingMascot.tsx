/** The same eight Karma companions, reposed for an illustrated training circuit.
 * The sprite is local and shared across themes and mobile/offline builds. */
export type TrainingPose = "welcome" | "rest" | "listen" | "firefly" | "working" | "celebrating" | "team" | "sleeping";

export const trainingCaptions: Record<TrainingPose, string> = {
  welcome: "Skar lifting a kettlebell with his tail",
  rest: "Moss doing a goblet squat",
  listen: "Skar training with a battle rope and headphones",
  firefly: "Pip jumping rope",
  working: "Scout pressing a barbell",
  celebrating: "Skar curling a dumbbell with his tail",
  team: "Link and Loop stretching a resistance band together",
  sleeping: "Tock doing an incline push-up",
};

export function TrainingFigure({ pose }: { pose: TrainingPose }) {
  const sprite = `/mascots/training.svg#${pose}-`;
  return <g data-workout={pose} className="karma-training-figure">
    <use href={sprite + "stage"} />
    <g className="karma-training-rep">
      <use href={sprite + "actor"} className="karma-training-actor" />
      <use href={sprite + "gear"} className="karma-training-gear" />
    </g>
  </g>;
}

export default function TrainingMascot({ pose, className, alt = "" }: {
  pose: TrainingPose; className?: string; alt?: string;
}) {
  return <svg className={className} viewBox="0 0 320 320" width="320" height="320"
    role={alt ? "img" : undefined} aria-label={alt ? trainingCaptions[pose] : undefined} aria-hidden={!alt || undefined}>
    <TrainingFigure pose={pose} />
  </svg>;
}
