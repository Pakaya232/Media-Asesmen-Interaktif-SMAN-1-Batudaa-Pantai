import DOMPurify from 'dompurify';
import katex from 'katex';
import type { QuestionChartConfig } from '../types';

function renderMathInHtml(html: string): string {
  // Block math $$...$$ first, then inline math $...$
  let out = html.replace(/\$\$([\s\S]+?)\$\$/g, (_match, expr) => {
    try {
      return katex.renderToString(String(expr).trim(), {
        displayMode: true,
        throwOnError: false,
      });
    } catch {
      return `$$${expr}$$`;
    }
  });

  out = out.replace(/(?<!\\)\$([^$\n]+?)\$/g, (_match, expr) => {
    try {
      return katex.renderToString(String(expr).trim(), {
        displayMode: false,
        throwOnError: false,
      });
    } catch {
      return `$${expr}$`;
    }
  });

  return out;
}

export function sanitizeAndRenderRichHtml(rawHtml: string): string {
  const withMath = renderMathInHtml(rawHtml || '');
  return DOMPurify.sanitize(withMath, {
    ADD_TAGS: ['math', 'semantics', 'mrow', 'mi', 'mo', 'mn', 'msup', 'msub', 'mfrac', 'msqrt', 'annotation'],
    ADD_ATTR: ['style', 'class', 'colspan', 'rowspan', 'aria-hidden'],
    ALLOW_DATA_ATTR: false,
  });
}

