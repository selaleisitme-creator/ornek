import { chartScale, formatAxis, formatWholeMoney } from "../homeRules";
import { formatMoney } from "@/lib/money";

const LEFT = 40;
const RIGHT = 350;
const TOP = 24;
const BOTTOM = 170;

export default function SalesLineChart({ months }) {
  const unit = 1000;
  const values = months.map(({ value }) => Number(value) || 0);
  const min = Math.min(0, ...values) / unit;
  const max = Math.max(0, ...values) / unit;
  const step = chartScale(max - min).max / 4;
  const low = Math.floor(min / step);
  const high = Math.max(low + 1, max || min ? Math.ceil(max / step) : 4);
  const ticks = Array.from({ length: high - low + 1 }, (_, index) => (low + index) * step);
  const slot = (RIGHT - LEFT) / Math.max(1, months.length);
  const y = (value) => BOTTOM - ((value / unit - low * step) / ((high - low) * step)) * (BOTTOM - TOP);
  const points = months.map((month, index) => {
    const value = values[index];
    return {
      ...month,
      x: LEFT + slot * (index + 0.5),
      y: y(value),
      amountLabel: Number.isInteger(value) ? formatWholeMoney(value) : formatMoney(value),
    };
  });
  const line = points.map(({ x, y }) => `${x},${y}`).join(" ");
  const first = points.at(0);
  const last = points.at(-1);

  return (
    <svg viewBox="0 0 360 215" width="100%" role="img"
      aria-label="Son altı ayın satış tutarları"
      className="home-chart home-sales-line"
    >
      <desc>{points.map(({ label, amountLabel, count }) => `${label}: ${amountLabel}, ${count} satış`).join("; ")}</desc>
      <text x={LEFT - 6} y="12" textAnchor="end" className="home-sales-axis">bin TL</text>
      {ticks.map((tick) => (
        <g key={tick}>
          <line x1={LEFT} x2={RIGHT} y1={y(tick * unit)} y2={y(tick * unit)}
            className={tick === 0 ? "home-sales-zero" : "home-sales-grid"} />
          <text x={LEFT - 6} y={y(tick * unit) + 3} textAnchor="end" className="home-sales-axis">
            {formatAxis(tick)}
          </text>
        </g>
      ))}
      {first && last && (
        <>
          <polygon points={`${first.x},${y(0)} ${line} ${last.x},${y(0)}`} className="home-sales-area" />
          <polyline points={line} className="home-sales-trend" />
        </>
      )}
      {points.map(({ key, label, amountLabel, count, x, y }) => (
        <g key={key}>
          <circle cx={x} cy={y} r="3.8" className="home-sales-dot" />
          <text x={x} y={y - 9} textAnchor="middle" className="home-sales-value">{amountLabel}</text>
          <text x={x} y="190" textAnchor="middle" className="home-sales-month">{label}</text>
          <text x={x} y="204" textAnchor="middle" className="home-sales-count">{count} satış</text>
        </g>
      ))}
    </svg>
  );
}
