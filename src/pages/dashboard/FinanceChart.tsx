import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { dateControlEntriesApi, type MonthlyDashboard } from "../../api/client";
import { formatCurrency } from "../modules/datecontrol/dateControlLabels";
import "./FinanceChart.css";
import "../../components/FilterTabs.css";

type ChartKind = "line" | "bar" | "area";
type SeriesKey = "paid" | "pending" | "overdue";

const SERIES: { key: SeriesKey; label: string; color: string }[] = [
  { key: "paid", label: "Pagas", color: "var(--color-success)" },
  { key: "pending", label: "Pendentes", color: "#f08a24" },
  { key: "overdue", label: "Vencidas", color: "var(--color-danger)" },
];

const MONTH_LABELS = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];

// Compact axis label in pt-BR: "R$ 0", "R$ 2,5 mil", "R$ 1,2 mi".
const compactBRL = new Intl.NumberFormat("pt-BR", {
  style: "currency",
  currency: "BRL",
  notation: "compact",
  compactDisplay: "short",
  maximumFractionDigits: 1,
});

function formatAxis(value: number): string {
  if (value === 0) return "R$ 0";
  if (value >= 1_000_000) return `R$ ${(value / 1_000_000).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} mi`;
  if (value >= 1_000) return `R$ ${(value / 1_000).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} mil`;
  return compactBRL.format(value);
}

/** Round the max up to a "nice" step so the Y axis gets 4 clean ticks (0, s, 2s, 3s...). */
function niceScale(max: number): { top: number; ticks: number[] } {
  if (max <= 0) return { top: 4, ticks: [0, 1, 2, 3, 4] };
  const raw = max / 4;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * pow).find((s) => s >= raw) ?? raw;
  return { top: step * 4, ticks: [0, 1, 2, 3, 4].map((i) => i * step) };
}

const W = 720;
const H = 300;
const PAD = { top: 16, right: 16, bottom: 28, left: 64 };
const PLOT_W = W - PAD.left - PAD.right;
const PLOT_H = H - PAD.top - PAD.bottom;

type Point = { x: number; y: number };

