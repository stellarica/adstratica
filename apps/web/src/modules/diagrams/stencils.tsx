import type { ReactNode } from 'react';
import {
  DIAGRAM_STENCIL_CATALOG,
  DIAGRAM_STENCIL_CATEGORIES,
  getDiagramStencilMeta,
  getStrokeDasharray,
  sanitizeDiagramColor,
  stripControlChars,
  type AdstraticaDiagramNode,
  type DiagramArrowheadType,
  type DiagramStencilCategory,
  type DiagramStencilId,
  type DiagramStencilMeta,
} from '@adstratica/shared';

export { DIAGRAM_STENCIL_CATALOG, DIAGRAM_STENCIL_CATEGORIES, getDiagramStencilMeta };

export function filterStencilsByQuery(
  query: string,
  category: DiagramStencilCategory | 'all' = 'all',
): DiagramStencilMeta[] {
  const q = query.trim().toLowerCase();
  return DIAGRAM_STENCIL_CATALOG.filter((item) => {
    if (category !== 'all' && item.category !== category) return false;
    if (!q) return true;
    return (
      item.name.toLowerCase().includes(q) ||
      item.id.toLowerCase().includes(q) ||
      item.categoryLabel.toLowerCase().includes(q) ||
      item.keywords.some((kw) => kw.toLowerCase().includes(q))
    );
  });
}

