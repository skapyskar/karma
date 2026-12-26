"use client";

import { useState } from "react";
import { dayKey } from "@/lib/dates";
import { buildDayMap, trailingDays, type DayLogLike } from "./momentum";

export default function ActivityChart({ dayLogs, streak, coins }: { dayLogs: DayLogLike[]; streak: number; coins: number }) {
  const [range, setRange] = useState<"days" | "months">("days");
  const now = new Date();
  const byDay = buildDayMap(dayLogs);
  const months = Array.from({ length: 4 }, (_, i) => {
    const date = new Date(now.getFullYear(), now.getMonth() - 3 + i, 1);
    const key = dayKey(date).slice(0, 7);
    return {
      label: date.toLocaleDateString(undefined, { month: "short" }),
      xp: [...byDay].reduce((total, [day, xp]) => day.startsWith(key) ? total + xp : total, 0),
    };
  });
  const peak = Math.max(1, ...months.map(month => month.xp));

  return <section className="mobile-brief analysis-activity" aria-labelledby="activity-title">
    <div className="analysis-heading">
      <h2 id="activity-title">Activity</h2>
      <div className="activity-range" aria-label="Activity range">
        <button type="button" aria-pressed={range === "months"} onClick={() => setRange("months")}>Month-wise</button>
        <button type="button" aria-pressed={range === "days"} onClick={() => setRange("days")}>Last 30 days</button>
      </div>
    </div>
    {range === "days" ? <>
      <div className="activity-days" aria-label="Daily activity">
        {trailingDays(byDay, 30).map((xp, i) => {
          const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 29 + i);
          const label = `${date.toLocaleDateString(undefined, { month: "short", day: "numeric" })}, ${xp} XP`;
          return <div key={i} role="img" aria-label={label} title={label}
            data-intensity={xp <= 0 ? 0 : xp < 50 ? 1 : xp < 150 ? 2 : xp < 300 ? 3 : 4} />;
        })}
      </div>
      <div className="analysis-axis"><span>29 days ago</span><span>Today</span></div>
    </> : <div className="activity-months" aria-label="Monthly XP">
      {months.map(({ label, xp }) => <div key={label}>
        <strong>{xp.toLocaleString()}</strong>
        <div className="activity-month-track"><span style={{ height: `${xp / peak * 100}%` }} /></div>
        <span>{label}</span>
      </div>)}
    </div>}
    <div className="analysis-activity-stats"><span><strong>{streak}</strong> day streak</span><span><strong>{coins.toLocaleString()}</strong> coins</span></div>
  </section>;
}
