"use client";

import { useEffect, useRef, useState } from "react";
import { RefreshCw, X } from "lucide-react";
import { dayKey } from "@/lib/dates";
import { efficiencyOf, possibleOf, type DayLogLike } from "./efficiency";

interface FullPerformanceGraphProps {
  dayLogs: DayLogLike[];
  onClose: () => void;
  onRefresh?: () => void;
  isRefreshing?: boolean;
}

export default function FullPerformanceGraph({ dayLogs, onClose, onRefresh, isRefreshing }: FullPerformanceGraphProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [selected, setSelected] = useState(29);
  useEffect(() => { dialog.current?.showModal(); }, []);

  const now = new Date();
  const byDay = new Map(dayLogs.map(log => [log.dateKey ?? dayKey(new Date(log.date)), log]));
  const data = Array.from({ length: 30 }, (_, i) => {
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 29 + i);
    const log = byDay.get(dayKey(date));
    return { date, log, efficiency: log && possibleOf(log) > 0 ? efficiencyOf(log) : null };
  });
  const totalXP = data.reduce((sum, day) => sum + (day.log?.totalXP ?? 0), 0);
  const totalTasks = data.reduce((sum, day) => sum + (day.log?.tasksDone ?? 0), 0);
  const measured = data.flatMap(day => day.efficiency === null ? [] : [day.efficiency]);
  const average = measured.length ? `${Math.round(measured.reduce((sum, value) => sum + value, 0) / measured.length)}%` : "—";
  const stats = [
    { label: "Avg. efficiency", value: average },
    { label: "XP earned", value: totalXP.toLocaleString() },
    { label: "Tasks cleared", value: totalTasks.toLocaleString() },
  ];
  const points = data.map((day, i) => ({
    x: 2 + i * 296 / 29,
    y: day.efficiency === null ? null : 3 + 114 * (1 - day.efficiency / 100),
  }));
  const line = points.map((point, i) => point.y === null ? "" :
    `${i && points[i - 1].y !== null ? "L" : "M"}${point.x},${point.y}`).join(" ");
  const detail = data[selected];
  const format = (date: Date) => date.toLocaleDateString(undefined, { month: "short", day: "numeric" });

  return <dialog ref={dialog} className="performance-dialog" aria-labelledby="performance-title"
    onClose={onClose} onCancel={event => { event.preventDefault(); onClose(); }}>
    <div className="performance-header">
      <div><h2 id="performance-title">Performance log</h2><p>Last 30 days · earned / possible XP</p></div>
      {onRefresh && <button type="button" onClick={onRefresh} disabled={isRefreshing} aria-label="Refresh performance">
        <RefreshCw size={18} className={isRefreshing ? "animate-spin" : ""} /></button>}
      <button type="button" onClick={onClose} aria-label="Close performance log"><X size={20} /></button>
    </div>
    <dl className="performance-metrics">
      {stats.map(stat => <div key={stat.label}><dt>{stat.label}</dt><dd>{stat.value}</dd></div>)}
    </dl>
    <div className="performance-body">
      <p className="performance-detail"><strong>{format(detail.date)}</strong><span>{detail.log
        ? `${detail.log.totalXP} / ${possibleOf(detail.log)} XP` : "No activity recorded"}</span></p>
      {measured.length > 0 ? <>
        <div className="performance-chart">
          <div className="performance-y-labels" aria-hidden="true">{[100, 75, 50, 25, 0].map(value => <span key={value}>{value}%</span>)}</div>
          <svg role="img" aria-label="Daily efficiency, with gaps for days without scheduled XP" viewBox="0 0 300 120" preserveAspectRatio="none">
            {[3, 31.5, 60, 88.5, 117].map(y => <line key={y} x1="0" x2="300" y1={y} y2={y} stroke="var(--line)" vectorEffect="non-scaling-stroke" />)}
            <path d={line} fill="none" stroke="var(--field-info)" strokeWidth="2" vectorEffect="non-scaling-stroke" />
            {points.map(({ x, y }, i) => y !== null && <circle key={i} cx={x} cy={y} r={i === selected ? 3 : 1.8} fill="var(--field-info)" />)}
          </svg>
        </div>
        <input aria-label="Select performance day" type="range" min={0} max={29} value={selected}
          aria-valuetext={format(detail.date)} onChange={event => setSelected(Number(event.target.value))} />
        <div className="analysis-axis"><span>{format(data[0].date)}</span><span>Today</span></div>
      </> : <p className="performance-empty">No scheduled XP to compare in this period.</p>}
    </div>
  </dialog>;
}