export function renderStencilGlyphJsx(
  stencil: DiagramStencilId,
  gx: number,
  gy: number,
  stroke: string,
): ReactNode {
  switch (stencil) {
    case 'server':
      return (
        <g transform={`translate(${gx} ${gy})`} stroke={stroke} fill="none" strokeWidth={1.5}>
          <rect x={2} y={2} width={20} height={6} rx={1.5} />
          <rect x={2} y={10} width={20} height={6} rx={1.5} />
          <rect x={2} y={18} width={20} height={4} rx={1} />
          <circle cx={5.5} cy={5} r={1} fill={stroke} />
          <circle cx={5.5} cy={13} r={1} fill={stroke} />
        </g>
      );
    case 'vm':
      return (
        <g transform={`translate(${gx} ${gy})`} stroke={stroke} fill="none" strokeWidth={1.5}>
          <rect x={2} y={2} width={20} height={20} rx={3} strokeDasharray="3 2" />
          <rect x={6} y={6} width={12} height={12} rx={2} />
          <path d="M 9 10 L 12 15 L 15 10" strokeLinecap="round" strokeLinejoin="round" />
        </g>
      );
    case 'container-pod':
      return (
        <g transform={`translate(${gx} ${gy})`} stroke={stroke} fill="none" strokeWidth={1.5}>
          <polygon points="12,2 21,7 21,17 12,22 3,17 3,7" />
          <line x1={8} y1={8} x2={8} y2={16} />
          <line x1={12} y1={6.5} x2={12} y2={17.5} />
          <line x1={16} y1={8} x2={16} y2={16} />
        </g>
      );
    case 'cache':
      return (
        <g transform={`translate(${gx} ${gy})`} stroke={stroke} fill="none" strokeWidth={1.5}>
          <polygon points="12,2 22,7 12,12 2,7" />
          <polyline points="2,12 12,17 22,12" />
          <polyline points="2,17 12,22 22,17" />
        </g>
      );
    case 'storage-bucket':
      return (
        <g transform={`translate(${gx} ${gy})`} stroke={stroke} fill="none" strokeWidth={1.5}>
          <ellipse cx={12} cy={6} rx={8} ry={3} />
          <path d="M 4 6 L 6.5 20 C 7 21.5 17 21.5 17.5 20 L 20 6" />
        </g>
      );
    case 'message-queue':
      return (
        <g transform={`translate(${gx} ${gy})`} stroke={stroke} fill="none" strokeWidth={1.5}>
          <rect x={2} y={5} width={20} height={14} rx={4} />
          <line x1={8} y1={7} x2={8} y2={17} />
          <line x1={13} y1={7} x2={13} y2={17} />
          <polyline points="16,9.5 19,12 16,14.5" />
        </g>
      );
    case 'load-balancer':
      return (
        <g transform={`translate(${gx} ${gy})`} stroke={stroke} fill="none" strokeWidth={1.5}>
          <circle cx={5} cy={12} r={2.5} />
          <circle cx={19} cy={6} r={2} />
          <circle cx={19} cy={12} r={2} />
          <circle cx={19} cy={18} r={2} />
          <path d="M 7.5 12 L 17 6 M 7.5 12 L 17 12 M 7.5 12 L 17 18" />
        </g>
      );
    case 'api-gateway':
      return (
        <g transform={`translate(${gx} ${gy})`} stroke={stroke} fill="none" strokeWidth={1.5}>
          <path d="M 7 3 L 3 3 L 3 21 L 7 21 M 17 3 L 21 3 L 21 21 L 17 21" />
          <line x1={12} y1={4} x2={12} y2={20} strokeDasharray="2.5 2" />
          <path d="M 6 12 L 18 12 M 15 9 L 18 12 L 15 15" />
        </g>
      );
    case 'cdn':
      return (
        <g transform={`translate(${gx} ${gy})`} stroke={stroke} fill="none" strokeWidth={1.5}>
          <circle cx={12} cy={12} r={9} />
          <ellipse cx={12} cy={12} rx={4} ry={9} />
          <line x1={3} y1={12} x2={21} y2={12} />
        </g>
      );
    case 'router':
      return (
        <g transform={`translate(${gx} ${gy})`} stroke={stroke} fill="none" strokeWidth={1.5}>
          <circle cx={12} cy={12} r={9.5} />
          <path d="M 12 5 L 12 9 M 12 15 L 12 19 M 5 12 L 9 12 M 15 12 L 19 12" />
          <polyline points="10,7 12,9 14,7" />
          <polyline points="10,17 12,15 14,17" />
        </g>
      );
    case 'switch':
      return (
        <g transform={`translate(${gx} ${gy})`} stroke={stroke} fill="none" strokeWidth={1.5}>
          <rect x={2} y={5} width={20} height={14} rx={2} />
          <path d="M 6 9 L 18 9 M 15 7 L 18 9 L 15 11" />
          <path d="M 18 15 L 6 15 M 9 13 L 6 15 L 9 17" />
        </g>
      );
    case 'firewall':
      return (
        <g transform={`translate(${gx} ${gy})`} stroke={stroke} fill="none" strokeWidth={1.5}>
          <rect x={2} y={3} width={20} height={18} rx={2} />
          <line x1={2} y1={9} x2={22} y2={9} />
          <line x1={2} y1={15} x2={22} y2={15} />
          <line x1={10} y1={3} x2={10} y2={9} />
          <line x1={15} y1={9} x2={15} y2={15} />
          <line x1={9} y1={15} x2={9} y2={21} />
        </g>
      );
    case 'tunnel-vpn':
      return (
        <g transform={`translate(${gx} ${gy})`} stroke={stroke} fill="none" strokeWidth={1.5}>
          <path d="M 3 16 A 9 9 0 0 1 21 16" />
          <path d="M 6.5 16 A 5.5 5.5 0 0 1 17.5 16" />
          <rect x={9} y={13} width={6} height={6} rx={1} />
        </g>
      );
    case 'dns':
      return (
        <g transform={`translate(${gx} ${gy})`} stroke={stroke} fill="none" strokeWidth={1.5}>
          <rect x={3} y={3} width={18} height={7} rx={1.5} />
          <rect x={3} y={14} width={7} height={6} rx={1} />
          <rect x={14} y={14} width={7} height={6} rx={1} />
          <path d="M 12 10 L 12 12 L 6.5 12 L 6.5 14 M 12 12 L 17.5 12 L 17.5 14" />
        </g>
      );
    case 'desktop-client':
      return (
        <g transform={`translate(${gx} ${gy})`} stroke={stroke} fill="none" strokeWidth={1.5}>
          <rect x={2} y={3} width={20} height={14} rx={2} />
          <line x1={2} y1={7} x2={22} y2={7} />
          <line x1={8} y1={21} x2={16} y2={21} />
          <line x1={12} y1={17} x2={12} y2={21} />
        </g>
      );
    case 'mobile-client':
      return (
        <g transform={`translate(${gx} ${gy})`} stroke={stroke} fill="none" strokeWidth={1.5}>
          <rect x={6} y={2} width={12} height={20} rx={2.5} />
          <line x1={10} y1={4.5} x2={14} y2={4.5} />
          <circle cx={12} cy={19} r={1} fill={stroke} />
        </g>
      );
    case 'auth-iam':
      return (
        <g transform={`translate(${gx} ${gy})`} stroke={stroke} fill="none" strokeWidth={1.5}>
          <path d="M 12 2 L 20 5.5 L 20 12 C 20 16.8 16.5 20.2 12 22 C 7.5 20.2 4 16.8 4 12 L 4 5.5 Z" />
          <circle cx={12} cy={10.5} r={2} />
          <line x1={12} y1={12.5} x2={12} y2={16.5} />
        </g>
      );
    case 'microservice':
      return (
        <g transform={`translate(${gx} ${gy})`} stroke={stroke} fill="none" strokeWidth={1.5}>
          <polygon points="12,2 21,7 21,17 12,22 3,17 3,7" />
          <circle cx={12} cy={12} r={3.5} />
        </g>
      );
    case 'external-system':
      return (
        <g transform={`translate(${gx} ${gy})`} stroke={stroke} fill="none" strokeWidth={1.5}>
          <rect x={3} y={5} width={14} height={14} rx={2} />
          <path d="M 13 11 L 21 3 M 16 3 L 21 3 L 21 8" />
        </g>
      );
    default:
      return null;
  }
}