/** Catmull-Rom para Bézier: curva suave que passa por todos os pontos. */
function smoothPath(points: Point[]): string {
  if (points.length === 0) return "";
  if (points.length === 1) return `M ${points[0].x},${points[0].y}`;
  let d = `M ${points[0].x},${points[0].y}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i - 1] ?? points[i];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[i + 2] ?? p2;
    const c1x = p1.x + (p2.x - p0.x) / 6;
    const c1y = p1.y + (p2.y - p0.y) / 6;
    const c2x = p2.x - (p3.x - p1.x) / 6;
    const c2y = p2.y - (p3.y - p1.y) / 6;
    d += ` C ${c1x},${c1y} ${c2x},${c2y} ${p2.x},${p2.y}`;
  }
  return d;
}

/** Área sob uma curva suave, fechada na linha de base (valor zero). */
function smoothAreaPath(points: Point[], baselineY: number): string {
  if (points.length === 0) return "";
  const line = smoothPath(points);
  return `${line} L ${points[points.length - 1].x},${baselineY} L ${points[0].x},${baselineY} Z`;
}

export function FinanceChart({ moduleId }: { moduleId: string }) {
  const currentYear = new Date().getFullYear();
  const [year, setYear] = useState(currentYear);
  const [kind, setKind] = useState<ChartKind>("line");
  const [hidden, setHidden] = useState<ReadonlySet<SeriesKey>>(new Set());
  const [data, setData] = useState<MonthlyDashboard | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [active, setActive] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    dateControlEntriesApi
      .monthlyDashboard(moduleId, year)
      .then((result) => !cancelled && setData(result))
      .catch(() => !cancelled && setError("Não foi possível carregar o dashboard."))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [moduleId, year]);

  const months = data?.months ?? [];
  const isEmpty = months.every((m) => m.paid + m.pending + m.overdue === 0);
  const visibleSeries = useMemo(
    () => SERIES.filter((s) => !hidden.has(s.key)),
    [hidden],
  );
  const scale = useMemo(
    () =>
      niceScale(
        Math.max(0, ...months.flatMap((m) => visibleSeries.map((s) => m[s.key]))),
      ),
    [months, visibleSeries],
  );

  /** Totais do ano e mês com maior valor pago — resumo no topo do card. */
  const summary = useMemo(() => {
    const totals: Record<SeriesKey, number> = { paid: 0, pending: 0, overdue: 0 };
    let bestIndex = 0;
    months.forEach((m, i) => {
      totals.paid += m.paid;
      totals.pending += m.pending;
      totals.overdue += m.overdue;
      if (m.paid > months[bestIndex].paid) bestIndex = i;
    });
    return { totals, bestIndex };
  }, [months]);

  const toggleSeries = (key: SeriesKey) => {
    setHidden((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const x = (i: number) => PAD.left + (PLOT_W / 12) * (i + 0.5);
  const y = (v: number) => PAD.top + PLOT_H - (v / scale.top) * PLOT_H;

  const years = Array.from({ length: 6 }, (_, i) => currentYear + 1 - i);
  const activeMonth = active !== null ? months[active] : null;
  const activeTotal = activeMonth
    ? visibleSeries.reduce((sum, s) => sum + activeMonth[s.key], 0)
    : 0;
  // Não cortar nas bordas: nos primeiros meses alinha à esquerda, nos últimos à direita.
  const tooltipAlign = active === null ? "center" : active <= 1 ? "left" : active >= 10 ? "right" : "center";

  return (
    <section className="fin-chart">
      <div className="fin-chart__toolbar">
        <div className="field fin-chart__year">
          <select aria-label="Ano" value={year} onChange={(e) => setYear(Number(e.target.value))}>
            {years.map((y2) => (
              <option key={y2} value={y2}>
                {y2}
              </option>
            ))}
          </select>
        </div>
        <div className="filter-tabs" role="group" aria-label="Tipo de gráfico">
          {(["line", "bar", "area"] as const).map((k) => (
            <button
              key={k}
              type="button"
              aria-pressed={kind === k}
              className={"filter-tabs__tab" + (kind === k ? " filter-tabs__tab--active" : "")}
              onClick={() => setKind(k)}
            >
              {k === "line" ? "Linhas" : k === "bar" ? "Barras" : "Área"}
            </button>
          ))}
        </div>
      </div>

      <div className="fin-chart__card">
        <h2>Evolução mensal — {year}</h2>
        {loading ? (
          <p className="fin-chart__hint">Carregando dashboard…</p>
        ) : error ? (
          <p className="fin-chart__hint fin-chart__hint--error">{error}</p>
        ) : isEmpty ? (
          <p className="fin-chart__hint">Nenhum lançamento em {year}.</p>
        ) : (
          <>
            <div className="fin-chart__summary" aria-label={`Resumo de ${year}`}>
              {SERIES.map((s) => (
                <div key={s.key} className="fin-chart__summary-item">
                  <span className="fin-chart__summary-label">
                    <i style={{ background: s.color }} aria-hidden="true" /> {s.label}
                  </span>
                  <strong>{formatCurrency(summary.totals[s.key])}</strong>
                </div>
              ))}
              <div className="fin-chart__summary-item fin-chart__summary-item--best">
                <span className="fin-chart__summary-label">Maior mês pago</span>
                <strong>
                  {MONTH_LABELS[summary.bestIndex]} —{" "}
                  {formatCurrency(months[summary.bestIndex]?.paid ?? 0)}
                </strong>
              </div>
            </div>

            <div className="fin-chart__chart">
              <svg
                key={`${kind}-${year}`}
                className="fin-chart__svg"
                viewBox={`0 0 ${W} ${H}`}
                role="img"
                aria-label={`Gráfico de ${kind === "line" ? "linhas" : kind === "bar" ? "barras" : "área"} com contas pagas, pendentes e vencidas por mês em ${year}`}
                onMouseLeave={() => setActive(null)}
              >
                <defs>
                  {SERIES.map((s) => (
                    <linearGradient
                      key={s.key}
                      id={`fin-area-${s.key}`}
                      x1="0"
                      y1="0"
                      x2="0"
                      y2="1"
                    >
                      <stop
                        offset="0%"
                        style={{ stopColor: s.color, stopOpacity: kind === "area" ? 0.32 : 0.28 }}
                      />
                      <stop offset="100%" style={{ stopColor: s.color, stopOpacity: 0.02 }} />
                    </linearGradient>
                  ))}
                </defs>
                {scale.ticks.map((t) => (
                  <g key={t}>
                    <line x1={PAD.left} x2={W - PAD.right} y1={y(t)} y2={y(t)} className="fin-chart__grid" />
                    <text x={PAD.left - 8} y={y(t) + 4} textAnchor="end" className="fin-chart__axis">
                      {formatAxis(t)}
                    </text>
                  </g>
                ))}
                {MONTH_LABELS.map((label, i) => (
                  <text key={label} x={x(i)} y={H - 8} textAnchor="middle" className="fin-chart__axis">
                    {label}
                  </text>
                ))}

                {kind === "bar"
                  ? months.map((m, i) =>
                      visibleSeries.map((s, j) => {
                        const bw = Math.min(14, PLOT_W / 12 / 4);
                        const bx =
                          x(i) + (j - (visibleSeries.length - 1) / 2) * (bw + 2) - bw / 2;
                        const h = PLOT_H - (y(m[s.key]) - PAD.top);
                        return (
                          <rect
                            key={`${m.month}-${s.key}`}
                            className="fin-chart__bar"
                            x={bx}
                            y={y(m[s.key])}
                            width={bw}
                            height={Math.max(h, 0)}
                            rx={4}
                            fill={s.color}
                            opacity={active === null || active === i ? 1 : 0.55}
                            style={{ "--delay": `${i * 45 + j * 60}ms` } as CSSProperties}
                          />
                        );
                      }),
                    )
                  : visibleSeries.map((s, si) => {
                      const points = months.map((m, i) => ({ x: x(i), y: y(m[s.key]) }));
                      // Linhas: gradiente suave só sob Pagas. Área: gradiente sob todas.
                      const showArea = kind === "area" || s.key === "paid";
                      return (
                        <g key={s.key} style={{ color: s.color, "--delay": `${si * 120}ms` } as CSSProperties}>
                          {showArea && (
                            <path
                              className="fin-chart__area"
                              d={smoothAreaPath(points, y(0))}
                              fill={`url(#fin-area-${s.key})`}
                            />
                          )}
                          <path
                            className="fin-chart__line"
                            pathLength={1}
                            fill="none"
                            stroke="currentColor"
                            strokeWidth={2.75}
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            d={smoothPath(points)}
                          />
                          {months.map((m, i) => (
                            <circle
                              key={m.month}
                              cx={x(i)}
                              cy={y(m[s.key])}
                              r={active === i ? 5 : 3.5}
                              fill="currentColor"
                              className="fin-chart__dot"
                              style={{ "--dot-delay": `${500 + si * 120 + i * 40}ms` } as CSSProperties}
                            />
                          ))}
                        </g>
                      );
                    })}

                {/* hit areas: one column per month, for hover/touch/focus tooltips */}
                {months.map((m, i) => (
                  <rect
                    key={m.month}
                    x={PAD.left + (PLOT_W / 12) * i}
                    y={PAD.top}
                    width={PLOT_W / 12}
                    height={PLOT_H}
                    fill="transparent"
                    tabIndex={0}
                    aria-label={`${MONTH_LABELS[i]}: pagas ${formatCurrency(m.paid)}, pendentes ${formatCurrency(m.pending)}, vencidas ${formatCurrency(m.overdue)}`}
                    onMouseEnter={() => setActive(i)}
                    onTouchStart={() => setActive(i)}
                    onFocus={() => setActive(i)}
                    onBlur={() => setActive(null)}
                  />
                ))}
              </svg>

              {activeMonth && (
                <div
                  className={`fin-chart__tooltip fin-chart__tooltip--${tooltipAlign}`}
                  style={{ left: `${(x(active!) / W) * 100}%` }}
                  role="status"
                >
                  <strong>{MONTH_LABELS[active!]} / {year}</strong>
                  {visibleSeries.map((s) => (
                    <span key={s.key}>
                      <i style={{ background: s.color }} /> {s.label}: {formatCurrency(activeMonth[s.key])}
                    </span>
                  ))}
                  <span className="fin-chart__tooltip-total">
                    Total: {formatCurrency(activeTotal)}
                  </span>
                </div>
              )}
            </div>

            <ul className="fin-chart__legend">
              {SERIES.map((s) => {
                const isHidden = hidden.has(s.key);
                return (
                  <li key={s.key}>
                    <button
                      type="button"
                      className={
                        "fin-chart__legend-btn" + (isHidden ? " fin-chart__legend-btn--off" : "")
                      }
                      aria-pressed={!isHidden}
                      aria-label={`${isHidden ? "Mostrar" : "Ocultar"} série ${s.label}`}
                      onClick={() => toggleSeries(s.key)}
                    >
                      <i style={{ background: s.color }} /> {s.label}
                    </button>
                  </li>
                );
              })}
            </ul>
            {visibleSeries.length === 0 && (
              <p className="fin-chart__hint">
                Todas as séries estão ocultas. Clique na legenda para mostrar uma série.
              </p>
            )}
          </>
        )}
      </div>
    </section>
  );
}
