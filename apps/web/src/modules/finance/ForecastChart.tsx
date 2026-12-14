import type { FinanceForecastResponse } from '@adstratica/shared';
import { formatClp } from './format';

interface ForecastChartProps {
  forecast: FinanceForecastResponse | null;
  days: number;
  onChangeDays: (days: number) => void;
}

export function ForecastChart({ forecast, days, onChangeDays }: ForecastChartProps) {
  const points = forecast?.points ?? [];
  const width = 640;
  const height = 200;
  const padX = 44;
  const padY = 20;
  const plotW = width - padX * 2;
  const plotH = height - padY * 2;

  const values = points.map((p) => p.projectedTotalClp);
  const rawMin = values.length > 0 ? Math.min(...values) : 0;
  const rawMax = values.length > 0 ? Math.max(...values) : 100000;
  const minVal = rawMin === rawMax ? rawMin - 10000 : rawMin;
  const maxVal = rawMin === rawMax ? rawMax + 10000 : rawMax;
  const span = maxVal - minVal || 1;

  const coords = points.map((p, idx) => {
    const x =
      points.length > 1 ? padX + (idx / (points.length - 1)) * plotW : padX + plotW / 2;
    const y = padY + plotH - ((p.projectedTotalClp - minVal) / span) * plotH;
    return { x, y, point: p };
  });

  const linePath =
    coords.length > 0
      ? coords.map((c, idx) => `${idx === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`).join(' ')
      : '';
  const areaPath =
    coords.length > 1
      ? `${linePath} L ${coords[coords.length - 1].x.toFixed(1)} ${(padY + plotH).toFixed(1)} L ${coords[0].x.toFixed(1)} ${(padY + plotH).toFixed(1)} Z`
      : '';

  const zeroY =
    minVal < 0 && maxVal > 0
      ? padY + plotH - ((0 - minVal) / span) * plotH
      : null;

  const startBalance = forecast?.startingBalanceClp ?? 0;
  const endBalance =
    points.length > 0 ? points[points.length - 1].projectedTotalClp : startBalance;
  const eventPoints = points.filter((p) => p.events.length > 0);

  return (
    <section
      data-testid="finance-forecast-chart"
      aria-label="Balance Forecast"
      className="rounded-xl border p-5"
      style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-base font-semibold">Balance Forecast</h3>
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            Projected CLP trajectory combining live balances, recurring schedules, and unpaid deadlines
          </p>
        </div>
        <div className="flex items-center gap-2">
          <label htmlFor="forecast-days-select" className="text-xs" style={{ color: 'var(--text-muted)' }}>
            Window
          </label>
          <select
            id="forecast-days-select"
            aria-label="Forecast window"
            value={days}
            onChange={(e) => onChangeDays(Number(e.target.value))}
            className="rounded-lg border px-2.5 py-1 text-xs"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          >
            <option value={30}>30 days</option>
            <option value={60}>60 days</option>
            <option value={90}>90 days</option>
          </select>
        </div>
      </div>

      <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="rounded-lg p-3" style={{ backgroundColor: 'var(--bg-elevated)' }}>
          <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
            Starting Balance
          </div>
          <div className="mt-0.5 text-sm font-semibold">{formatClp(startBalance)}</div>
        </div>
        <div className="rounded-lg p-3" style={{ backgroundColor: 'var(--bg-elevated)' }}>
          <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
            Projected ({days}d)
          </div>
          <div
            className="mt-0.5 text-sm font-semibold"
            style={{ color: endBalance < 0 ? 'var(--danger)' : 'var(--text-primary)' }}
          >
            {formatClp(endBalance)}
          </div>
        </div>
        <div className="rounded-lg p-3" style={{ backgroundColor: 'var(--bg-elevated)' }}>
          <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
            Minimum Projected
          </div>
          <div className="mt-0.5 text-sm font-semibold">{formatClp(rawMin)}</div>
        </div>
        <div className="rounded-lg p-3" style={{ backgroundColor: 'var(--bg-elevated)' }}>
          <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
            Maximum Projected
          </div>
          <div className="mt-0.5 text-sm font-semibold">{formatClp(rawMax)}</div>
        </div>
      </div>

      {points.length > 0 ? (
        <div className="mt-4">
          <svg
            viewBox={`0 0 ${width} ${height}`}
            role="img"
            aria-label="Projected balance chart"
            className="h-48 w-full overflow-visible"
          >
            {[0, 0.5, 1].map((frac) => {
              const y = padY + plotH * frac;
              const val = Math.round(maxVal - (maxVal - minVal) * frac);
              return (
                <g key={frac}>
                  <line
                    x1={padX}
                    y1={y}
                    x2={width - padX}
                    y2={y}
                    stroke="var(--border-subtle)"
                    strokeDasharray="3 3"
                  />
                  <text
                    x={padX - 6}
                    y={y + 4}
                    textAnchor="end"
                    fontSize="10"
                    fill="var(--text-muted)"
                  >
                    {formatClp(val)}
                  </text>
                </g>
              );
            })}

            {zeroY !== null && (
              <line
                x1={padX}
                y1={zeroY}
                x2={width - padX}
                y2={zeroY}
                stroke="var(--danger)"
                strokeWidth="1"
                strokeDasharray="4 2"
              />
            )}

            {areaPath && (
              <path d={areaPath} fill="var(--accent)" fillOpacity="0.14" />
            )}

            {linePath && (
              <path
                d={linePath}
                fill="none"
                stroke="var(--accent)"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            )}

            {coords
              .filter((c) => c.point.events.length > 0)
              .map((c) => (
                <circle
                  key={c.point.dateIso}
                  cx={c.x}
                  cy={c.y}
                  r={4.5}
                  fill={c.point.deltaClp >= 0 ? 'var(--success)' : 'var(--danger)'}
                  stroke="var(--bg-surface)"
                  strokeWidth="1.5"
                >
                  <title>{`${c.point.dateIso}: ${c.point.events.join('; ')} -> ${formatClp(c.point.projectedTotalClp)}`}</title>
                </circle>
              ))}
          </svg>
        </div>
      ) : (
        <p className="mt-4 text-xs" style={{ color: 'var(--text-muted)' }}>
          No forecast data available yet.
        </p>
      )}

      {eventPoints.length > 0 && (
        <div className="mt-3 space-y-1.5 border-t pt-3" style={{ borderColor: 'var(--border-subtle)' }}>
          <div className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
            Scheduled Events in Window
          </div>
          <ul className="space-y-1 text-xs">
            {eventPoints.map((ep) => (
              <li
                key={ep.dateIso}
                className="flex flex-wrap items-center justify-between gap-2 rounded px-2 py-1"
                style={{ backgroundColor: 'var(--bg-elevated)' }}
              >
                <span>
                  <span className="font-mono">{ep.dateIso}</span> — {ep.events.join(' | ')}
                </span>
                <span className="font-semibold">{formatClp(ep.projectedTotalClp)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