export function StencilPaletteIcon({
  stencil,
  size = 24,
}: {
  stencil: DiagramStencilId;
  size?: number;
}) {
  const meta = getDiagramStencilMeta(stencil);
  const stroke = sanitizeDiagramColor(meta.defaultStyle.stroke, '#334155');
  const fill = sanitizeDiagramColor(meta.defaultStyle.fill, '#f8fafc');

  const renderThumbnail = (): ReactNode => {
    switch (stencil) {
      case 'database':
        return (
          <g stroke={stroke} fill={fill} strokeWidth={1.5}>
            <path d="M 4 7 L 4 18 A 8 3.5 0 0 0 20 18 L 20 7 Z" />
            <ellipse cx={12} cy={7} rx={8} ry={3.5} />
          </g>
        );
      case 'cloud':
        return (
          <path
            d="M 6.5 18 C 3 18, 2.5 13, 5.5 12 C 5.5 8, 10 6.5, 12.5 9 C 15 6.5, 19.5 8.5, 19 12 C 21.5 13, 21 18, 17.5 18 Z"
            fill={fill}
            stroke={stroke}
            strokeWidth={1.5}
          />
        );
      case 'vpc-zone':
        return (
          <g stroke={stroke} fill={fill} strokeWidth={1.5}>
            <rect x={2.5} y={3} width={19} height={18} rx={3} strokeDasharray="3 2" />
            <rect x={5} y={5.5} width={9} height={3.5} rx={1} fill={stroke} stroke="none" />
          </g>
        );
      case 'process':
        return <rect x={3} y={5} width={18} height={14} rx={2.5} fill={fill} stroke={stroke} strokeWidth={1.5} />;
      case 'decision':
        return <polygon points="12,3 21,12 12,21 3,12" fill={fill} stroke={stroke} strokeWidth={1.5} />;
      case 'terminator':
        return <rect x={2.5} y={6.5} width={19} height={11} rx={5.5} fill={fill} stroke={stroke} strokeWidth={1.5} />;
      case 'io-parallelogram':
        return <polygon points="6,5 21,5 18,19 3,19" fill={fill} stroke={stroke} strokeWidth={1.5} />;
      case 'document':
        return (
          <path
            d="M 4 4 L 20 4 L 20 17.5 Q 16 21, 12 18 T 4 18 Z"
            fill={fill}
            stroke={stroke}
            strokeWidth={1.5}
          />
        );
      case 'actor-user':
        return (
          <g stroke={stroke} fill="none" strokeWidth={1.5} strokeLinecap="round">
            <circle cx={12} cy={6} r={3} fill={fill} />
            <line x1={12} y1={9} x2={12} y2={15.5} />
            <line x1={7} y1={11.5} x2={17} y2={11.5} />
            <line x1={12} y1={15.5} x2={8} y2={21} />
            <line x1={12} y1={15.5} x2={16} y2={21} />
          </g>
        );
      case 'text-label':
        return (
          <g stroke={stroke} fill="none" strokeWidth={1.6} strokeLinecap="round">
            <path d="M 5 6 L 19 6 M 12 6 L 12 19 M 9 19 L 15 19" />
          </g>
        );
      case 'sql-table':
        return (
          <g stroke={stroke} fill={fill} strokeWidth={1.4}>
            <rect x={3} y={3} width={18} height={18} rx={2} />
            <line x1={3} y1={8.5} x2={21} y2={8.5} />
            <line x1={3} y1={13.5} x2={21} y2={13.5} strokeOpacity={0.45} />
            <line x1={8.5} y1={8.5} x2={8.5} y2={21} strokeOpacity={0.45} />
          </g>
        );
      case 'uml-class':
        return (
          <g stroke={stroke} fill={fill} strokeWidth={1.4}>
            <rect x={3} y={3} width={18} height={18} rx={2} />
            <line x1={3} y1={8.5} x2={21} y2={8.5} />
            <line x1={3} y1={14.5} x2={21} y2={14.5} />
          </g>
        );
      case 'uml-component':
        return (
          <g stroke={stroke} fill={fill} strokeWidth={1.4}>
            <rect x={5} y={4} width={16} height={16} rx={2} />
            <rect x={2.5} y={7.5} width={5} height={3.5} rx={0.8} />
            <rect x={2.5} y={13} width={5} height={3.5} rx={0.8} />
          </g>
        );
      default:
        return renderStencilGlyphJsx(stencil, 0, 0, stroke);
    }
  };

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
      className="shrink-0"
    >
      {renderThumbnail()}
    </svg>
  );
}

