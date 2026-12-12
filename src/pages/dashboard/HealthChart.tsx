import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { timeControlItemsApi, timeControlOccurrencesApi } from "../../api/client";
import type {
  TimeControlItem,
  TimeControlOccurrence,
  TimeControlOccurrenceStatus,
} from "../../types";
import { OCCURRENCE_STATUS_META } from "../modules/timecontrol/timeControlLabels";
import "./HealthChart.css";
import "../../components/FilterTabs.css";

type StatusKey = TimeControlOccurrenceStatus;

const STATUS_ORDER: StatusKey[] = ["Done", "Missed", "Pending"];

const STATUS_COLORS: Record<StatusKey, string> = {
  Done: "var(--color-success)",
  Missed: "var(--color-danger)",
  Pending: "#f08a24",
};

const PERIODS = [7, 14, 30] as const;

function toDateKey(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

/** "2026-12-05" -> "05/12", sem passar por fuso horário. */
function shortLabel(key: string): string {
  const [, month, day] = key.split("-");
  return `${day}/${month}`;
}

/** "2026-12-05" -> "sex., 05/12" em pt-BR. */
function fullLabel(key: string): string {
  const [year, month, day] = key.split("-").map(Number);
  return new Date(year, month - 1, day).toLocaleDateString("pt-BR", {
    weekday: "short",
    day: "2-digit",
    month: "2-digit",
  });
}

function dayKeyOf(scheduledAt: string): string {
  return toDateKey(new Date(scheduledAt));
}

/** Escala Y em números inteiros, com 4 intervalos limpos. */
function niceScale(max: number): { top: number; ticks: number[] } {
  const top = max <= 4 ? 4 : Math.ceil(max / 4) * 4;
  return { top, ticks: [0, 1, 2, 3, 4].map((i) => (top / 4) * i) };
}

const W = 720;
const H = 260;
const PAD = { top: 16, right: 12, bottom: 28, left: 32 };
const PLOT_W = W - PAD.left - PAD.right;
const PLOT_H = H - PAD.top - PAD.bottom;

export function HealthChart({ moduleId }: { moduleId: string }) {
  const [daysCount, setDaysCount] = useState<(typeof PERIODS)[number]>(14);
  const [occurrences, setOccurrences] = useState<TimeControlOccurrence[]>([]);
  const [items, setItems] = useState<TimeControlItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [active, setActive] = useState<number | null>(null);

  /** Dias do período, do mais antigo até hoje, em YYYY-MM-DD local. */
  const days = useMemo(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    return Array.from({ length: daysCount }, (_, i) => {
      const date = new Date(today);
      date.setDate(today.getDate() - (daysCount - 1 - i));
      return toDateKey(date);
    });
  }, [daysCount]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    const from = days[0];
    const to = days[days.length - 1];
    Promise.all([
      timeControlOccurrencesApi.list(moduleId, from, to),
      timeControlItemsApi.list(moduleId),
    ])
      .then(([occ, it]) => {
        if (cancelled) return;
        setOccurrences(occ);
        setItems(it);
      })
      .catch(() => !cancelled && setError("Não foi possível carregar os dados de saúde."))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [moduleId, days]);

  const activeItems = useMemo(
    () => items.filter((item) => item.status === "Active"),
    [items],
  );

  const isEmpty = occurrences.length === 0 && activeItems.length === 0;

  /** Contagem por dia: feitos, perdidos e pendentes. */
  const dayStats = useMemo(() => {
    const stats = new Map<string, Record<StatusKey, number>>();
    days.forEach((key) => stats.set(key, { Done: 0, Missed: 0, Pending: 0 }));
    occurrences.forEach((occ) => {
      const stat = stats.get(dayKeyOf(occ.scheduledAt));
      if (stat) stat[occ.status] += 1;
    });
    return days.map((key) => ({ key, ...stats.get(key)! }));
  }, [days, occurrences]);

  /** Status de cada item em cada dia, para a grade. Feito tem prioridade sobre os demais. */
  const itemDayStatus = useMemo(() => {
    const map = new Map<string, Map<string, StatusKey>>();
    occurrences.forEach((occ) => {
      const key = dayKeyOf(occ.scheduledAt);
      if (!days.includes(key)) return;
      let byDay = map.get(occ.timeControlItemId);
      if (!byDay) {
        byDay = new Map();
        map.set(occ.timeControlItemId, byDay);
      }
      const current = byDay.get(key);
      if (!current || occ.status === "Done" || (current === "Pending" && occ.status === "Missed")) {
        byDay.set(key, occ.status);
      }
    });
    return map;
  }, [days, occurrences]);

  const summary = useMemo(() => {
    let done = 0;
    let missed = 0;
    let pending = 0;
    let bestIndex = 0;
    dayStats.forEach((stat, i) => {
      done += stat.Done;
      missed += stat.Missed;
      pending += stat.Pending;
      if (stat.Done > dayStats[bestIndex].Done) bestIndex = i;
    });
    const adherence = done + missed === 0 ? 0 : Math.round((done / (done + missed)) * 100);
    return { done, missed, pending, adherence, bestIndex };
  }, [dayStats]);

  const scale = useMemo(
    () => niceScale(Math.max(0, ...dayStats.map((s) => s.Done + s.Missed + s.Pending))),
    [dayStats],
  );

  const slot = PLOT_W / days.length;
  const barWidth = Math.min(28, slot * 0.55);
  const x = (i: number) => PAD.left + slot * (i + 0.5);
  const y = (v: number) => PAD.top + PLOT_H - (v / scale.top) * PLOT_H;

  const activeStat = active !== null ? dayStats[active] : null;
  const activeTotal = activeStat ? activeStat.Done + activeStat.Missed + activeStat.Pending : 0;
  const activePercent =
    activeTotal === 0 ? 0 : Math.round((activeStat!.Done / activeTotal) * 100);
  const tooltipAlign =
    active === null ? "center" : active <= 1 ? "left" : active >= days.length - 2 ? "right" : "center";

  return (
    <section className="health-chart">
      <div className="health-chart__toolbar">
        <div className="filter-tabs" role="group" aria-label="Período">
          {PERIODS.map((period) => (
            <button
              key={period}
              type="button"
              aria-pressed={daysCount === period}
              className={
                "filter-tabs__tab" + (daysCount === period ? " filter-tabs__tab--active" : "")
              }
              onClick={() => setDaysCount(period)}
            >
              {period} dias
            </button>
          ))}
        </div>
      </div>

      <div className="health-chart__card">
        <h2>Feitos por dia — últimos {daysCount} dias</h2>
        {loading ? (
          <p className="health-chart__hint">Carregando dados de saúde…</p>
        ) : error ? (
          <p className="health-chart__hint health-chart__hint--error">{error}</p>
        ) : isEmpty ? (
          <p className="health-chart__hint">Nenhum item de saúde no período.</p>
        ) : (
          <>
            <div
              className="health-chart__summary"
              aria-label={`Resumo dos últimos ${daysCount} dias`}
            >
              <div className="health-chart__summary-item health-chart__summary-item--adherence">
                <span className="health-chart__summary-label">Aderência</span>
                <strong>{summary.adherence}%</strong>
              </div>
              {(STATUS_ORDER as StatusKey[]).map((status) => (
                <div key={status} className="health-chart__summary-item">
                  <span className="health-chart__summary-label">
                    <i style={{ background: STATUS_COLORS[status] }} aria-hidden="true" />{" "}
                    {OCCURRENCE_STATUS_META[status].label}s
                  </span>
                  <strong>{summary[status === "Done" ? "done" : status === "Missed" ? "missed" : "pending"]}</strong>
                </div>
              ))}
              <div className="health-chart__summary-item health-chart__summary-item--best">
                <span className="health-chart__summary-label">Melhor dia</span>
                <strong>
                  {summary.done === 0
                    ? "—"
                    : `${shortLabel(dayStats[summary.bestIndex].key)} — ${dayStats[summary.bestIndex].Done} ${dayStats[summary.bestIndex].Done === 1 ? "feito" : "feitos"}`}
                </strong>
              </div>
            </div>

            <div className="health-chart__chart">
              <svg
                key={daysCount}
                className="health-chart__svg"
                viewBox={`0 0 ${W} ${H}`}
                role="img"
                aria-label={`Gráfico de barras empilhadas com itens de saúde feitos, perdidos e pendentes por dia nos últimos ${daysCount} dias`}
                onMouseLeave={() => setActive(null)}
              >
                {scale.ticks.map((t) => (
                  <g key={t}>
                    <line
                      x1={PAD.left}
                      x2={W - PAD.right}
                      y1={y(t)}
                      y2={y(t)}
                      className="health-chart__grid"
                    />
                    <text x={PAD.left - 8} y={y(t) + 4} textAnchor="end" className="health-chart__axis">
                      {t}
                    </text>
                  </g>
                ))}
                {dayStats.map((stat, i) => {
                  const showLabel = days.length <= 14 || i % 3 === 0;
                  return showLabel ? (
                    <text key={stat.key} x={x(i)} y={H - 8} textAnchor="middle" className="health-chart__axis">
                      {shortLabel(stat.key)}
                    </text>
                  ) : null;
                })}

                {dayStats.map((stat, i) => {
                  const total = stat.Done + stat.Missed + stat.Pending;
                  if (total === 0) {
                    return (
                      <rect
                        key={stat.key}
                        className="health-chart__bar health-chart__bar--empty"
                        x={x(i) - barWidth / 2}
                        y={y(0) - 3}
                        width={barWidth}
                        height={3}
                        rx={1.5}
                        fill="var(--color-border)"
                      />
                    );
                  }
                  let cumulative = 0;
                  const segments = STATUS_ORDER.map((status) => {
                    const count = stat[status];
                    const from = cumulative;
                    cumulative += count;
                    return { status, count, from, to: cumulative };
                  }).filter((s) => s.count > 0);
                  return segments.map((seg, j) => (
                    <rect
                      key={`${stat.key}-${seg.status}`}
                      className="health-chart__bar"
                      x={x(i) - barWidth / 2}
                      y={y(seg.to)}
                      width={barWidth}
                      height={Math.max(y(seg.from) - y(seg.to), 0)}
                      rx={j === segments.length - 1 ? 4 : 0}
                      fill={STATUS_COLORS[seg.status]}
                      opacity={active === null || active === i ? 1 : 0.55}
                      style={{ "--delay": `${i * 30 + j * 50}ms` } as CSSProperties}
                    />
                  ));
                })}

                {/* hit areas: one column per day, for hover/touch/focus tooltips */}
                {dayStats.map((stat, i) => {
                  const total = stat.Done + stat.Missed + stat.Pending;
                  const label =
                    total === 0
                      ? `${shortLabel(stat.key)}: Sem itens neste dia`
                      : `${shortLabel(stat.key)}: ${stat.Done} ${stat.Done === 1 ? "feito" : "feitos"}, ${stat.Missed} ${stat.Missed === 1 ? "perdido" : "perdidos"}, ${stat.Pending} ${stat.Pending === 1 ? "pendente" : "pendentes"}`;
                  return (
                    <rect
                      key={stat.key}
                      x={PAD.left + slot * i}
                      y={PAD.top}
                      width={slot}
                      height={PLOT_H}
                      fill="transparent"
                      tabIndex={0}
                      aria-label={label}
                      onMouseEnter={() => setActive(i)}
                      onTouchStart={() => setActive(i)}
                      onFocus={() => setActive(i)}
                      onBlur={() => setActive(null)}
                    />
                  );
                })}
              </svg>

              {activeStat && (
                <div
                  className={`health-chart__tooltip health-chart__tooltip--${tooltipAlign}`}
                  style={{ left: `${(x(active!) / W) * 100}%` }}
                  role="status"
                >
                  <strong>{fullLabel(activeStat.key)}</strong>
                  {activeTotal === 0 ? (
                    <span>Sem itens neste dia</span>
                  ) : (
                    <>
                      {STATUS_ORDER.map((status) => (
                        <span key={status}>
                          <i style={{ background: STATUS_COLORS[status] }} />{" "}
                          {OCCURRENCE_STATUS_META[status].label}s: {activeStat[status]}
                        </span>
                      ))}
                      <span className="health-chart__tooltip-total">
                        {activePercent}% de feitos no dia
                      </span>
                    </>
                  )}
                </div>
              )}
            </div>

            <ul className="health-chart__legend">
              {STATUS_ORDER.map((status) => (
                <li key={status}>
                  <i style={{ background: STATUS_COLORS[status] }} aria-hidden="true" />{" "}
                  {OCCURRENCE_STATUS_META[status].label}s
                </li>
              ))}
            </ul>

            <h3 className="health-chart__grid-title">Por item, dia a dia</h3>
            <div className="health-chart__grid-wrap">
              <table className="health-chart__table">
                <thead>
                  <tr>
                    <th scope="col">Item</th>
                    {days.map((key) => (
                      <th key={key} scope="col">
                        {shortLabel(key)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {activeItems.map((item) => (
                    <tr key={item.id}>
                      <th scope="row">{item.title}</th>
                      {days.map((key) => {
                        const status = itemDayStatus.get(item.id)?.get(key);
                        const label = status
                          ? OCCURRENCE_STATUS_META[status].label
                          : "Sem ocorrência";
                        return (
                          <td
                            key={key}
                            tabIndex={0}
                            aria-label={`${item.title} — ${shortLabel(key)}: ${label}`}
                          >
                            <span
                              aria-hidden="true"
                              className={
                                "health-chart__cell" +
                                (status
                                  ? ` health-chart__cell--${status.toLowerCase()}`
                                  : " health-chart__cell--none")
                              }
                            >
                              {status === "Done" ? "✓" : status === "Missed" ? "✕" : status === "Pending" ? "" : "—"}
                            </span>
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <ul className="health-chart__legend">
              <li>
                <span className="health-chart__cell health-chart__cell--done" aria-hidden="true">✓</span>{" "}
                Feito
              </li>
              <li>
                <span className="health-chart__cell health-chart__cell--missed" aria-hidden="true">✕</span>{" "}
                Perdido
              </li>
              <li>
                <span className="health-chart__cell health-chart__cell--pending" aria-hidden="true" />
                {" "}Pendente
              </li>
              <li>
                <span className="health-chart__cell health-chart__cell--none" aria-hidden="true">—</span>{" "}
                Sem ocorrência
              </li>
            </ul>
          </>
        )}
      </div>
    </section>
  );
}