export function QuestionChartGraphic({ config }: { config: QuestionChartConfig }) {
  const points = config.points || [];
  if (points.length === 0) return null;

  const width = 560;
  const height = 250;
  const padL = 56;
  const padR = 24;
  const padT = 28;
  const padB = 42;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const allVals = points.flatMap((p) =>
    typeof p.value2 === 'number' ? [p.value, p.value2] : [p.value]
  );
  const maxVal = Math.max(10, ...allVals);
  const minVal = Math.min(0, ...allVals);
  const range = maxVal - minVal || 1;

  const getX = (idx: number) =>
    points.length === 1 ? padL + plotW / 2 : padL + (idx / (points.length - 1)) * plotW;
  const getY = (val: number) => padT + plotH - ((val - minVal) / range) * plotH;

  const hasSeries2 = points.some((p) => typeof p.value2 === 'number');
  const line1Path = points
    .map((p, i) => `${i === 0 ? 'M' : 'L'} ${getX(i).toFixed(1)} ${getY(p.value).toFixed(1)}`)
    .join(' ');
  const line2Path = hasSeries2
    ? points
        .map((p, i) => `${i === 0 ? 'M' : 'L'} ${getX(i).toFixed(1)} ${getY(p.value2 ?? 0).toFixed(1)}`)
        .join(' ')
    : '';

  const ticks = [0, 0.25, 0.5, 0.75, 1];

  return (
    <div className="my-3 rounded-lg border border-slate-200 bg-white p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm font-bold text-slate-900">{config.title}</span>
        <div className="flex items-center gap-4 text-sm text-slate-700">
          <span className="flex items-center gap-1.5">
            <span className="inline-block h-3 w-3 rounded-sm bg-sky-600" />
            {config.seriesLabel1 || 'Seri 1'}
          </span>
          {hasSeries2 && (
            <span className="flex items-center gap-1.5">
              <span className="inline-block h-3 w-3 rounded-sm bg-amber-600" />
              {config.seriesLabel2 || 'Seri 2'}
            </span>
          )}
        </div>
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full max-w-[560px] h-auto"
        role="img"
        aria-label={config.title}
      >
        {/* Horizontal grid lines */}
        {ticks.map((t) => {
          const val = minVal + t * range;
          const y = getY(val);
          return (
            <g key={t}>
              <line x1={padL} y1={y} x2={width - padR} y2={y} stroke="#E2E8F0" strokeDasharray="3 3" />
              <text x={padL - 8} y={y + 4} textAnchor="end" fontSize="11.5" fill="#334155" className="font-mono font-semibold">
                {Math.round(val)}
              </text>
            </g>
          );
        })}

        {/* Axes */}
        <line x1={padL} y1={padT} x2={padL} y2={height - padB} stroke="#475569" strokeWidth="1.5" />
        <line x1={padL} y1={height - padB} x2={width - padR} y2={height - padB} stroke="#475569" strokeWidth="1.5" />

        {config.type === 'bar' ? (
          points.map((p, i) => {
            const groupW = plotW / Math.max(1, points.length);
            const barW = hasSeries2 ? Math.min(22, groupW * 0.34) : Math.min(34, groupW * 0.52);
            const centerX = padL + i * groupW + groupW / 2;
            const y1 = getY(p.value);
            const h1 = height - padB - y1;
            const y2 = hasSeries2 ? getY(p.value2 ?? 0) : 0;
            const h2 = hasSeries2 ? height - padB - y2 : 0;
            return (
              <g key={p.label + i}>
                <rect
                  x={hasSeries2 ? centerX - barW - 2 : centerX - barW / 2}
                  y={y1}
                  width={barW}
                  height={Math.max(1, h1)}
                  rx="2"
                  fill="#0284C7"
                />
                {hasSeries2 && (
                  <rect
                    x={centerX + 2}
                    y={y2}
                    width={barW}
                    height={Math.max(1, h2)}
                    rx="2"
                    fill="#D97706"
                  />
                )}
                <text x={centerX} y={height - padB + 16} textAnchor="middle" fontSize="11.5" fill="#0F172A" fontWeight="600">
                  {p.label}
                </text>
              </g>
            );
          })
        ) : (
          <>
            <path d={line1Path} fill="none" stroke="#0284C7" strokeWidth="2.5" />
            {hasSeries2 && <path d={line2Path} fill="none" stroke="#D97706" strokeWidth="2.5" />}
            {points.map((p, i) => {
              const cx = getX(i);
              const cy1 = getY(p.value);
              const cy2 = getY(p.value2 ?? 0);
              return (
                <g key={p.label + i}>
                  <circle cx={cx} cy={cy1} r="4" fill="#0284C7" stroke="#FFFFFF" strokeWidth="1.5" />
                  <text x={cx} y={cy1 - 8} textAnchor="middle" fontSize="11" fill="#0369A1" fontWeight="700">
                    {p.value}
                  </text>
                  {hasSeries2 && (
                    <>
                      <circle cx={cx} cy={cy2} r="4" fill="#D97706" stroke="#FFFFFF" strokeWidth="1.5" />
                      <text x={cx} y={cy2 + 14} textAnchor="middle" fontSize="11" fill="#B45309" fontWeight="700">
                        {p.value2}
                      </text>
                    </>
                  )}
                  <text x={cx} y={height - padB + 16} textAnchor="middle" fontSize="11.5" fill="#0F172A" fontWeight="600">
                    {p.label}
                  </text>
                </g>
              );
            })}
          </>
        )}

        {/* Axis labels */}
        <text x={width / 2} y={height - 5} textAnchor="middle" fontSize="11.5" fill="#1E293B" fontWeight="700">
          {config.xLabel}
        </text>
        <text
          x={14}
          y={height / 2}
          textAnchor="middle"
          fontSize="11.5"
          fill="#1E293B"
          fontWeight="700"
          transform={`rotate(-90 14 ${height / 2})`}
        >
          {config.yLabel}
        </text>
      </svg>
    </div>
  );
}

export function RichQuestionRenderer({
  html,
  chartConfig,
  className = '',
}: {
  html: string;
  chartConfig?: QuestionChartConfig | null;
  className?: string;
}) {
  const safeHtml = sanitizeAndRenderRichHtml(html);

  return (
    <div className={`tka-rich-content ${className}`}>
      <div dangerouslySetInnerHTML={{ __html: safeHtml }} />
      {chartConfig && chartConfig.points && chartConfig.points.length > 0 && (
        <QuestionChartGraphic config={chartConfig} />
      )}
    </div>
  );
}