export function DiagramArrowheadSvg({
  arrow,
  point,
  angle,
  stroke,
  strokeWidth,
}: {
  arrow?: DiagramArrowheadType;
  point: { x: number; y: number };
  angle: number;
  stroke: string;
  strokeWidth: number;
}) {
  if (!arrow || arrow === 'none') return null;
  const safeStroke = sanitizeDiagramColor(stroke, '#475569');
  const sw = Math.max(1.4, strokeWidth);
  const transform = `translate(${point.x} ${point.y}) rotate(${Math.round(angle * 100) / 100})`;

  switch (arrow) {
    case 'arrow':
      return (
        <g transform={transform} data-arrowhead="arrow">
          <path
            d="M 0 0 L -11 -5 L -8.5 0 L -11 5 Z"
            fill={safeStroke}
            stroke={safeStroke}
            strokeWidth={1}
            strokeLinejoin="round"
          />
        </g>
      );
    case 'open-arrow':
      return (
        <g transform={transform} data-arrowhead="open-arrow">
          <path
            d="M -11 -5 L 0 0 L -11 5"
            fill="none"
            stroke={safeStroke}
            strokeWidth={sw}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </g>
      );
    case 'uml-inheritance':
      return (
        <g transform={transform} data-arrowhead="uml-inheritance">
          <path
            d="M 0 0 L -13 -6.5 L -13 6.5 Z"
            fill="#ffffff"
            stroke={safeStroke}
            strokeWidth={sw}
            strokeLinejoin="round"
          />
        </g>
      );
    case 'uml-composition':
      return (
        <g transform={transform} data-arrowhead="uml-composition">
          <path
            d="M 0 0 L -8 -5 L -16 0 L -8 5 Z"
            fill={safeStroke}
            stroke={safeStroke}
            strokeWidth={sw}
            strokeLinejoin="round"
          />
        </g>
      );
    case 'uml-aggregation':
      return (
        <g transform={transform} data-arrowhead="uml-aggregation">
          <path
            d="M 0 0 L -8 -5 L -16 0 L -8 5 Z"
            fill="#ffffff"
            stroke={safeStroke}
            strokeWidth={sw}
            strokeLinejoin="round"
          />
        </g>
      );
    case 'er-one':
      return (
        <g transform={transform} data-arrowhead="er-one">
          <path d="M -8 -6 L -8 6" fill="none" stroke={safeStroke} strokeWidth={sw} strokeLinecap="round" />
        </g>
      );
    case 'er-one-only':
      return (
        <g transform={transform} data-arrowhead="er-one-only">
          <path
            d="M -6 -6 L -6 6 M -11 -6 L -11 6"
            fill="none"
            stroke={safeStroke}
            strokeWidth={sw}
            strokeLinecap="round"
          />
        </g>
      );
    case 'er-zero-or-one':
      return (
        <g transform={transform} data-arrowhead="er-zero-or-one">
          <path d="M -6 -6 L -6 6" fill="none" stroke={safeStroke} strokeWidth={sw} strokeLinecap="round" />
          <circle cx={-14} cy={0} r={4} fill="#ffffff" stroke={safeStroke} strokeWidth={sw} />
        </g>
      );
    case 'er-many':
      return (
        <g transform={transform} data-arrowhead="er-many">
          <path
            d="M 0 -6 L -12 0 L 0 6 M -12 0 L 0 0"
            fill="none"
            stroke={safeStroke}
            strokeWidth={sw}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </g>
      );
    case 'er-one-or-many':
      return (
        <g transform={transform} data-arrowhead="er-one-or-many">
          <path
            d="M 0 -6 L -12 0 L 0 6 M -12 0 L 0 0 M -14 -6 L -14 6"
            fill="none"
            stroke={safeStroke}
            strokeWidth={sw}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </g>
      );
    case 'er-zero-or-many':
      return (
        <g transform={transform} data-arrowhead="er-zero-or-many">
          <path
            d="M 0 -6 L -12 0 L 0 6 M -12 0 L 0 0"
            fill="none"
            stroke={safeStroke}
            strokeWidth={sw}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <circle cx={-17} cy={0} r={4} fill="#ffffff" stroke={safeStroke} strokeWidth={sw} />
        </g>
      );
  }
}

