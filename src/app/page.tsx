import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { TIER_LABELS, tierBaseXP } from "@/lib/gamification";
import Image from "next/image";
import Link from "next/link";
import Mascot from "./components/Mascot";

const tiers = ["S", "A", "B", "C"] as const;

const features = [
  { title: "XP for everything", body: "Every task has a tier and a reward. Beat your time limit for +25% XP." },
  { title: "Streak multipliers", body: "Show up daily for up to a ×2 multiplier. Missing a day breaks the streak." },
  { title: "Habits that respawn", body: "Weekly templates put habits back on your list on schedule, with bonus XP." },
  { title: "Ranks and levels", body: "See your progress from Script Kiddie to The Compiler." },
];

export default async function Home() {
  const session = await getServerSession(authOptions);
  return (
    <main className="field-site">
      <header className="field-site-header field-container">
        <div className="field-site-mark"><Image src="/skar-app-icon.png" alt="" width={36} height={36} priority /> Karma</div>
      </header>

      <div className="field-stage field-container">
        <div className="field-intro">
          <h1>Make today<br />count.</h1>
          <p>Finish quests, build streaks, and turn everyday work into XP.</p>
          <Link href={session ? "/dashboard" : "/login"} className="field-action field-primary">
            {session ? "Enter the game" : "Press start"}
          </Link>
          <p className="field-entry-note">
            {session ? `Signed in as ${session.user?.name || session.user?.email}` : "Free to start with GitHub or Google."}
          </p>
        </div>

        <section className="field-reward-sheet" aria-labelledby="reward-title">
          <div className="field-reward-heading">
            <h2 id="reward-title">The quest ledger</h2>
            <Mascot pose="welcome" className="field-hero-mascot" alt="Skar, the Karma snake mascot" />
          </div>
          <table>
            <thead><tr><th scope="col">Tier</th><th scope="col">Priority</th><th scope="col">Base XP</th></tr></thead>
            <tbody>{tiers.map(tier => <tr key={tier} data-tier={tier}>
              <th scope="row">{tier}</th><td>{TIER_LABELS[tier]}</td><td>{tierBaseXP(tier)}</td>
            </tr>)}</tbody>
          </table>
        </section>
      </div>

      <section className="field-rules field-container" aria-labelledby="rules-title">
        <h2 id="rules-title">How progress adds up</h2>
        <dl>{features.map(({ title, body }) => <div key={title}>
          <dt>{title}</dt><dd>{body}</dd>
        </div>)}</dl>
      </section>
    </main>
  );
}