export function DiagramStencilShape({ node }: { node: AdstraticaDiagramNode }) {
  const meta = getDiagramStencilMeta(node.stencil);
  const fill = sanitizeDiagramColor(node.style?.fill, meta.defaultStyle.fill);
  const stroke = sanitizeDiagramColor(node.style?.stroke, meta.defaultStyle.stroke);
  const textColor = sanitizeDiagramColor(node.style?.textColor, meta.defaultStyle.textColor);
  const sw = node.style?.strokeWidth ?? meta.defaultStyle.strokeWidth ?? 1.8;
  const dash = getStrokeDasharray(node.style?.strokeStyle ?? meta.defaultStyle.strokeStyle);
  const opacity = node.style?.opacity ?? 1;
  const fontSize = node.style?.fontSize ?? 12;
  const rx = node.style?.borderRadius ?? 8;

  const { x, y, width: w, height: h } = node;
  const cx = x + w / 2;
  const cy = y + h / 2;
  const cleanLabel = stripControlChars(node.label, 180);
  const cleanSub = node.sublabel ? stripControlChars(node.sublabel, 180) : '';

  // 1. Zone / VPC / Subnet container
  if (node.isZone || node.stencil === 'vpc-zone') {
    const pillW = Math.min(
      Math.max(40, w - 20),
      Math.max(110, cleanLabel.length * 7.4 + (cleanSub ? cleanSub.length * 6.2 + 24 : 26)),
    );
    return (
      <g data-node-id={node.id} data-stencil={node.stencil} opacity={opacity}>
        <rect
          x={x}
          y={y}
          width={w}
          height={h}
          rx={10}
          fill={fill}
          stroke={stroke}
          strokeWidth={sw}
          strokeDasharray={dash}
        />
        <rect
          x={x + 10}
          y={y + 8}
          width={pillW}
          height={22}
          rx={5}
          fill="#ffffff"
          fillOpacity={0.9}
          stroke={stroke}
          strokeWidth={1}
        />
        <text x={x + 18} y={y + 23} fontSize={fontSize} fontWeight={700} fill={textColor}>
          {cleanLabel}
          {cleanSub ? ` · ${cleanSub}` : ''}
        </text>
      </g>
    );
  }

  // 2. Database cylinder
  if (node.stencil === 'database') {
    const ry = Math.min(16, Math.max(9, h * 0.15));
    const topY = y + ry;
    const botY = y + h - ry;
    const rxCyl = w / 2;
    return (
      <g data-node-id={node.id} data-stencil="database" opacity={opacity}>
        <path
          d={`M ${x} ${topY} L ${x} ${botY} A ${rxCyl} ${ry} 0 0 0 ${x + w} ${botY} L ${x + w} ${topY} Z`}
          fill={fill}
          stroke={stroke}
          strokeWidth={sw}
          strokeDasharray={dash}
        />
        <ellipse cx={cx} cy={topY} rx={rxCyl} ry={ry} fill={fill} stroke={stroke} strokeWidth={sw} />
        <path
          d={`M ${x} ${topY + ry * 0.9} A ${rxCyl} ${ry} 0 0 0 ${x + w} ${topY + ry * 0.9}`}
          fill="none"
          stroke={stroke}
          strokeWidth={1.1}
          opacity={0.65}
        />
        <text
          x={cx}
          y={cy + (cleanSub ? 2 : 8)}
          fontSize={fontSize}
          fontWeight={700}
          fill={textColor}
          textAnchor="middle"
        >
          {cleanLabel}
        </text>
        {cleanSub && (
          <text x={cx} y={cy + 18} fontSize={10} fill={textColor} opacity={0.75} textAnchor="middle">
            {cleanSub}
          </text>
        )}
      </g>
    );
  }

  // 3. Cloud shape
  if (node.stencil === 'cloud') {
    const d = [
      `M ${x + w * 0.24} ${y + h * 0.78}`,
      `C ${x + w * 0.06} ${y + h * 0.78}, ${x + w * 0.04} ${y + h * 0.5}, ${x + w * 0.18} ${y + h * 0.44}`,
      `C ${x + w * 0.18} ${y + h * 0.22}, ${x + w * 0.42} ${y + h * 0.14}, ${x + w * 0.54} ${y + h * 0.28}`,
      `C ${x + w * 0.66} ${y + h * 0.14}, ${x + w * 0.88} ${y + h * 0.24}, ${x + w * 0.85} ${y + h * 0.45}`,
      `C ${x + w * 0.97} ${y + h * 0.5}, ${x + w * 0.95} ${y + h * 0.78}, ${x + w * 0.77} ${y + h * 0.78}`,
      'Z',
    ].join(' ');
    return (
      <g data-node-id={node.id} data-stencil="cloud" opacity={opacity}>
        <path d={d} fill={fill} stroke={stroke} strokeWidth={sw} strokeDasharray={dash} />
        <text
          x={cx}
          y={cy + (cleanSub ? 0 : 5)}
          fontSize={fontSize}
          fontWeight={700}
          fill={textColor}
          textAnchor="middle"
        >
          {cleanLabel}
        </text>
        {cleanSub && (
          <text x={cx} y={cy + 15} fontSize={10} fill={textColor} opacity={0.75} textAnchor="middle">
            {cleanSub}
          </text>
        )}
      </g>
    );
  }

  // 4. Decision Diamond
  if (node.stencil === 'decision') {
    const pts = `${cx},${y} ${x + w},${cy} ${cx},${y + h} ${x},${cy}`;
    return (
      <g data-node-id={node.id} data-stencil="decision" opacity={opacity}>
        <polygon points={pts} fill={fill} stroke={stroke} strokeWidth={sw} strokeDasharray={dash} />
        <text x={cx} y={cy + 4} fontSize={fontSize} fontWeight={600} fill={textColor} textAnchor="middle">
          {cleanLabel}
        </text>
      </g>
    );
  }

  // 5. Terminator
  if (node.stencil === 'terminator') {
    const pillRx = Math.min(w / 2, h / 2);
    return (
      <g data-node-id={node.id} data-stencil="terminator" opacity={opacity}>
        <rect
          x={x}
          y={y}
          width={w}
          height={h}
          rx={pillRx}
          fill={fill}
          stroke={stroke}
          strokeWidth={sw}
          strokeDasharray={dash}
        />
        <text x={cx} y={cy + 4} fontSize={fontSize} fontWeight={600} fill={textColor} textAnchor="middle">
          {cleanLabel}
        </text>
      </g>
    );
  }

  // 6. I/O Parallelogram
  if (node.stencil === 'io-parallelogram') {
    const skew = Math.min(22, w * 0.16);
    const pts = `${x + skew},${y} ${x + w},${y} ${x + w - skew},${y + h} ${x},${y + h}`;
    return (
      <g data-node-id={node.id} data-stencil="io-parallelogram" opacity={opacity}>
        <polygon points={pts} fill={fill} stroke={stroke} strokeWidth={sw} strokeDasharray={dash} />
        <text x={cx} y={cy + 4} fontSize={fontSize} fontWeight={600} fill={textColor} textAnchor="middle">
          {cleanLabel}
        </text>
      </g>
    );
  }

  // 7. Document
  if (node.stencil === 'document') {
    const waveY = y + h - 10;
    const d = `M ${x} ${y} L ${x + w} ${y} L ${x + w} ${waveY} Q ${x + w * 0.75} ${y + h + 6}, ${cx} ${waveY} T ${x} ${waveY} Z`;
    return (
      <g data-node-id={node.id} data-stencil="document" opacity={opacity}>
        <path d={d} fill={fill} stroke={stroke} strokeWidth={sw} strokeDasharray={dash} />
        <text x={cx} y={cy} fontSize={fontSize} fontWeight={600} fill={textColor} textAnchor="middle">
          {cleanLabel}
        </text>
      </g>
    );
  }

  // 8. Actor / User
  if (node.stencil === 'actor-user') {
    const headR = Math.min(12, h * 0.13);
    const headCy = y + headR + 6;
    const bodyTop = headCy + headR;
    const bodyBot = y + h * 0.56;
    const armY = bodyTop + (bodyBot - bodyTop) * 0.35;
    const legBot = y + h - 22;
    return (
      <g data-node-id={node.id} data-stencil="actor-user" opacity={opacity}>
        <circle cx={cx} cy={headCy} r={headR} fill={fill} stroke={stroke} strokeWidth={sw} />
        <line x1={cx} y1={bodyTop} x2={cx} y2={bodyBot} stroke={stroke} strokeWidth={sw} strokeLinecap="round" />
        <line x1={cx - 18} y1={armY} x2={cx + 18} y2={armY} stroke={stroke} strokeWidth={sw} strokeLinecap="round" />
        <line x1={cx} y1={bodyBot} x2={cx - 15} y2={legBot} stroke={stroke} strokeWidth={sw} strokeLinecap="round" />
        <line x1={cx} y1={bodyBot} x2={cx + 15} y2={legBot} stroke={stroke} strokeWidth={sw} strokeLinecap="round" />
        <text x={cx} y={y + h - 5} fontSize={fontSize} fontWeight={600} fill={textColor} textAnchor="middle">
          {cleanLabel}
        </text>
      </g>
    );
  }

  // 9. Text Label
  if (node.stencil === 'text-label') {
    return (
      <g data-node-id={node.id} data-stencil="text-label" opacity={opacity}>
        {fill !== 'transparent' && fill !== 'none' && (
          <rect x={x} y={y} width={w} height={h} rx={4} fill={fill} />
        )}
        <text x={x + 6} y={cy + 4} fontSize={fontSize} fontWeight={600} fill={textColor}>
          {cleanLabel}
        </text>
      </g>
    );
  }

  // 10. SQL Table / ER Entity
  if (node.stencil === 'sql-table') {
    const headerH = 28;
    const fields = node.entityFields ?? [];
    const rowH = 24;
    return (
      <g data-node-id={node.id} data-stencil="sql-table" opacity={opacity}>
        <rect
          x={x}
          y={y}
          width={w}
          height={h}
          rx={6}
          fill={fill}
          stroke={stroke}
          strokeWidth={sw}
          strokeDasharray={dash}
        />
        <path
          d={`M ${x} ${y + 6} A 6 6 0 0 1 ${x + 6} ${y} L ${x + w - 6} ${y} A 6 6 0 0 1 ${x + w} ${y + 6} L ${x + w} ${y + headerH} L ${x} ${y + headerH} Z`}
          fill={stroke}
          fillOpacity={0.12}
        />
        <line x1={x} y1={y + headerH} x2={x + w} y2={y + headerH} stroke={stroke} strokeWidth={1.4} />
        <text x={x + 12} y={y + 18.5} fontSize={fontSize} fontWeight={700} fill={textColor}>
          {cleanLabel}
        </text>
        {fields.map((field, idx) => {
          const ry = y + headerH + idx * rowH;
          if (ry + rowH > y + h + 4) return null;
          const badgeText =
            field.isPrimaryKey && field.isForeignKey
              ? 'PK·FK'
              : field.isPrimaryKey
                ? 'PK'
                : field.isForeignKey
                  ? 'FK'
                  : field.isUnique
                    ? 'UQ'
                    : '';
          const badgeFill = field.isPrimaryKey
            ? '#fef3c7'
            : field.isForeignKey
              ? '#e0e7ff'
              : '#f1f5f9';
          const badgeTextCol = field.isPrimaryKey
            ? '#b45309'
            : field.isForeignKey
              ? '#4338ca'
              : '#475569';
          return (
            <g key={field.id || idx}>
              {idx > 0 && (
                <line
                  x1={x}
                  y1={ry}
                  x2={x + w}
                  y2={ry}
                  stroke={stroke}
                  strokeOpacity={0.18}
                  strokeWidth={1}
                />
              )}
              {badgeText && (
                <>
                  <rect x={x + 8} y={ry + 5} width={32} height={14} rx={3} fill={badgeFill} />
                  <text
                    x={x + 24}
                    y={ry + 15}
                    fontSize={8.5}
                    fontWeight={700}
                    fill={badgeTextCol}
                    textAnchor="middle"
                  >
                    {badgeText}
                  </text>
                </>
              )}
              <text
                x={x + (badgeText ? 46 : 12)}
                y={ry + 16}
                fontSize={11}
                fontWeight={field.isPrimaryKey ? 700 : 500}
                fill={textColor}
              >
                {stripControlChars(field.name, 96)}
              </text>
              {field.type && (
                <text
                  x={x + w - 10}
                  y={ry + 16}
                  fontSize={10}
                  fill={textColor}
                  opacity={0.68}
                  textAnchor="end"
                >
                  {stripControlChars(field.type, 64)}
                </text>
              )}
            </g>
          );
        })}
      </g>
    );
  }

  // 11. UML Class Box
  if (node.stencil === 'uml-class') {
    const cleanStereo = node.umlStereotype ? stripControlChars(node.umlStereotype, 64).trim() : '';
    const hasStereo = Boolean(cleanStereo);
    const headerH = hasStereo ? 38 : 28;
    const attrs = node.umlAttributes ?? [];
    const methods = node.umlMethods ?? [];
    const lineH = 19;
    const attrSectionH = Math.max(22, attrs.length * lineH + 8);
    const divider2Y = Math.min(y + h - 20, y + headerH + attrSectionH);

    return (
      <g data-node-id={node.id} data-stencil="uml-class" opacity={opacity}>
        <rect
          x={x}
          y={y}
          width={w}
          height={h}
          rx={4}
          fill={fill}
          stroke={stroke}
          strokeWidth={sw}
          strokeDasharray={dash}
        />
        <rect x={x} y={y} width={w} height={headerH} rx={4} fill={stroke} fillOpacity={0.09} />
        {hasStereo && (
          <text x={cx} y={y + 13} fontSize={9.5} fill={textColor} opacity={0.75} textAnchor="middle">
            «{cleanStereo}»
          </text>
        )}
        <text
          x={cx}
          y={y + (hasStereo ? 29 : 19)}
          fontSize={fontSize}
          fontWeight={700}
          fill={textColor}
          textAnchor="middle"
        >
          {cleanLabel}
        </text>
        <line x1={x} y1={y + headerH} x2={x + w} y2={y + headerH} stroke={stroke} strokeWidth={1.3} />
        {attrs.map((a, idx) => {
          const ay = y + headerH + 15 + idx * lineH;
          if (ay > divider2Y - 2) return null;
          return (
            <text
              key={a.id || idx}
              x={x + 10}
              y={ay}
              fontSize={10.5}
              fontFamily="monospace"
              fill={textColor}
            >
              {`${a.visibility ?? '+'} ${stripControlChars(a.signature, 140)}`}
            </text>
          );
        })}
        <line x1={x} y1={divider2Y} x2={x + w} y2={divider2Y} stroke={stroke} strokeWidth={1.3} />
        {methods.map((m, idx) => {
          const my = divider2Y + 15 + idx * lineH;
          if (my > y + h - 4) return null;
          return (
            <text
              key={m.id || idx}
              x={x + 10}
              y={my}
              fontSize={10.5}
              fontFamily="monospace"
              fill={textColor}
            >
              {`${m.visibility ?? '+'} ${stripControlChars(m.signature, 140)}`}
            </text>
          );
        })}
      </g>
    );
  }

  // 12. UML Component
  if (node.stencil === 'uml-component') {
    return (
      <g data-node-id={node.id} data-stencil="uml-component" opacity={opacity}>
        <rect
          x={x + 6}
          y={y}
          width={w - 6}
          height={h}
          rx={6}
          fill={fill}
          stroke={stroke}
          strokeWidth={sw}
          strokeDasharray={dash}
        />
        <rect x={x} y={y + 16} width={14} height={10} rx={2} fill={fill} stroke={stroke} strokeWidth={1.5} />
        <rect x={x} y={y + 34} width={14} height={10} rx={2} fill={fill} stroke={stroke} strokeWidth={1.5} />
        <g transform={`translate(${x + w - 26} ${y + 8})`} stroke={stroke} fill="none" strokeWidth={1.3}>
          <rect x={4} y={0} width={14} height={16} rx={1.5} />
          <rect x={0} y={3} width={7} height={4} fill={fill} />
          <rect x={0} y={9} width={7} height={4} fill={fill} />
        </g>
        {cleanSub && (
          <text x={cx + 4} y={cy - 4} fontSize={10} fill={textColor} opacity={0.75} textAnchor="middle">
            {cleanSub}
          </text>
        )}
        <text
          x={cx + 4}
          y={cy + (cleanSub ? 12 : 5)}
          fontSize={fontSize}
          fontWeight={700}
          fill={textColor}
          textAnchor="middle"
        >
          {cleanLabel}
        </text>
      </g>
    );
  }

  // 13. Standard Process rectangle
  if (node.stencil === 'process') {
    return (
      <g data-node-id={node.id} data-stencil="process" opacity={opacity}>
        <rect
          x={x}
          y={y}
          width={w}
          height={h}
          rx={rx}
          fill={fill}
          stroke={stroke}
          strokeWidth={sw}
          strokeDasharray={dash}
        />
        <text
          x={cx}
          y={cy + (cleanSub ? -2 : 4)}
          fontSize={fontSize}
          fontWeight={600}
          fill={textColor}
          textAnchor="middle"
        >
          {cleanLabel}
        </text>
        {cleanSub && (
          <text x={cx} y={cy + 14} fontSize={10} fill={textColor} opacity={0.72} textAnchor="middle">
            {cleanSub}
          </text>
        )}
      </g>
    );
  }

  // 14. Rich IT Stencil Card with pure-SVG vector icon + label + sublabel
  const glyph = renderStencilGlyphJsx(node.stencil, x + 10, cy - 12, stroke);
  const textX = glyph ? x + 40 : x + 14;

  return (
    <g data-node-id={node.id} data-stencil={node.stencil} opacity={opacity}>
      <rect
        x={x}
        y={y}
        width={w}
        height={h}
        rx={rx}
        fill={fill}
        stroke={stroke}
        strokeWidth={sw}
        strokeDasharray={dash}
      />
      {glyph}
      <text x={textX} y={cy + (cleanSub ? -2 : 4)} fontSize={fontSize} fontWeight={700} fill={textColor}>
        {cleanLabel}
      </text>
      {cleanSub && (
        <text x={textX} y={cy + 14} fontSize={10} fill={textColor} opacity={0.75}>
          {cleanSub}
        </text>
      )}
    </g>
  );
}
