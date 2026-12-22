export const ADSTRATICA_DIAGRAM_SCHEMA_VERSION = 1 as const;
export const ADSTRATICA_DIAGRAM_FENCE = 'adstratica-diagram' as const;

export type DiagramStencilCategory =
  | 'infra-cloud'
  | 'networking-security'
  | 'architecture-flowchart'
  | 'data-uml';

export type DiagramStencilId =
  // Infra & Cloud
  | 'server'
  | 'vm'
  | 'container-pod'
  | 'database'
  | 'cache'
  | 'storage-bucket'
  | 'message-queue'
  | 'load-balancer'
  | 'api-gateway'
  | 'cdn'
  | 'cloud'
  | 'vpc-zone'
  // Networking & Security
  | 'router'
  | 'switch'
  | 'firewall'
  | 'tunnel-vpn'
  | 'dns'
  | 'desktop-client'
  | 'mobile-client'
  | 'auth-iam'
  // Architecture & Flowchart
  | 'process'
  | 'decision'
  | 'terminator'
  | 'io-parallelogram'
  | 'document'
  | 'actor-user'
  | 'microservice'
  | 'external-system'
  | 'text-label'
  // Data / UML
  | 'sql-table'
  | 'uml-class'
  | 'uml-component';

export type DiagramPortSide = 'top' | 'right' | 'bottom' | 'left';
export type DiagramLineStyle = 'solid' | 'dashed' | 'dotted';
export type DiagramConnectorRouting = 'straight' | 'orthogonal' | 'curved';

export type DiagramArrowheadType =
  | 'none'
  | 'arrow'
  | 'open-arrow'
  | 'uml-inheritance'
  | 'uml-composition'
  | 'uml-aggregation'
  | 'er-one'
  | 'er-one-only'
  | 'er-zero-or-one'
  | 'er-many'
  | 'er-one-or-many'
  | 'er-zero-or-many';

export interface DiagramEntityField {
  id: string;
  name: string;
  type?: string;
  isPrimaryKey?: boolean;
  isForeignKey?: boolean;
  isNullable?: boolean;
  isUnique?: boolean;
}

export interface DiagramUmlMember {
  id: string;
  visibility?: '+' | '-' | '#' | '~';
  signature: string;
  isStatic?: boolean;
  isAbstract?: boolean;
}

export interface DiagramNodeStyle {
  fill?: string;
  stroke?: string;
  textColor?: string;
  strokeWidth?: number;
  strokeStyle?: DiagramLineStyle;
  opacity?: number;
  fontSize?: number;
  borderRadius?: number;
}

export interface AdstraticaDiagramNode {
  id: string;
  stencil: DiagramStencilId;
  x: number;
  y: number;
  width: number;
  height: number;
  label: string;
  sublabel?: string;
  isZone?: boolean;
  parentZoneId?: string | null;
  zIndex?: number;
  style?: DiagramNodeStyle;
  entityFields?: DiagramEntityField[];
  umlStereotype?: string;
  umlAttributes?: DiagramUmlMember[];
  umlMethods?: DiagramUmlMember[];
  locked?: boolean;
}

export interface DiagramConnectorStyle {
  stroke?: string;
  strokeWidth?: number;
  lineStyle?: DiagramLineStyle;
  textColor?: string;
  fontSize?: number;
}

export interface AdstraticaDiagramConnector {
  id: string;
  fromNodeId: string;
  fromPort: DiagramPortSide;
  toNodeId: string;
  toPort: DiagramPortSide;
  routing: DiagramConnectorRouting;
  startArrow?: DiagramArrowheadType;
  endArrow?: DiagramArrowheadType;
  label?: string;
  sourceLabel?: string;
  targetLabel?: string;
  waypoints?: Array<{ x: number; y: number }>;
  style?: DiagramConnectorStyle;
}

export interface AdstraticaDiagramDoc {
  schemaVersion: typeof ADSTRATICA_DIAGRAM_SCHEMA_VERSION;
  kind: 'adstratica-diagram';
  id: string;
  title: string;
  description?: string;
  gridSize?: number;
  snapToGrid?: boolean;
  viewport?: {
    x: number;
    y: number;
    zoom: number;
  };
  nodes: AdstraticaDiagramNode[];
  connectors: AdstraticaDiagramConnector[];
  updatedAtMs?: number;
}

export interface DiagramStencilMeta {
  id: DiagramStencilId;
  name: string;
  category: DiagramStencilCategory;
  categoryLabel: string;
  keywords: string[];
  defaultWidth: number;
  defaultHeight: number;
  defaultLabel: string;
  defaultSublabel?: string;
  isZone?: boolean;
  defaultStyle: Required<Pick<DiagramNodeStyle, 'fill' | 'stroke' | 'textColor'>> &
    Pick<DiagramNodeStyle, 'strokeStyle' | 'strokeWidth'>;
  defaultEntityFields?: DiagramEntityField[];
  defaultUmlStereotype?: string;
  defaultUmlAttributes?: DiagramUmlMember[];
  defaultUmlMethods?: DiagramUmlMember[];
}

export const DIAGRAM_STENCIL_CATEGORIES: Array<{
  id: DiagramStencilCategory;
  label: string;
}> = [
  { id: 'infra-cloud', label: 'Infra & Cloud' },
  { id: 'networking-security', label: 'Networking & Security' },
  { id: 'architecture-flowchart', label: 'Architecture & Flowchart' },
  { id: 'data-uml', label: 'Data / UML' },
];

export const DIAGRAM_STENCIL_CATALOG: DiagramStencilMeta[] = [
  // 1. Infra & Cloud
  {
    id: 'server',
    name: 'Server',
    category: 'infra-cloud',
    categoryLabel: 'Infra & Cloud',
    keywords: ['baremetal', 'host', 'rack', 'machine', 'compute', 'linux'],
    defaultWidth: 150,
    defaultHeight: 84,
    defaultLabel: 'App Server',
    defaultSublabel: 'Linux x86_64',
    defaultStyle: { fill: '#eff6ff', stroke: '#2563eb', textColor: '#0f172a' },
  },
  {
    id: 'vm',
    name: 'VM',
    category: 'infra-cloud',
    categoryLabel: 'Infra & Cloud',
    keywords: ['virtual machine', 'instance', 'ec2', 'gce', 'hypervisor', 'kvm'],
    defaultWidth: 150,
    defaultHeight: 84,
    defaultLabel: 'Worker VM',
    defaultSublabel: '4 vCPU · 16 GB',
    defaultStyle: { fill: '#eef2ff', stroke: '#4f46e5', textColor: '#0f172a' },
  },
  {
    id: 'container-pod',
    name: 'Container/Pod',
    category: 'infra-cloud',
    categoryLabel: 'Infra & Cloud',
    keywords: ['docker', 'kubernetes', 'k8s', 'pod', 'container', 'oci'],
    defaultWidth: 150,
    defaultHeight: 84,
    defaultLabel: 'api-pod',
    defaultSublabel: 'k8s · 3 replicas',
    defaultStyle: { fill: '#ecfeff', stroke: '#0891b2', textColor: '#0f172a' },
  },
  {
    id: 'database',
    name: 'Database',
    category: 'infra-cloud',
    categoryLabel: 'Infra & Cloud',
    keywords: ['cylinder', 'sql', 'postgres', 'mysql', 'sqlite', 'rds', 'db', 'storage'],
    defaultWidth: 140,
    defaultHeight: 96,
    defaultLabel: 'PostgreSQL',
    defaultSublabel: 'Primary DB',
    defaultStyle: { fill: '#f0fdf4', stroke: '#16a34a', textColor: '#0f172a' },
  },
  {
    id: 'cache',
    name: 'Cache',
    category: 'infra-cloud',
    categoryLabel: 'Infra & Cloud',
    keywords: ['redis', 'memcached', 'valkey', 'in-memory', 'kv'],
    defaultWidth: 144,
    defaultHeight: 82,
    defaultLabel: 'Redis Cache',
    defaultSublabel: 'In-Memory',
    defaultStyle: { fill: '#fffbeb', stroke: '#d97706', textColor: '#0f172a' },
  },
  {
    id: 'storage-bucket',
    name: 'Storage Bucket',
    category: 'infra-cloud',
    categoryLabel: 'Infra & Cloud',
    keywords: ['s3', 'gcs', 'minio', 'blob', 'object storage', 'bucket'],
    defaultWidth: 144,
    defaultHeight: 88,
    defaultLabel: 'Object Bucket',
    defaultSublabel: 'S3 / Blob',
    defaultStyle: { fill: '#fefce8', stroke: '#ca8a04', textColor: '#0f172a' },
  },
  {
    id: 'message-queue',
    name: 'Message Queue',
    category: 'infra-cloud',
    categoryLabel: 'Infra & Cloud',
    keywords: ['kafka', 'rabbitmq', 'sqs', 'pubsub', 'nats', 'stream', 'bus', 'queue'],
    defaultWidth: 164,
    defaultHeight: 76,
    defaultLabel: 'Event Queue',
    defaultSublabel: 'Kafka / RabbitMQ',
    defaultStyle: { fill: '#faf5ff', stroke: '#9333ea', textColor: '#0f172a' },
  },
  {
    id: 'load-balancer',
    name: 'Load Balancer',
    category: 'infra-cloud',
    categoryLabel: 'Infra & Cloud',
    keywords: ['alb', 'nlb', 'nginx', 'haproxy', 'envoy', 'traefik', 'ingress', 'lb'],
    defaultWidth: 156,
    defaultHeight: 84,
    defaultLabel: 'Load Balancer',
    defaultSublabel: 'L4 / L7 Ingress',
    defaultStyle: { fill: '#f0f9ff', stroke: '#0284c7', textColor: '#0f172a' },
  },
  {
    id: 'api-gateway',
    name: 'API Gateway',
    category: 'infra-cloud',
    categoryLabel: 'Infra & Cloud',
    keywords: ['kong', 'apigee', 'rest', 'graphql', 'gateway', 'proxy'],
    defaultWidth: 156,
    defaultHeight: 84,
    defaultLabel: 'API Gateway',
    defaultSublabel: '/api/v1/*',
    defaultStyle: { fill: '#eef2ff', stroke: '#4338ca', textColor: '#0f172a' },
  },
  {
    id: 'cdn',
    name: 'CDN',
    category: 'infra-cloud',
    categoryLabel: 'Infra & Cloud',
    keywords: ['cloudflare', 'cloudfront', 'fastly', 'edge', 'pop', 'cache'],
    defaultWidth: 144,
    defaultHeight: 84,
    defaultLabel: 'Edge CDN',
    defaultSublabel: 'Global PoPs',
    defaultStyle: { fill: '#fff7ed', stroke: '#ea580c', textColor: '#0f172a' },
  },
  {
    id: 'cloud',
    name: 'Cloud',
    category: 'infra-cloud',
    categoryLabel: 'Infra & Cloud',
    keywords: ['internet', 'aws', 'gcp', 'azure', 'wan', 'public cloud'],
    defaultWidth: 168,
    defaultHeight: 100,
    defaultLabel: 'Public Cloud',
    defaultSublabel: 'Internet / WAN',
    defaultStyle: { fill: '#f8fafc', stroke: '#475569', textColor: '#0f172a' },
  },
  {
    id: 'vpc-zone',
    name: 'VPC/Subnet Zone',
    category: 'infra-cloud',
    categoryLabel: 'Infra & Cloud',
    keywords: ['vpc', 'subnet', 'zone', 'region', 'cluster', 'namespace', 'group', 'cidr'],
    defaultWidth: 360,
    defaultHeight: 240,
    defaultLabel: 'Private Subnet',
    defaultSublabel: '10.0.1.0/24',
    isZone: true,
    defaultStyle: {
      fill: 'rgba(99, 102, 241, 0.06)',
      stroke: '#6366f1',
      textColor: '#1e293b',
      strokeStyle: 'dashed',
      strokeWidth: 2,
    },
  },

  // 2. Networking & Security
  {
    id: 'router',
    name: 'Router',
    category: 'networking-security',
    categoryLabel: 'Networking & Security',
    keywords: ['bgp', 'ospf', 'gateway', 'nat', 'wan', 'routing', 'l3'],
    defaultWidth: 136,
    defaultHeight: 88,
    defaultLabel: 'Core Router',
    defaultSublabel: 'BGP / NAT',
    defaultStyle: { fill: '#f0fdfa', stroke: '#0d9488', textColor: '#0f172a' },
  },
  {
    id: 'switch',
    name: 'Switch',
    category: 'networking-security',
    categoryLabel: 'Networking & Security',
    keywords: ['vlan', 'l2', 'ethernet', 'lan', 'tor'],
    defaultWidth: 144,
    defaultHeight: 80,
    defaultLabel: 'L2/L3 Switch',
    defaultSublabel: 'VLAN Trunk',
    defaultStyle: { fill: '#f0fdfa', stroke: '#0f766e', textColor: '#0f172a' },
  },
  {
    id: 'firewall',
    name: 'Firewall',
    category: 'networking-security',
    categoryLabel: 'Networking & Security',
    keywords: ['waf', 'iptables', 'nftables', 'security group', 'acl', 'ids'],
    defaultWidth: 148,
    defaultHeight: 86,
    defaultLabel: 'WAF / Firewall',
    defaultSublabel: 'Zero-Trust Rules',
    defaultStyle: { fill: '#fef2f2', stroke: '#dc2626', textColor: '#0f172a' },
  },
  {
    id: 'tunnel-vpn',
    name: 'Tunnel/VPN',
    category: 'networking-security',
    categoryLabel: 'Networking & Security',
    keywords: ['wireguard', 'ipsec', 'tailscale', 'mtls', 'ssh', 'vpn', 'tunnel'],
    defaultWidth: 152,
    defaultHeight: 78,
    defaultLabel: 'WireGuard VPN',
    defaultSublabel: 'mTLS / Encrypted',
    defaultStyle: { fill: '#f5f3ff', stroke: '#7c3aed', textColor: '#0f172a' },
  },
  {
    id: 'dns',
    name: 'DNS',
    category: 'networking-security',
    categoryLabel: 'Networking & Security',
    keywords: ['route53', 'coredns', 'bind', 'domain', 'nameserver', 'resolver'],
    defaultWidth: 140,
    defaultHeight: 82,
    defaultLabel: 'Authoritative DNS',
    defaultSublabel: 'A / AAAA / SRV',
    defaultStyle: { fill: '#eff6ff', stroke: '#1d4ed8', textColor: '#0f172a' },
  },
  {
    id: 'desktop-client',
    name: 'Desktop/Browser Client',
    category: 'networking-security',
    categoryLabel: 'Networking & Security',
    keywords: ['browser', 'web', 'desktop', 'tauri', 'workstation', 'spa', 'frontend'],
    defaultWidth: 156,
    defaultHeight: 88,
    defaultLabel: 'Web / Desktop App',
    defaultSublabel: 'HTTPS Client',
    defaultStyle: { fill: '#f8fafc', stroke: '#334155', textColor: '#0f172a' },
  },
  {
    id: 'mobile-client',
    name: 'Mobile Client',
    category: 'networking-security',
    categoryLabel: 'Networking & Security',
    keywords: ['android', 'ios', 'phone', 'capacitor', 'tablet', 'app'],
    defaultWidth: 132,
    defaultHeight: 92,
    defaultLabel: 'Mobile Client',
    defaultSublabel: 'iOS / Android',
    defaultStyle: { fill: '#f8fafc', stroke: '#334155', textColor: '#0f172a' },
  },
  {
    id: 'auth-iam',
    name: 'Auth/IAM',
    category: 'networking-security',
    categoryLabel: 'Networking & Security',
    keywords: ['oauth', 'oidc', 'jwt', 'totp', 'keycloak', 'identity', 'rbac', 'sso'],
    defaultWidth: 148,
    defaultHeight: 86,
    defaultLabel: 'Auth / IAM',
    defaultSublabel: 'OIDC + TOTP',
    defaultStyle: { fill: '#fdf4ff', stroke: '#c026d3', textColor: '#0f172a' },
  },

  // 3. Architecture & Flowchart
  {
    id: 'process',
    name: 'Process',
    category: 'architecture-flowchart',
    categoryLabel: 'Architecture & Flowchart',
    keywords: ['step', 'action', 'task', 'box', 'rectangle', 'function'],
    defaultWidth: 148,
    defaultHeight: 72,
    defaultLabel: 'Process Step',
    defaultStyle: { fill: '#ffffff', stroke: '#334155', textColor: '#0f172a' },
  },
  {
    id: 'decision',
    name: 'Decision Diamond',
    category: 'architecture-flowchart',
    categoryLabel: 'Architecture & Flowchart',
    keywords: ['branch', 'if', 'condition', 'diamond', 'gateway'],
    defaultWidth: 148,
    defaultHeight: 96,
    defaultLabel: 'Valid Token?',
    defaultStyle: { fill: '#fffbeb', stroke: '#d97706', textColor: '#0f172a' },
  },
  {
    id: 'terminator',
    name: 'Terminator',
    category: 'architecture-flowchart',
    categoryLabel: 'Architecture & Flowchart',
    keywords: ['start', 'end', 'pill', 'stadium', 'trigger', 'entry'],
    defaultWidth: 140,
    defaultHeight: 60,
    defaultLabel: 'Start / End',
    defaultStyle: { fill: '#ecfdf5', stroke: '#059669', textColor: '#0f172a' },
  },
  {
    id: 'io-parallelogram',
    name: 'I/O Parallelogram',
    category: 'architecture-flowchart',
    categoryLabel: 'Architecture & Flowchart',
    keywords: ['input', 'output', 'data', 'read', 'write', 'parallelogram'],
    defaultWidth: 156,
    defaultHeight: 72,
    defaultLabel: 'Read / Write Payload',
    defaultStyle: { fill: '#f0f9ff', stroke: '#0284c7', textColor: '#0f172a' },
  },
  {
    id: 'document',
    name: 'Document',
    category: 'architecture-flowchart',
    categoryLabel: 'Architecture & Flowchart',
    keywords: ['file', 'report', 'pdf', 'markdown', 'artifact', 'log'],
    defaultWidth: 144,
    defaultHeight: 84,
    defaultLabel: 'Spec Document',
    defaultStyle: { fill: '#fefce8', stroke: '#ca8a04', textColor: '#0f172a' },
  },
  {
    id: 'actor-user',
    name: 'Actor/User',
    category: 'architecture-flowchart',
    categoryLabel: 'Architecture & Flowchart',
    keywords: ['person', 'customer', 'admin', 'operator', 'human', 'stickman', 'actor'],
    defaultWidth: 104,
    defaultHeight: 104,
    defaultLabel: 'Operator',
    defaultStyle: { fill: '#f8fafc', stroke: '#1e293b', textColor: '#0f172a' },
  },
  {
    id: 'microservice',
    name: 'Microservice',
    category: 'architecture-flowchart',
    categoryLabel: 'Architecture & Flowchart',
    keywords: ['service', 'hexagon', 'domain', 'worker', 'backend', 'daemon'],
    defaultWidth: 160,
    defaultHeight: 84,
    defaultLabel: 'Billing Service',
    defaultSublabel: 'gRPC / REST',
    defaultStyle: { fill: '#eef2ff', stroke: '#4f46e5', textColor: '#0f172a' },
  },
  {
    id: 'external-system',
    name: 'External System',
    category: 'architecture-flowchart',
    categoryLabel: 'Architecture & Flowchart',
    keywords: ['third-party', 'saas', 'vendor', 'webhook', 'legacy', 'external'],
    defaultWidth: 160,
    defaultHeight: 84,
    defaultLabel: 'External Provider',
    defaultSublabel: '3rd-Party API',
    defaultStyle: {
      fill: '#f1f5f9',
      stroke: '#64748b',
      textColor: '#0f172a',
      strokeStyle: 'dashed',
    },
  },
  {
    id: 'text-label',
    name: 'Text Label',
    category: 'architecture-flowchart',
    categoryLabel: 'Architecture & Flowchart',
    keywords: ['note', 'annotation', 'caption', 'title', 'text'],
    defaultWidth: 160,
    defaultHeight: 44,
    defaultLabel: 'Annotation label',
    defaultStyle: { fill: 'transparent', stroke: 'transparent', textColor: '#0f172a' },
  },

  // 4. Data / UML
  {
    id: 'sql-table',
    name: 'SQL Table / ER Entity',
    category: 'data-uml',
    categoryLabel: 'Data / UML',
    keywords: ['table', 'entity', 'erd', 'schema', 'relation', 'pk', 'fk', 'sql', 'database'],
    defaultWidth: 230,
    defaultHeight: 142,
    defaultLabel: 'users',
    defaultStyle: { fill: '#ffffff', stroke: '#1e293b', textColor: '#0f172a' },
    defaultEntityFields: [
      { id: 'f1', name: 'id', type: 'UUID', isPrimaryKey: true },
      { id: 'f2', name: 'org_id', type: 'UUID', isForeignKey: true },
      { id: 'f3', name: 'email', type: 'VARCHAR(255)', isUnique: true },
      { id: 'f4', name: 'created_at', type: 'TIMESTAMPTZ' },
    ],
  },
  {
    id: 'uml-class',
    name: 'UML Class Box',
    category: 'data-uml',
    categoryLabel: 'Data / UML',
    keywords: ['class', 'interface', 'oop', 'uml', 'struct', 'methods', 'fields'],
    defaultWidth: 230,
    defaultHeight: 158,
    defaultLabel: 'OrderAggregate',
    defaultStyle: { fill: '#ffffff', stroke: '#312e81', textColor: '#0f172a' },
    defaultUmlStereotype: 'entity',
    defaultUmlAttributes: [
      { id: 'a1', visibility: '+', signature: 'id: string' },
      { id: 'a2', visibility: '-', signature: 'status: OrderStatus' },
    ],
    defaultUmlMethods: [
      { id: 'm1', visibility: '+', signature: 'confirm(): void' },
      { id: 'm2', visibility: '+', signature: 'totalClp(): number' },
    ],
  },
  {
    id: 'uml-component',
    name: 'Component',
    category: 'data-uml',
    categoryLabel: 'Data / UML',
    keywords: ['module', 'package', 'library', 'subsystem', 'uml', 'component'],
    defaultWidth: 168,
    defaultHeight: 86,
    defaultLabel: 'SyncEngine',
    defaultSublabel: '«component»',
    defaultStyle: { fill: '#f0fdf4', stroke: '#15803d', textColor: '#0f172a' },
  },
];

const STENCIL_BY_ID = new Map<DiagramStencilId, DiagramStencilMeta>(
  DIAGRAM_STENCIL_CATALOG.map((s) => [s.id, s]),
);

const VALID_PORTS = new Set<DiagramPortSide>(['top', 'right', 'bottom', 'left']);
const VALID_ROUTING = new Set<DiagramConnectorRouting>(['straight', 'orthogonal', 'curved']);
const VALID_LINE_STYLES = new Set<DiagramLineStyle>(['solid', 'dashed', 'dotted']);
const VALID_ARROWHEADS = new Set<DiagramArrowheadType>([
  'none',
  'arrow',
  'open-arrow',
  'uml-inheritance',
  'uml-composition',
  'uml-aggregation',
  'er-one',
  'er-one-only',
  'er-zero-or-one',
  'er-many',
  'er-one-or-many',
  'er-zero-or-many',
]);

const SAFE_NAMED_COLORS = new Set([
  'transparent',
  'none',
  'white',
  'black',
  'gray',
  'grey',
  'slate',
  'red',
  'orange',
  'amber',
  'yellow',
  'green',
  'emerald',
  'teal',
  'cyan',
  'sky',
  'blue',
  'indigo',
  'violet',
  'purple',
  'fuchsia',
  'pink',
  'rose',
]);

export function getDiagramStencilMeta(stencil: DiagramStencilId): DiagramStencilMeta {
  return STENCIL_BY_ID.get(stencil) ?? DIAGRAM_STENCIL_CATALOG[0]!;
}

export function isValidDiagramStencilId(raw: unknown): raw is DiagramStencilId {
  return typeof raw === 'string' && STENCIL_BY_ID.has(raw as DiagramStencilId);
}

export function sanitizeDiagramColor(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  if (SAFE_NAMED_COLORS.has(trimmed.toLowerCase())) {
    return trimmed.toLowerCase();
  }
  if (/^#[0-9a-fA-F]{3,8}$/.test(trimmed)) {
    return trimmed;
  }
  if (
    /^rgba?\(\s*\d{1,3}(?:\.\d+)?\s*,\s*\d{1,3}(?:\.\d+)?\s*,\s*\d{1,3}(?:\.\d+)?(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)$/.test(
      trimmed,
    )
  ) {
    return trimmed;
  }
  if (
    /^hsla?\(\s*\d{1,3}(?:\.\d+)?\s*,\s*\d{1,3}%\s*,\s*\d{1,3}%(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)$/.test(
      trimmed,
    )
  ) {
    return trimmed;
  }
  return fallback;
}

export function stripControlChars(input: unknown, maxLen = 512): string {
  if (typeof input !== 'string') return '';
  return input.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').slice(0, maxLen);
}

export function escapeXmlText(input: unknown): string {
  const clean = stripControlChars(input, 1024);
  return clean
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function clampFinite(value: unknown, fallback: number, min: number, max: number): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, num));
}

export function createEmptyDiagramDoc(
  overrides?: Partial<Pick<AdstraticaDiagramDoc, 'id' | 'title' | 'description' | 'gridSize' | 'snapToGrid'>>,
): AdstraticaDiagramDoc {
  const rand = Math.random().toString(36).slice(2, 10);
  return {
    schemaVersion: ADSTRATICA_DIAGRAM_SCHEMA_VERSION,
    kind: 'adstratica-diagram',
    id: overrides?.id?.trim() || `diag_${rand}`,
    title: stripControlChars(overrides?.title ?? 'Untitled Architecture Diagram', 140) || 'Untitled Diagram',
    ...(overrides?.description ? { description: stripControlChars(overrides.description, 500) } : {}),
    gridSize: overrides?.gridSize ?? 20,
    snapToGrid: overrides?.snapToGrid ?? true,
    viewport: { x: 0, y: 0, zoom: 1 },
    nodes: [],
    connectors: [],
    updatedAtMs: Date.now(),
  };
}

export function createDiagramNodeFromStencil(
  stencilId: DiagramStencilId,
  x: number,
  y: number,
  idOverride?: string,
): AdstraticaDiagramNode {
  const meta = getDiagramStencilMeta(stencilId);
  const id = idOverride ?? `n_${Math.random().toString(36).slice(2, 10)}`;
  return {
    id,
    stencil: meta.id,
    x: Math.round(x),
    y: Math.round(y),
    width: meta.defaultWidth,
    height: meta.defaultHeight,
    label: meta.defaultLabel,
    ...(meta.defaultSublabel ? { sublabel: meta.defaultSublabel } : {}),
    ...(meta.isZone ? { isZone: true, zIndex: 0 } : { zIndex: 10 }),
    style: {
      fill: meta.defaultStyle.fill,
      stroke: meta.defaultStyle.stroke,
      textColor: meta.defaultStyle.textColor,
      ...(meta.defaultStyle.strokeStyle ? { strokeStyle: meta.defaultStyle.strokeStyle } : {}),
      ...(meta.defaultStyle.strokeWidth ? { strokeWidth: meta.defaultStyle.strokeWidth } : {}),
    },
    ...(meta.defaultEntityFields
      ? { entityFields: meta.defaultEntityFields.map((f) => ({ ...f })) }
      : {}),
    ...(meta.defaultUmlStereotype ? { umlStereotype: meta.defaultUmlStereotype } : {}),
    ...(meta.defaultUmlAttributes
      ? { umlAttributes: meta.defaultUmlAttributes.map((a) => ({ ...a })) }
      : {}),
    ...(meta.defaultUmlMethods
      ? { umlMethods: meta.defaultUmlMethods.map((m) => ({ ...m })) }
      : {}),
  };
}

export type DiagramValidationResult =
  | { ok: true; doc: AdstraticaDiagramDoc }
  | { ok: false; error: string };

export function validateAndNormalizeDiagramDoc(raw: unknown): DiagramValidationResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Diagram document must be a JSON object' };
  }
  const obj = raw as Record<string, unknown>;

  if (
    obj.schemaVersion !== undefined &&
    obj.schemaVersion !== ADSTRATICA_DIAGRAM_SCHEMA_VERSION
  ) {
    return {
      ok: false,
      error: `Unsupported diagram schemaVersion: ${String(obj.schemaVersion)}`,
    };
  }
  if (obj.kind !== undefined && obj.kind !== 'adstratica-diagram') {
    return {
      ok: false,
      error: `Invalid diagram kind: ${String(obj.kind)}`,
    };
  }

  const rawNodes = obj.nodes;
  if (rawNodes !== undefined && !Array.isArray(rawNodes)) {
    return { ok: false, error: 'Diagram nodes must be an array' };
  }
  const rawZones = obj.zones;
  if (rawZones !== undefined && !Array.isArray(rawZones)) {
    return { ok: false, error: 'Diagram zones must be an array' };
  }
  const rawConnectors = obj.connectors ?? obj.edges;
  if (rawConnectors !== undefined && !Array.isArray(rawConnectors)) {
    return { ok: false, error: 'Diagram connectors must be an array' };
  }

  const combinedRawNodes: unknown[] = [
    ...(Array.isArray(rawZones)
      ? rawZones.map((z) =>
          z && typeof z === 'object' ? { stencil: 'vpc-zone', isZone: true, ...(z as object) } : z,
        )
      : []),
    ...(Array.isArray(rawNodes) ? rawNodes : []),
  ];

  const seenNodeIds = new Set<string>();
  const nodes: AdstraticaDiagramNode[] = [];

  for (let i = 0; i < combinedRawNodes.length; i++) {
    const item = combinedRawNodes[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { ok: false, error: `Invalid node at index ${i}` };
    }
    const n = item as Record<string, unknown>;
    const stencilRaw = n.stencil ?? n.type ?? 'process';
    if (!isValidDiagramStencilId(stencilRaw)) {
      return { ok: false, error: `Unsupported stencil type "${String(stencilRaw)}" at node ${i}` };
    }
    const meta = getDiagramStencilMeta(stencilRaw);

    let id = stripControlChars(n.id, 80).trim() || `node_${i + 1}`;
    if (seenNodeIds.has(id)) {
      id = `${id}_${i + 1}`;
    }
    seenNodeIds.add(id);

    const isZone = Boolean(n.isZone ?? meta.isZone);
    const x = clampFinite(n.x, 80 + (i % 4) * 180, -50_000, 50_000);
    const y = clampFinite(n.y, 80 + Math.floor(i / 4) * 140, -50_000, 50_000);
    const width = clampFinite(n.width, meta.defaultWidth, 32, 8_000);
    const height = clampFinite(n.height, meta.defaultHeight, 24, 8_000);
    const label = stripControlChars(n.label ?? meta.defaultLabel, 180);
    const sublabel = n.sublabel !== undefined ? stripControlChars(n.sublabel, 180) : undefined;

    const rawStyle = (n.style && typeof n.style === 'object' ? n.style : {}) as Record<
      string,
      unknown
    >;
    const strokeStyleRaw = rawStyle.strokeStyle;
    const strokeStyle: DiagramLineStyle | undefined = VALID_LINE_STYLES.has(
      strokeStyleRaw as DiagramLineStyle,
    )
      ? (strokeStyleRaw as DiagramLineStyle)
      : meta.defaultStyle.strokeStyle;

    const style: DiagramNodeStyle = {
      fill: sanitizeDiagramColor(rawStyle.fill, meta.defaultStyle.fill),
      stroke: sanitizeDiagramColor(rawStyle.stroke, meta.defaultStyle.stroke),
      textColor: sanitizeDiagramColor(rawStyle.textColor, meta.defaultStyle.textColor),
      strokeWidth: clampFinite(
        rawStyle.strokeWidth,
        meta.defaultStyle.strokeWidth ?? 1.8,
        0.5,
        12,
      ),
      ...(strokeStyle ? { strokeStyle } : {}),
      ...(rawStyle.opacity !== undefined
        ? { opacity: clampFinite(rawStyle.opacity, 1, 0.05, 1) }
        : {}),
      ...(rawStyle.fontSize !== undefined
        ? { fontSize: clampFinite(rawStyle.fontSize, 12, 8, 42) }
        : {}),
      ...(rawStyle.borderRadius !== undefined
        ? { borderRadius: clampFinite(rawStyle.borderRadius, 8, 0, 64) }
        : {}),
    };

    let entityFields: DiagramEntityField[] | undefined;
    if (Array.isArray(n.entityFields)) {
      entityFields = n.entityFields
        .filter((f): f is Record<string, unknown> => Boolean(f && typeof f === 'object'))
        .slice(0, 40)
        .map((f, fi) => ({
          id: stripControlChars(f.id, 64).trim() || `f_${fi + 1}`,
          name: stripControlChars(f.name, 96) || `col_${fi + 1}`,
          ...(f.type ? { type: stripControlChars(f.type, 64) } : {}),
          ...(f.isPrimaryKey ? { isPrimaryKey: true } : {}),
          ...(f.isForeignKey ? { isForeignKey: true } : {}),
          ...(f.isNullable ? { isNullable: true } : {}),
          ...(f.isUnique ? { isUnique: true } : {}),
        }));
    }

    const parseUmlList = (list: unknown, prefix: string): DiagramUmlMember[] | undefined => {
      if (!Array.isArray(list)) return undefined;
      return list
        .filter((m): m is Record<string, unknown> => Boolean(m && typeof m === 'object'))
        .slice(0, 40)
        .map((m, mi) => {
          const vis = m.visibility;
          const validVis =
            vis === '+' || vis === '-' || vis === '#' || vis === '~' ? vis : '+';
          return {
            id: stripControlChars(m.id, 64).trim() || `${prefix}_${mi + 1}`,
            visibility: validVis,
            signature: stripControlChars(m.signature, 140) || `${prefix}${mi + 1}`,
            ...(m.isStatic ? { isStatic: true } : {}),
            ...(m.isAbstract ? { isAbstract: true } : {}),
          };
        });
    };

    const umlAttributes = parseUmlList(n.umlAttributes, 'attr');
    const umlMethods = parseUmlList(n.umlMethods, 'method');
    const parentZoneId =
      typeof n.parentZoneId === 'string' && n.parentZoneId.trim()
        ? stripControlChars(n.parentZoneId, 80).trim()
        : null;

    nodes.push({
      id,
      stencil: stencilRaw,
      x,
      y,
      width,
      height,
      label,
      ...(sublabel !== undefined ? { sublabel } : {}),
      ...(isZone ? { isZone: true } : {}),
      ...(parentZoneId ? { parentZoneId } : {}),
      zIndex: Math.round(clampFinite(n.zIndex, isZone ? 0 : 10, -100, 10_000)),
      style,
      ...(entityFields ? { entityFields } : {}),
      ...(typeof n.umlStereotype === 'string'
        ? { umlStereotype: stripControlChars(n.umlStereotype, 64) }
        : {}),
      ...(umlAttributes ? { umlAttributes } : {}),
      ...(umlMethods ? { umlMethods } : {}),
      ...(n.locked === true ? { locked: true } : {}),
    });
  }

  const seenConnIds = new Set<string>();
  const connectors: AdstraticaDiagramConnector[] = [];
  const connList = Array.isArray(rawConnectors) ? rawConnectors : [];

  for (let i = 0; i < connList.length; i++) {
    const item = connList[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { ok: false, error: `Invalid connector at index ${i}` };
    }
    const c = item as Record<string, unknown>;
    const fromNodeId = stripControlChars(c.fromNodeId ?? c.fromNode, 80).trim();
    const toNodeId = stripControlChars(c.toNodeId ?? c.toNode, 80).trim();
    if (!fromNodeId || !toNodeId) {
      return { ok: false, error: `Connector ${i} requires fromNodeId and toNodeId` };
    }
    if (!seenNodeIds.has(fromNodeId) || !seenNodeIds.has(toNodeId)) {
      // Skip dangling connectors cleanly if a node was removed, or validate if explicitly malformed
      continue;
    }

    let id = stripControlChars(c.id, 80).trim() || `conn_${i + 1}`;
    if (seenConnIds.has(id)) {
      id = `${id}_${i + 1}`;
    }
    seenConnIds.add(id);

    const fromPortRaw = c.fromPort ?? c.fromSide ?? 'right';
    const toPortRaw = c.toPort ?? c.toSide ?? 'left';
    const fromPort: DiagramPortSide = VALID_PORTS.has(fromPortRaw as DiagramPortSide)
      ? (fromPortRaw as DiagramPortSide)
      : 'right';
    const toPort: DiagramPortSide = VALID_PORTS.has(toPortRaw as DiagramPortSide)
      ? (toPortRaw as DiagramPortSide)
      : 'left';

    const routingRaw = c.routing ?? 'orthogonal';
    const routing: DiagramConnectorRouting = VALID_ROUTING.has(
      routingRaw as DiagramConnectorRouting,
    )
      ? (routingRaw as DiagramConnectorRouting)
      : 'orthogonal';

    const startArrowRaw = c.startArrow ?? 'none';
    const endArrowRaw = c.endArrow ?? 'arrow';
    const startArrow: DiagramArrowheadType = VALID_ARROWHEADS.has(
      startArrowRaw as DiagramArrowheadType,
    )
      ? (startArrowRaw as DiagramArrowheadType)
      : 'none';
    const endArrow: DiagramArrowheadType = VALID_ARROWHEADS.has(
      endArrowRaw as DiagramArrowheadType,
    )
      ? (endArrowRaw as DiagramArrowheadType)
      : 'arrow';

    const rawStyle = (c.style && typeof c.style === 'object' ? c.style : {}) as Record<
      string,
      unknown
    >;
    const lineStyleRaw = rawStyle.lineStyle ?? c.lineStyle ?? 'solid';
    const lineStyle: DiagramLineStyle = VALID_LINE_STYLES.has(lineStyleRaw as DiagramLineStyle)
      ? (lineStyleRaw as DiagramLineStyle)
      : 'solid';

    const waypoints = Array.isArray(c.waypoints)
      ? c.waypoints
          .filter((wp): wp is Record<string, unknown> => Boolean(wp && typeof wp === 'object'))
          .slice(0, 24)
          .map((wp) => ({
            x: clampFinite(wp.x, 0, -50_000, 50_000),
            y: clampFinite(wp.y, 0, -50_000, 50_000),
          }))
      : undefined;

    connectors.push({
      id,
      fromNodeId,
      fromPort,
      toNodeId,
      toPort,
      routing,
      startArrow,
      endArrow,
      ...(typeof c.label === 'string' && c.label.trim()
        ? { label: stripControlChars(c.label, 180) }
        : {}),
      ...(typeof c.sourceLabel === 'string' && c.sourceLabel.trim()
        ? { sourceLabel: stripControlChars(c.sourceLabel, 48) }
        : {}),
      ...(typeof c.targetLabel === 'string' && c.targetLabel.trim()
        ? { targetLabel: stripControlChars(c.targetLabel, 48) }
        : {}),
      ...(waypoints && waypoints.length > 0 ? { waypoints } : {}),
      style: {
        stroke: sanitizeDiagramColor(rawStyle.stroke ?? c.color, '#475569'),
        strokeWidth: clampFinite(rawStyle.strokeWidth, 2, 1, 10),
        lineStyle,
        textColor: sanitizeDiagramColor(rawStyle.textColor, '#0f172a'),
        fontSize: clampFinite(rawStyle.fontSize, 11, 8, 28),
      },
    });
  }

  const rawViewport =
    obj.viewport && typeof obj.viewport === 'object'
      ? (obj.viewport as Record<string, unknown>)
      : null;

  const doc: AdstraticaDiagramDoc = {
    schemaVersion: ADSTRATICA_DIAGRAM_SCHEMA_VERSION,
    kind: 'adstratica-diagram',
    id: stripControlChars(obj.id, 80).trim() || `diag_${Math.random().toString(36).slice(2, 10)}`,
    title: stripControlChars(obj.title, 160).trim() || 'Architecture Diagram',
    ...(typeof obj.description === 'string' && obj.description.trim()
      ? { description: stripControlChars(obj.description, 600) }
      : {}),
    gridSize: Math.round(clampFinite(obj.gridSize, 20, 4, 100)),
    snapToGrid: obj.snapToGrid !== undefined ? Boolean(obj.snapToGrid) : true,
    viewport: rawViewport
      ? {
          x: clampFinite(rawViewport.x, 0, -100_000, 100_000),
          y: clampFinite(rawViewport.y, 0, -100_000, 100_000),
          zoom: clampFinite(rawViewport.zoom, 1, 0.1, 4),
        }
      : { x: 0, y: 0, zoom: 1 },
    nodes,
    connectors,
    updatedAtMs:
      typeof obj.updatedAtMs === 'number' && Number.isFinite(obj.updatedAtMs)
        ? Math.trunc(obj.updatedAtMs)
        : Date.now(),
  };

  return { ok: true, doc };
}

export function parseDiagramJson(jsonText: string): DiagramValidationResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch (err) {
    return {
      ok: false,
      error: `Invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  return validateAndNormalizeDiagramDoc(parsed);
}

export function serializeDiagramDoc(doc: AdstraticaDiagramDoc): string {
  const validated = validateAndNormalizeDiagramDoc(doc);
  const clean = validated.ok ? validated.doc : doc;
  return `${JSON.stringify(clean, null, 2)}\n`;
}

// ---------------------------------------------------------------------------
// Markdown ```adstratica-diagram Fenced Block Round-Trip Helpers
// ---------------------------------------------------------------------------

export interface ExtractedDiagramFence {
  blockIndex: number;
  startOffset: number;
  endOffset: number;
  fenceChars: string;
  rawJson: string;
  parsed: DiagramValidationResult;
}

export function extractDiagramFencedBlocks(markdown: string): ExtractedDiagramFence[] {
  const blocks: ExtractedDiagramFence[] = [];
  const lines = markdown.split(/(\r?\n)/);
  let offset = 0;
  let blockIndex = 0;

  let inFence = false;
  let activeFenceChar = '';
  let activeFenceLen = 0;
  let activeLang = '';
  let blockStartOffset = 0;
  let contentStartOffset = 0;
  let fenceHeader = '';

  for (let i = 0; i < lines.length; i += 2) {
    const line = lines[i] ?? '';
    const newline = lines[i + 1] ?? '';
    const lineTotalLen = line.length + newline.length;

    if (!inFence) {
      const openMatch = /^([ \t]*)(`{3,}|~{3,})([ \t]*[a-zA-Z0-9_+-]*)[ \t]*$/.exec(line);
      if (openMatch) {
        inFence = true;
        fenceHeader = openMatch[2]!;
        activeFenceChar = fenceHeader[0]!;
        activeFenceLen = fenceHeader.length;
        activeLang = (openMatch[3] ?? '').trim().toLowerCase();
        blockStartOffset = offset;
        contentStartOffset = offset + lineTotalLen;
      }
    } else {
      const closeRe = new RegExp(`^[ \\t]*\\${activeFenceChar}{${activeFenceLen},}[ \\t]*$`);
      if (closeRe.test(line)) {
        const blockEndOffset = offset + line.length;
        if (activeLang === ADSTRATICA_DIAGRAM_FENCE) {
          const rawJson = markdown.slice(contentStartOffset, offset).replace(/\r?\n$/, '');
          blocks.push({
            blockIndex,
            startOffset: blockStartOffset,
            endOffset: blockEndOffset,
            fenceChars: fenceHeader,
            rawJson,
            parsed: parseDiagramJson(rawJson),
          });
          blockIndex += 1;
        }
        inFence = false;
        activeFenceChar = '';
        activeFenceLen = 0;
        activeLang = '';
      }
    }

    offset += lineTotalLen;
  }

  return blocks;
}

export function replaceDiagramFencedBlock(
  markdown: string,
  diagramBlockIndex: number,
  nextDoc: AdstraticaDiagramDoc,
): string {
  const blocks = extractDiagramFencedBlocks(markdown);
  const target = blocks.find((b) => b.blockIndex === diagramBlockIndex);
  if (!target) {
    throw new Error(`adstratica-diagram block index ${diagramBlockIndex} not found`);
  }

  const cleanResult = validateAndNormalizeDiagramDoc(nextDoc);
  if (!cleanResult.ok) {
    throw new Error(cleanResult.error);
  }
  const serialized = JSON.stringify(cleanResult.doc, null, 2);

  // Ensure the outer backtick fence is strictly longer than any backtick run inside JSON strings
  let maxBacktickRun = 2;
  const runMatches = serialized.match(/`+/g);
  if (runMatches) {
    for (const run of runMatches) {
      if (run.length > maxBacktickRun) maxBacktickRun = run.length;
    }
  }
  const fenceLen = Math.max(3, target.fenceChars.startsWith('`') ? target.fenceChars.length : 3, maxBacktickRun + 1);
  const fence = '`'.repeat(fenceLen);
  const replacement = `${fence}${ADSTRATICA_DIAGRAM_FENCE}\n${serialized}\n${fence}`;

  return `${markdown.slice(0, target.startOffset)}${replacement}${markdown.slice(target.endOffset)}`;
}

// ---------------------------------------------------------------------------
// Port & Connector Routing Geometry (Straight, Orthogonal 90°, Curved)
// ---------------------------------------------------------------------------

export interface DiagramPortPoint {
  x: number;
  y: number;
  nx: number;
  ny: number;
}

export function getDiagramNodePort(
  node: Pick<AdstraticaDiagramNode, 'x' | 'y' | 'width' | 'height'>,
  side: DiagramPortSide,
): DiagramPortPoint {
  switch (side) {
    case 'top':
      return { x: node.x + node.width / 2, y: node.y, nx: 0, ny: -1 };
    case 'right':
      return { x: node.x + node.width, y: node.y + node.height / 2, nx: 1, ny: 0 };
    case 'bottom':
      return { x: node.x + node.width / 2, y: node.y + node.height, nx: 0, ny: 1 };
    case 'left':
      return { x: node.x, y: node.y + node.height / 2, nx: -1, ny: 0 };
  }
}

export interface ComputedConnectorGeometry {
  pathD: string;
  points: Array<{ x: number; y: number }>;
  labelPos: { x: number; y: number };
  sourceLabelPos: { x: number; y: number };
  targetLabelPos: { x: number; y: number };
  startPoint: { x: number; y: number };
  endPoint: { x: number; y: number };
  startAngleDeg: number;
  endAngleDeg: number;
}

function simplifyOrthogonalPoints(
  pts: Array<{ x: number; y: number }>,
): Array<{ x: number; y: number }> {
  const deduped: Array<{ x: number; y: number }> = [];
  for (const p of pts) {
    const prev = deduped[deduped.length - 1];
    if (!prev || Math.abs(prev.x - p.x) > 0.25 || Math.abs(prev.y - p.y) > 0.25) {
      deduped.push({ x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10 });
    }
  }
  if (deduped.length <= 2) return deduped;

  const simplified: Array<{ x: number; y: number }> = [deduped[0]!];
  for (let i = 1; i < deduped.length - 1; i++) {
    const a = simplified[simplified.length - 1]!;
    const b = deduped[i]!;
    const c = deduped[i + 1]!;
    const sameX = Math.abs(a.x - b.x) < 0.25 && Math.abs(b.x - c.x) < 0.25;
    const sameY = Math.abs(a.y - b.y) < 0.25 && Math.abs(b.y - c.y) < 0.25;
    if (!sameX && !sameY) {
      simplified.push(b);
    }
  }
  simplified.push(deduped[deduped.length - 1]!);
  return simplified;
}

function angleDeg(from: { x: number; y: number }, to: { x: number; y: number }): number {
  return (Math.atan2(to.y - from.y, to.x - from.x) * 180) / Math.PI;
}

export function computeDiagramConnectorGeometry(
  fromNode: Pick<AdstraticaDiagramNode, 'x' | 'y' | 'width' | 'height'>,
  fromPort: DiagramPortSide,
  toNode: Pick<AdstraticaDiagramNode, 'x' | 'y' | 'width' | 'height'>,
  toPort: DiagramPortSide,
  routing: DiagramConnectorRouting,
  waypoints?: Array<{ x: number; y: number }>,
): ComputedConnectorGeometry {
  const p1 = getDiagramNodePort(fromNode, fromPort);
  const p2 = getDiagramNodePort(toNode, toPort);

  if (routing === 'straight') {
    const points =
      waypoints && waypoints.length > 0
        ? [{ x: p1.x, y: p1.y }, ...waypoints, { x: p2.x, y: p2.y }]
        : [
            { x: p1.x, y: p1.y },
            { x: p2.x, y: p2.y },
          ];
    const pathD = points.map((pt, i) => `${i === 0 ? 'M' : 'L'} ${pt.x} ${pt.y}`).join(' ');
    const midIdx = Math.floor((points.length - 1) / 2);
    const ma = points[midIdx]!;
    const mb = points[Math.min(points.length - 1, midIdx + 1)]!;
    const firstNext = points[1] ?? { x: p2.x, y: p2.y };
    const lastPrev = points[points.length - 2] ?? { x: p1.x, y: p1.y };

    return {
      pathD,
      points,
      labelPos: { x: (ma.x + mb.x) / 2, y: (ma.y + mb.y) / 2 },
      sourceLabelPos: { x: p1.x + p1.nx * 18 + (p1.ny !== 0 ? 12 : 0), y: p1.y + p1.ny * 18 - 6 },
      targetLabelPos: { x: p2.x + p2.nx * 18 + (p2.ny !== 0 ? 12 : 0), y: p2.y + p2.ny * 18 - 6 },
      startPoint: { x: p1.x, y: p1.y },
      endPoint: { x: p2.x, y: p2.y },
      startAngleDeg: angleDeg(firstNext, p1),
      endAngleDeg: angleDeg(lastPrev, p2),
    };
  }

  if (routing === 'curved') {
    const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    const ctrlOffset = Math.max(40, Math.min(160, dist * 0.45));
    const c1 = { x: p1.x + p1.nx * ctrlOffset, y: p1.y + p1.ny * ctrlOffset };
    const c2 = { x: p2.x + p2.nx * ctrlOffset, y: p2.y + p2.ny * ctrlOffset };
    const pathD = `M ${p1.x} ${p1.y} C ${c1.x} ${c1.y}, ${c2.x} ${c2.y}, ${p2.x} ${p2.y}`;
    // Exact cubic Bezier midpoint at t = 0.5
    const midX = 0.125 * p1.x + 0.375 * c1.x + 0.375 * c2.x + 0.125 * p2.x;
    const midY = 0.125 * p1.y + 0.375 * c1.y + 0.375 * c2.y + 0.125 * p2.y;

    return {
      pathD,
      points: [{ x: p1.x, y: p1.y }, c1, c2, { x: p2.x, y: p2.y }],
      labelPos: { x: Math.round(midX * 10) / 10, y: Math.round(midY * 10) / 10 },
      sourceLabelPos: { x: p1.x + p1.nx * 20 + (p1.ny !== 0 ? 12 : 0), y: p1.y + p1.ny * 20 - 6 },
      targetLabelPos: { x: p2.x + p2.nx * 20 + (p2.ny !== 0 ? 12 : 0), y: p2.y + p2.ny * 20 - 6 },
      startPoint: { x: p1.x, y: p1.y },
      endPoint: { x: p2.x, y: p2.y },
      startAngleDeg: angleDeg(c1, p1),
      endAngleDeg: angleDeg(c2, p2),
    };
  }

  // Orthogonal 90-degree Manhattan routing
  const stub = 24;
  const s1 = { x: p1.x + p1.nx * stub, y: p1.y + p1.ny * stub };
  const s2 = { x: p2.x + p2.nx * stub, y: p2.y + p2.ny * stub };
  const rawPts: Array<{ x: number; y: number }> = [{ x: p1.x, y: p1.y }];

  if (waypoints && waypoints.length > 0) {
    rawPts.push(s1);
    let cur = s1;
    for (const wp of waypoints) {
      if (Math.abs(wp.x - cur.x) >= Math.abs(wp.y - cur.y)) {
        rawPts.push({ x: wp.x, y: cur.y }, { x: wp.x, y: wp.y });
      } else {
        rawPts.push({ x: cur.x, y: wp.y }, { x: wp.x, y: wp.y });
      }
      cur = wp;
    }
    if (p2.nx !== 0) {
      rawPts.push({ x: s2.x, y: cur.y }, s2);
    } else {
      rawPts.push({ x: cur.x, y: s2.y }, s2);
    }
  } else if (p1.nx !== 0 && p2.nx !== 0) {
    // Both horizontal ports
    const midX = (p1.x + p2.x) / 2;
    const cleanDirect =
      (midX - p1.x) * p1.nx >= stub * 0.5 && (midX - p2.x) * p2.nx >= stub * 0.5;
    if (cleanDirect) {
      rawPts.push({ x: midX, y: p1.y }, { x: midX, y: p2.y });
    } else {
      const boxesOverlapY =
        Math.max(fromNode.y, toNode.y) <=
        Math.min(fromNode.y + fromNode.height, toNode.y + toNode.height) + 16;
      const midY = boxesOverlapY
        ? Math.min(fromNode.y, toNode.y) - 28
        : (p1.y + p2.y) / 2;
      rawPts.push(s1, { x: s1.x, y: midY }, { x: s2.x, y: midY }, s2);
    }
  } else if (p1.ny !== 0 && p2.ny !== 0) {
    // Both vertical ports
    const midY = (p1.y + p2.y) / 2;
    const cleanDirect =
      (midY - p1.y) * p1.ny >= stub * 0.5 && (midY - p2.y) * p2.ny >= stub * 0.5;
    if (cleanDirect) {
      rawPts.push({ x: p1.x, y: midY }, { x: p2.x, y: midY });
    } else {
      const boxesOverlapX =
        Math.max(fromNode.x, toNode.x) <=
        Math.min(fromNode.x + fromNode.width, toNode.x + toNode.width) + 16;
      const midX = boxesOverlapX
        ? Math.max(fromNode.x + fromNode.width, toNode.x + toNode.width) + 28
        : (p1.x + p2.x) / 2;
      rawPts.push(s1, { x: midX, y: s1.y }, { x: midX, y: s2.y }, s2);
    }
  } else if (p1.nx !== 0 && p2.ny !== 0) {
    // Horizontal exit -> Vertical entry
    const canSingleBend =
      (p2.x - p1.x) * p1.nx >= stub * 0.5 && (p1.y - p2.y) * p2.ny >= stub * 0.5;
    if (canSingleBend) {
      rawPts.push({ x: p2.x, y: p1.y });
    } else {
      rawPts.push(s1, { x: s1.x, y: s2.y }, s2);
    }
  } else {
    // Vertical exit -> Horizontal entry
    const canSingleBend =
      (p2.y - p1.y) * p1.ny >= stub * 0.5 && (p1.x - p2.x) * p2.nx >= stub * 0.5;
    if (canSingleBend) {
      rawPts.push({ x: p1.x, y: p2.y });
    } else {
      rawPts.push(s1, { x: s2.x, y: s1.y }, s2);
    }
  }

  rawPts.push({ x: p2.x, y: p2.y });
  const points = simplifyOrthogonalPoints(rawPts);
  const pathD = points.map((pt, i) => `${i === 0 ? 'M' : 'L'} ${pt.x} ${pt.y}`).join(' ');

  // Pick midpoint of longest segment for label readability
  let bestSegIdx = 0;
  let bestSegLen = -1;
  for (let i = 0; i < points.length - 1; i++) {
    const len = Math.hypot(points[i + 1]!.x - points[i]!.x, points[i + 1]!.y - points[i]!.y);
    if (len > bestSegLen) {
      bestSegLen = len;
      bestSegIdx = i;
    }
  }
  const segA = points[bestSegIdx] ?? p1;
  const segB = points[bestSegIdx + 1] ?? p2;

  const firstNext = points[1] ?? { x: p1.x + p1.nx, y: p1.y + p1.ny };
  const lastPrev = points[points.length - 2] ?? { x: p2.x + p2.nx, y: p2.y + p2.ny };

  return {
    pathD,
    points,
    labelPos: { x: (segA.x + segB.x) / 2, y: (segA.y + segB.y) / 2 },
    sourceLabelPos: { x: p1.x + p1.nx * 18 + (p1.ny !== 0 ? 12 : 0), y: p1.y + p1.ny * 18 - 6 },
    targetLabelPos: { x: p2.x + p2.nx * 18 + (p2.ny !== 0 ? 12 : 0), y: p2.y + p2.ny * 18 - 6 },
    startPoint: { x: p1.x, y: p1.y },
    endPoint: { x: p2.x, y: p2.y },
    startAngleDeg: angleDeg(firstNext, p1),
    endAngleDeg: angleDeg(lastPrev, p2),
  };
}

export function getStrokeDasharray(lineStyle?: DiagramLineStyle): string | undefined {
  if (lineStyle === 'dashed') return '7 4';
  if (lineStyle === 'dotted') return '2.5 3.5';
  return undefined;
}

// ---------------------------------------------------------------------------
// Pure-SVG String Serializer (CSP-safe, offline, shared by PDF Export & SVG/PNG Download)
// ---------------------------------------------------------------------------

function renderArrowheadSvgMarkup(
  arrow: DiagramArrowheadType | undefined,
  point: { x: number; y: number },
  angle: number,
  stroke: string,
  strokeWidth: number,
): string {
  if (!arrow || arrow === 'none') return '';
  const safeStroke = escapeXmlText(stroke);
  const sw = Math.max(1.4, strokeWidth);
  const transform = `translate(${point.x} ${point.y}) rotate(${Math.round(angle * 100) / 100})`;

  switch (arrow) {
    case 'arrow':
      return `<g transform="${transform}" data-arrowhead="arrow"><path d="M 0 0 L -11 -5 L -8.5 0 L -11 5 Z" fill="${safeStroke}" stroke="${safeStroke}" stroke-width="1" stroke-linejoin="round" /></g>`;
    case 'open-arrow':
      return `<g transform="${transform}" data-arrowhead="open-arrow"><path d="M -11 -5 L 0 0 L -11 5" fill="none" stroke="${safeStroke}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" /></g>`;
    case 'uml-inheritance':
      return `<g transform="${transform}" data-arrowhead="uml-inheritance"><path d="M 0 0 L -13 -6.5 L -13 6.5 Z" fill="#ffffff" stroke="${safeStroke}" stroke-width="${sw}" stroke-linejoin="round" /></g>`;
    case 'uml-composition':
      return `<g transform="${transform}" data-arrowhead="uml-composition"><path d="M 0 0 L -8 -5 L -16 0 L -8 5 Z" fill="${safeStroke}" stroke="${safeStroke}" stroke-width="${sw}" stroke-linejoin="round" /></g>`;
    case 'uml-aggregation':
      return `<g transform="${transform}" data-arrowhead="uml-aggregation"><path d="M 0 0 L -8 -5 L -16 0 L -8 5 Z" fill="#ffffff" stroke="${safeStroke}" stroke-width="${sw}" stroke-linejoin="round" /></g>`;
    case 'er-one':
      return `<g transform="${transform}" data-arrowhead="er-one"><path d="M -8 -6 L -8 6" fill="none" stroke="${safeStroke}" stroke-width="${sw}" stroke-linecap="round" /></g>`;
    case 'er-one-only':
      return `<g transform="${transform}" data-arrowhead="er-one-only"><path d="M -6 -6 L -6 6 M -11 -6 L -11 6" fill="none" stroke="${safeStroke}" stroke-width="${sw}" stroke-linecap="round" /></g>`;
    case 'er-zero-or-one':
      return `<g transform="${transform}" data-arrowhead="er-zero-or-one"><path d="M -6 -6 L -6 6" fill="none" stroke="${safeStroke}" stroke-width="${sw}" stroke-linecap="round" /><circle cx="-14" cy="0" r="4" fill="#ffffff" stroke="${safeStroke}" stroke-width="${sw}" /></g>`;
    case 'er-many':
      return `<g transform="${transform}" data-arrowhead="er-many"><path d="M 0 -6 L -12 0 L 0 6 M -12 0 L 0 0" fill="none" stroke="${safeStroke}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" /></g>`;
    case 'er-one-or-many':
      return `<g transform="${transform}" data-arrowhead="er-one-or-many"><path d="M 0 -6 L -12 0 L 0 6 M -12 0 L 0 0 M -14 -6 L -14 6" fill="none" stroke="${safeStroke}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" /></g>`;
    case 'er-zero-or-many':
      return `<g transform="${transform}" data-arrowhead="er-zero-or-many"><path d="M 0 -6 L -12 0 L 0 6 M -12 0 L 0 0" fill="none" stroke="${safeStroke}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" /><circle cx="-17" cy="0" r="4" fill="#ffffff" stroke="${safeStroke}" stroke-width="${sw}" /></g>`;
  }
}

function renderStencilGlyphSvg(
  stencil: DiagramStencilId,
  gx: number,
  gy: number,
  stroke: string,
): string {
  const s = escapeXmlText(stroke);
  switch (stencil) {
    case 'server':
      return `<g transform="translate(${gx} ${gy})" stroke="${s}" fill="none" stroke-width="1.5">
        <rect x="2" y="2" width="20" height="6" rx="1.5" />
        <rect x="2" y="10" width="20" height="6" rx="1.5" />
        <rect x="2" y="18" width="20" height="4" rx="1" />
        <circle cx="5.5" cy="5" r="1" fill="${s}" />
        <circle cx="5.5" cy="13" r="1" fill="${s}" />
      </g>`;
    case 'vm':
      return `<g transform="translate(${gx} ${gy})" stroke="${s}" fill="none" stroke-width="1.5">
        <rect x="2" y="2" width="20" height="20" rx="3" stroke-dasharray="3 2" />
        <rect x="6" y="6" width="12" height="12" rx="2" />
        <path d="M 9 10 L 12 15 L 15 10" stroke-linecap="round" stroke-linejoin="round" />
      </g>`;
    case 'container-pod':
      return `<g transform="translate(${gx} ${gy})" stroke="${s}" fill="none" stroke-width="1.5">
        <polygon points="12,2 21,7 21,17 12,22 3,17 3,7" />
        <line x1="8" y1="8" x2="8" y2="16" />
        <line x1="12" y1="6.5" x2="12" y2="17.5" />
        <line x1="16" y1="8" x2="16" y2="16" />
      </g>`;
    case 'cache':
      return `<g transform="translate(${gx} ${gy})" stroke="${s}" fill="none" stroke-width="1.5">
        <polygon points="12,2 22,7 12,12 2,7" />
        <polyline points="2,12 12,17 22,12" />
        <polyline points="2,17 12,22 22,17" />
      </g>`;
    case 'storage-bucket':
      return `<g transform="translate(${gx} ${gy})" stroke="${s}" fill="none" stroke-width="1.5">
        <ellipse cx="12" cy="6" rx="8" ry="3" />
        <path d="M 4 6 L 6.5 20 C 7 21.5 17 21.5 17.5 20 L 20 6" />
      </g>`;
    case 'message-queue':
      return `<g transform="translate(${gx} ${gy})" stroke="${s}" fill="none" stroke-width="1.5">
        <rect x="2" y="5" width="20" height="14" rx="4" />
        <line x1="8" y1="7" x2="8" y2="17" />
        <line x1="13" y1="7" x2="13" y2="17" />
        <polyline points="16,9.5 19,12 16,14.5" />
      </g>`;
    case 'load-balancer':
      return `<g transform="translate(${gx} ${gy})" stroke="${s}" fill="none" stroke-width="1.5">
        <circle cx="5" cy="12" r="2.5" />
        <circle cx="19" cy="6" r="2" />
        <circle cx="19" cy="12" r="2" />
        <circle cx="19" cy="18" r="2" />
        <path d="M 7.5 12 L 17 6 M 7.5 12 L 17 12 M 7.5 12 L 17 18" />
      </g>`;
    case 'api-gateway':
      return `<g transform="translate(${gx} ${gy})" stroke="${s}" fill="none" stroke-width="1.5">
        <path d="M 7 3 L 3 3 L 3 21 L 7 21 M 17 3 L 21 3 L 21 21 L 17 21" />
        <line x1="12" y1="4" x2="12" y2="20" stroke-dasharray="2.5 2" />
        <path d="M 6 12 L 18 12 M 15 9 L 18 12 L 15 15" />
      </g>`;
    case 'cdn':
      return `<g transform="translate(${gx} ${gy})" stroke="${s}" fill="none" stroke-width="1.5">
        <circle cx="12" cy="12" r="9" />
        <ellipse cx="12" cy="12" rx="4" ry="9" />
        <line x1="3" y1="12" x2="21" y2="12" />
      </g>`;
    case 'router':
      return `<g transform="translate(${gx} ${gy})" stroke="${s}" fill="none" stroke-width="1.5">
        <circle cx="12" cy="12" r="9.5" />
        <path d="M 12 5 L 12 9 M 12 15 L 12 19 M 5 12 L 9 12 M 15 12 L 19 12" />
        <polyline points="10,7 12,9 14,7" />
        <polyline points="10,17 12,15 14,17" />
      </g>`;
    case 'switch':
      return `<g transform="translate(${gx} ${gy})" stroke="${s}" fill="none" stroke-width="1.5">
        <rect x="2" y="5" width="20" height="14" rx="2" />
        <path d="M 6 9 L 18 9 M 15 7 L 18 9 L 15 11" />
        <path d="M 18 15 L 6 15 M 9 13 L 6 15 L 9 17" />
      </g>`;
    case 'firewall':
      return `<g transform="translate(${gx} ${gy})" stroke="${s}" fill="none" stroke-width="1.5">
        <rect x="2" y="3" width="20" height="18" rx="2" />
        <line x1="2" y1="9" x2="22" y2="9" />
        <line x1="2" y1="15" x2="22" y2="15" />
        <line x1="10" y1="3" x2="10" y2="9" />
        <line x1="15" y1="9" x2="15" y2="15" />
        <line x1="9" y1="15" x2="9" y2="21" />
      </g>`;
    case 'tunnel-vpn':
      return `<g transform="translate(${gx} ${gy})" stroke="${s}" fill="none" stroke-width="1.5">
        <path d="M 3 16 A 9 9 0 0 1 21 16" />
        <path d="M 6.5 16 A 5.5 5.5 0 0 1 17.5 16" />
        <rect x="9" y="13" width="6" height="6" rx="1" />
      </g>`;
    case 'dns':
      return `<g transform="translate(${gx} ${gy})" stroke="${s}" fill="none" stroke-width="1.5">
        <rect x="3" y="3" width="18" height="7" rx="1.5" />
        <rect x="3" y="14" width="7" height="6" rx="1" />
        <rect x="14" y="14" width="7" height="6" rx="1" />
        <path d="M 12 10 L 12 12 L 6.5 12 L 6.5 14 M 12 12 L 17.5 12 L 17.5 14" />
      </g>`;
    case 'desktop-client':
      return `<g transform="translate(${gx} ${gy})" stroke="${s}" fill="none" stroke-width="1.5">
        <rect x="2" y="3" width="20" height="14" rx="2" />
        <line x1="2" y1="7" x2="22" y2="7" />
        <line x1="8" y1="21" x2="16" y2="21" />
        <line x1="12" y1="17" x2="12" y2="21" />
      </g>`;
    case 'mobile-client':
      return `<g transform="translate(${gx} ${gy})" stroke="${s}" fill="none" stroke-width="1.5">
        <rect x="6" y="2" width="12" height="20" rx="2.5" />
        <line x1="10" y1="4.5" x2="14" y2="4.5" />
        <circle cx="12" cy="19" r="1" fill="${s}" />
      </g>`;
    case 'auth-iam':
      return `<g transform="translate(${gx} ${gy})" stroke="${s}" fill="none" stroke-width="1.5">
        <path d="M 12 2 L 20 5.5 L 20 12 C 20 16.8 16.5 20.2 12 22 C 7.5 20.2 4 16.8 4 12 L 4 5.5 Z" />
        <circle cx="12" cy="10.5" r="2" />
        <line x1="12" y1="12.5" x2="12" y2="16.5" />
      </g>`;
    case 'microservice':
      return `<g transform="translate(${gx} ${gy})" stroke="${s}" fill="none" stroke-width="1.5">
        <polygon points="12,2 21,7 21,17 12,22 3,17 3,7" />
        <circle cx="12" cy="12" r="3.5" />
      </g>`;
    case 'external-system':
      return `<g transform="translate(${gx} ${gy})" stroke="${s}" fill="none" stroke-width="1.5">
        <rect x="3" y="5" width="14" height="14" rx="2" />
        <path d="M 13 11 L 21 3 M 16 3 L 21 3 L 21 8" />
      </g>`;
    default:
      return '';
  }
}

export function renderDiagramNodeSvgMarkup(node: AdstraticaDiagramNode): string {
  const meta = getDiagramStencilMeta(node.stencil);
  const fill = escapeXmlText(sanitizeDiagramColor(node.style?.fill, meta.defaultStyle.fill));
  const stroke = escapeXmlText(sanitizeDiagramColor(node.style?.stroke, meta.defaultStyle.stroke));
  const textColor = escapeXmlText(
    sanitizeDiagramColor(node.style?.textColor, meta.defaultStyle.textColor),
  );
  const sw = node.style?.strokeWidth ?? meta.defaultStyle.strokeWidth ?? 1.8;
  const dash = getStrokeDasharray(node.style?.strokeStyle ?? meta.defaultStyle.strokeStyle);
  const dashAttr = dash ? ` stroke-dasharray="${dash}"` : '';
  const opacity = node.style?.opacity ?? 1;
  const fontSize = node.style?.fontSize ?? 12;
  const rx = node.style?.borderRadius ?? 8;

  const { x, y, width: w, height: h } = node;
  const cx = x + w / 2;
  const cy = y + h / 2;
  const safeLabel = escapeXmlText(node.label);
  const safeSub = node.sublabel ? escapeXmlText(node.sublabel) : '';

  // 1. Zone / VPC / Subnet container
  if (node.isZone || node.stencil === 'vpc-zone') {
    return `<g data-node-id="${escapeXmlText(node.id)}" data-stencil="${node.stencil}" opacity="${opacity}">
      <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="10" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"${dashAttr} />
      <rect x="${x + 10}" y="${y + 8}" width="${Math.min(w - 20, Math.max(110, node.label.length * 7.4 + (node.sublabel ? node.sublabel.length * 6.2 + 24 : 26)))}" height="22" rx="5" fill="#ffffff" fill-opacity="0.9" stroke="${stroke}" stroke-width="1" />
      <text x="${x + 18}" y="${y + 23}" font-size="${fontSize}" font-weight="700" fill="${textColor}">${safeLabel}${safeSub ? ` · ${safeSub}` : ''}</text>
    </g>`;
  }

  // 2. Database cylinder
  if (node.stencil === 'database') {
    const ry = Math.min(16, Math.max(9, h * 0.15));
    const topY = y + ry;
    const botY = y + h - ry;
    const rxCyl = w / 2;
    return `<g data-node-id="${escapeXmlText(node.id)}" data-stencil="database" opacity="${opacity}">
      <path d="M ${x} ${topY} L ${x} ${botY} A ${rxCyl} ${ry} 0 0 0 ${x + w} ${botY} L ${x + w} ${topY} Z" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"${dashAttr} />
      <ellipse cx="${cx}" cy="${topY}" rx="${rxCyl}" ry="${ry}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}" />
      <path d="M ${x} ${topY + ry * 0.9} A ${rxCyl} ${ry} 0 0 0 ${x + w} ${topY + ry * 0.9}" fill="none" stroke="${stroke}" stroke-width="1.1" opacity="0.65" />
      <text x="${cx}" y="${cy + (safeSub ? 2 : 8)}" font-size="${fontSize}" font-weight="700" fill="${textColor}" text-anchor="middle">${safeLabel}</text>
      ${safeSub ? `<text x="${cx}" y="${cy + 18}" font-size="10" fill="${textColor}" opacity="0.75" text-anchor="middle">${safeSub}</text>` : ''}
    </g>`;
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
    return `<g data-node-id="${escapeXmlText(node.id)}" data-stencil="cloud" opacity="${opacity}">
      <path d="${d}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"${dashAttr} />
      <text x="${cx}" y="${cy + (safeSub ? 0 : 5)}" font-size="${fontSize}" font-weight="700" fill="${textColor}" text-anchor="middle">${safeLabel}</text>
      ${safeSub ? `<text x="${cx}" y="${cy + 15}" font-size="10" fill="${textColor}" opacity="0.75" text-anchor="middle">${safeSub}</text>` : ''}
    </g>`;
  }

  // 4. Decision Diamond
  if (node.stencil === 'decision') {
    const pts = `${cx},${y} ${x + w},${cy} ${cx},${y + h} ${x},${cy}`;
    return `<g data-node-id="${escapeXmlText(node.id)}" data-stencil="decision" opacity="${opacity}">
      <polygon points="${pts}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"${dashAttr} />
      <text x="${cx}" y="${cy + 4}" font-size="${fontSize}" font-weight="600" fill="${textColor}" text-anchor="middle">${safeLabel}</text>
    </g>`;
  }

  // 5. Terminator (pill/stadium)
  if (node.stencil === 'terminator') {
    const pillRx = Math.min(w / 2, h / 2);
    return `<g data-node-id="${escapeXmlText(node.id)}" data-stencil="terminator" opacity="${opacity}">
      <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${pillRx}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"${dashAttr} />
      <text x="${cx}" y="${cy + 4}" font-size="${fontSize}" font-weight="600" fill="${textColor}" text-anchor="middle">${safeLabel}</text>
    </g>`;
  }

  // 6. I/O Parallelogram
  if (node.stencil === 'io-parallelogram') {
    const skew = Math.min(22, w * 0.16);
    const pts = `${x + skew},${y} ${x + w},${y} ${x + w - skew},${y + h} ${x},${y + h}`;
    return `<g data-node-id="${escapeXmlText(node.id)}" data-stencil="io-parallelogram" opacity="${opacity}">
      <polygon points="${pts}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"${dashAttr} />
      <text x="${cx}" y="${cy + 4}" font-size="${fontSize}" font-weight="600" fill="${textColor}" text-anchor="middle">${safeLabel}</text>
    </g>`;
  }

  // 7. Document (wavy bottom)
  if (node.stencil === 'document') {
    const waveY = y + h - 10;
    const d = `M ${x} ${y} L ${x + w} ${y} L ${x + w} ${waveY} Q ${x + w * 0.75} ${y + h + 6}, ${cx} ${waveY} T ${x} ${waveY} Z`;
    return `<g data-node-id="${escapeXmlText(node.id)}" data-stencil="document" opacity="${opacity}">
      <path d="${d}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"${dashAttr} />
      <text x="${cx}" y="${cy}" font-size="${fontSize}" font-weight="600" fill="${textColor}" text-anchor="middle">${safeLabel}</text>
    </g>`;
  }

  // 8. Actor / User stick figure
  if (node.stencil === 'actor-user') {
    const headR = Math.min(12, h * 0.13);
    const headCy = y + headR + 6;
    const bodyTop = headCy + headR;
    const bodyBot = y + h * 0.56;
    const armY = bodyTop + (bodyBot - bodyTop) * 0.35;
    const legBot = y + h - 22;
    return `<g data-node-id="${escapeXmlText(node.id)}" data-stencil="actor-user" opacity="${opacity}">
      <circle cx="${cx}" cy="${headCy}" r="${headR}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}" />
      <line x1="${cx}" y1="${bodyTop}" x2="${cx}" y2="${bodyBot}" stroke="${stroke}" stroke-width="${sw}" stroke-linecap="round" />
      <line x1="${cx - 18}" y1="${armY}" x2="${cx + 18}" y2="${armY}" stroke="${stroke}" stroke-width="${sw}" stroke-linecap="round" />
      <line x1="${cx}" y1="${bodyBot}" x2="${cx - 15}" y2="${legBot}" stroke="${stroke}" stroke-width="${sw}" stroke-linecap="round" />
      <line x1="${cx}" y1="${bodyBot}" x2="${cx + 15}" y2="${legBot}" stroke="${stroke}" stroke-width="${sw}" stroke-linecap="round" />
      <text x="${cx}" y="${y + h - 5}" font-size="${fontSize}" font-weight="600" fill="${textColor}" text-anchor="middle">${safeLabel}</text>
    </g>`;
  }

  // 9. Text Label
  if (node.stencil === 'text-label') {
    return `<g data-node-id="${escapeXmlText(node.id)}" data-stencil="text-label" opacity="${opacity}">
      ${fill !== 'transparent' && fill !== 'none' ? `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="4" fill="${fill}" />` : ''}
      <text x="${x + 6}" y="${cy + 4}" font-size="${fontSize}" font-weight="600" fill="${textColor}">${safeLabel}</text>
    </g>`;
  }

  // 10. SQL Table / ER Entity (multi-row fields with PK/FK tags)
  if (node.stencil === 'sql-table') {
    const headerH = 28;
    const fields = node.entityFields ?? [];
    const rowH = 24;
    const rowsMarkup = fields
      .map((field, idx) => {
        const ry = y + headerH + idx * rowH;
        if (ry + rowH > y + h + 4) return '';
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
        return `<g>
          ${idx > 0 ? `<line x1="${x}" y1="${ry}" x2="${x + w}" y2="${ry}" stroke="${stroke}" stroke-opacity="0.18" stroke-width="1" />` : ''}
          ${
            badgeText
              ? `<rect x="${x + 8}" y="${ry + 5}" width="32" height="14" rx="3" fill="${badgeFill}" />
                 <text x="${x + 24}" y="${ry + 15}" font-size="8.5" font-weight="700" fill="${badgeTextCol}" text-anchor="middle">${badgeText}</text>`
              : ''
          }
          <text x="${x + (badgeText ? 46 : 12)}" y="${ry + 16}" font-size="11" font-weight="${field.isPrimaryKey ? '700' : '500'}" fill="${textColor}">${escapeXmlText(field.name)}</text>
          ${
            field.type
              ? `<text x="${x + w - 10}" y="${ry + 16}" font-size="10" fill="${textColor}" opacity="0.68" text-anchor="end">${escapeXmlText(field.type)}</text>`
              : ''
          }
        </g>`;
      })
      .join('');

    return `<g data-node-id="${escapeXmlText(node.id)}" data-stencil="sql-table" opacity="${opacity}">
      <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="6" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"${dashAttr} />
      <path d="M ${x} ${y + 6} A 6 6 0 0 1 ${x + 6} ${y} L ${x + w - 6} ${y} A 6 6 0 0 1 ${x + w} ${y + 6} L ${x + w} ${y + headerH} L ${x} ${y + headerH} Z" fill="${stroke}" fill-opacity="0.12" />
      <line x1="${x}" y1="${y + headerH}" x2="${x + w}" y2="${y + headerH}" stroke="${stroke}" stroke-width="1.4" />
      <text x="${x + 12}" y="${y + 18.5}" font-size="${fontSize}" font-weight="700" fill="${textColor}">${safeLabel}</text>
      ${rowsMarkup}
    </g>`;
  }

  // 11. UML Class Box (name / fields / methods)
  if (node.stencil === 'uml-class') {
    const hasStereo = Boolean(node.umlStereotype?.trim());
    const headerH = hasStereo ? 38 : 28;
    const attrs = node.umlAttributes ?? [];
    const methods = node.umlMethods ?? [];
    const lineH = 19;
    const attrSectionH = Math.max(22, attrs.length * lineH + 8);
    const divider2Y = Math.min(y + h - 20, y + headerH + attrSectionH);

    const attrsMarkup = attrs
      .map((a, idx) => {
        const ay = y + headerH + 15 + idx * lineH;
        if (ay > divider2Y - 2) return '';
        return `<text x="${x + 10}" y="${ay}" font-size="10.5" font-family="monospace" fill="${textColor}">${escapeXmlText(`${a.visibility ?? '+'} ${a.signature}`)}</text>`;
      })
      .join('');

    const methodsMarkup = methods
      .map((m, idx) => {
        const my = divider2Y + 15 + idx * lineH;
        if (my > y + h - 4) return '';
        return `<text x="${x + 10}" y="${my}" font-size="10.5" font-family="monospace" fill="${textColor}">${escapeXmlText(`${m.visibility ?? '+'} ${m.signature}`)}</text>`;
      })
      .join('');

    return `<g data-node-id="${escapeXmlText(node.id)}" data-stencil="uml-class" opacity="${opacity}">
      <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="4" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"${dashAttr} />
      <rect x="${x}" y="${y}" width="${w}" height="${headerH}" rx="4" fill="${stroke}" fill-opacity="0.09" />
      ${hasStereo ? `<text x="${cx}" y="${y + 13}" font-size="9.5" fill="${textColor}" opacity="0.75" text-anchor="middle">«${escapeXmlText(node.umlStereotype)}»</text>` : ''}
      <text x="${cx}" y="${y + (hasStereo ? 29 : 19)}" font-size="${fontSize}" font-weight="700" fill="${textColor}" text-anchor="middle">${safeLabel}</text>
      <line x1="${x}" y1="${y + headerH}" x2="${x + w}" y2="${y + headerH}" stroke="${stroke}" stroke-width="1.3" />
      ${attrsMarkup}
      <line x1="${x}" y1="${divider2Y}" x2="${x + w}" y2="${divider2Y}" stroke="${stroke}" stroke-width="1.3" />
      ${methodsMarkup}
    </g>`;
  }

  // 12. UML Component
  if (node.stencil === 'uml-component') {
    return `<g data-node-id="${escapeXmlText(node.id)}" data-stencil="uml-component" opacity="${opacity}">
      <rect x="${x + 6}" y="${y}" width="${w - 6}" height="${h}" rx="6" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"${dashAttr} />
      <rect x="${x}" y="${y + 16}" width="14" height="10" rx="2" fill="${fill}" stroke="${stroke}" stroke-width="1.5" />
      <rect x="${x}" y="${y + 34}" width="14" height="10" rx="2" fill="${fill}" stroke="${stroke}" stroke-width="1.5" />
      <g transform="translate(${x + w - 26} ${y + 8})" stroke="${stroke}" fill="none" stroke-width="1.3">
        <rect x="4" y="0" width="14" height="16" rx="1.5" />
        <rect x="0" y="3" width="7" height="4" fill="${fill}" />
        <rect x="0" y="9" width="7" height="4" fill="${fill}" />
      </g>
      ${safeSub ? `<text x="${cx + 4}" y="${cy - 4}" font-size="10" fill="${textColor}" opacity="0.75" text-anchor="middle">${safeSub}</text>` : ''}
      <text x="${cx + 4}" y="${cy + (safeSub ? 12 : 5)}" font-size="${fontSize}" font-weight="700" fill="${textColor}" text-anchor="middle">${safeLabel}</text>
    </g>`;
  }

  // 13. Standard Process rectangle (no left icon)
  if (node.stencil === 'process') {
    return `<g data-node-id="${escapeXmlText(node.id)}" data-stencil="process" opacity="${opacity}">
      <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"${dashAttr} />
      <text x="${cx}" y="${cy + (safeSub ? -2 : 4)}" font-size="${fontSize}" font-weight="600" fill="${textColor}" text-anchor="middle">${safeLabel}</text>
      ${safeSub ? `<text x="${cx}" y="${cy + 14}" font-size="10" fill="${textColor}" opacity="0.72" text-anchor="middle">${safeSub}</text>` : ''}
    </g>`;
  }

  // 14. Rich IT Stencil Card with pure-SVG vector icon + label + sublabel
  const glyph = renderStencilGlyphSvg(node.stencil, x + 10, cy - 12, sanitizeDiagramColor(node.style?.stroke, meta.defaultStyle.stroke));
  const textX = glyph ? x + 40 : x + 14;

  return `<g data-node-id="${escapeXmlText(node.id)}" data-stencil="${node.stencil}" opacity="${opacity}">
    <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"${dashAttr} />
    ${glyph}
    <text x="${textX}" y="${cy + (safeSub ? -2 : 4)}" font-size="${fontSize}" font-weight="700" fill="${textColor}">${safeLabel}</text>
    ${safeSub ? `<text x="${textX}" y="${cy + 14}" font-size="10" fill="${textColor}" opacity="0.75">${safeSub}</text>` : ''}
  </g>`;
}

export function computeDiagramBounds(
  doc: AdstraticaDiagramDoc,
  padding = 36,
): { minX: number; minY: number; width: number; height: number } {
  if (doc.nodes.length === 0) {
    return { minX: 0, minY: 0, width: 640, height: 320 };
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const n of doc.nodes) {
    minX = Math.min(minX, n.x);
    minY = Math.min(minY, n.y);
    maxX = Math.max(maxX, n.x + n.width);
    maxY = Math.max(maxY, n.y + n.height);
  }

  const nodeById = new Map(doc.nodes.map((n) => [n.id, n]));
  for (const c of doc.connectors) {
    const fn = nodeById.get(c.fromNodeId);
    const tn = nodeById.get(c.toNodeId);
    if (!fn || !tn) continue;
    const geom = computeDiagramConnectorGeometry(
      fn,
      c.fromPort,
      tn,
      c.toPort,
      c.routing,
      c.waypoints,
    );
    for (const pt of geom.points) {
      minX = Math.min(minX, pt.x);
      minY = Math.min(minY, pt.y);
      maxX = Math.max(maxX, pt.x);
      maxY = Math.max(maxY, pt.y);
    }
  }

  return {
    minX: Math.floor(minX - padding),
    minY: Math.floor(minY - padding),
    width: Math.max(240, Math.ceil(maxX - minX + padding * 2)),
    height: Math.max(160, Math.ceil(maxY - minY + padding * 2)),
  };
}

export function renderDiagramToSvgString(
  inputDoc: AdstraticaDiagramDoc,
  options?: {
    background?: string;
    padding?: number;
    includeXmlDeclaration?: boolean;
  },
): string {
  const validated = validateAndNormalizeDiagramDoc(inputDoc);
  const doc = validated.ok ? validated.doc : createEmptyDiagramDoc({ title: 'Invalid Diagram' });
  const bounds = computeDiagramBounds(doc, options?.padding ?? 36);
  const bg = sanitizeDiagramColor(options?.background ?? '#ffffff', '#ffffff');

  // Sort nodes so zones render behind regular shapes, then by zIndex
  const orderedNodes = [...doc.nodes].sort((a, b) => {
    const aZone = a.isZone || a.stencil === 'vpc-zone' ? 0 : 1;
    const bZone = b.isZone || b.stencil === 'vpc-zone' ? 0 : 1;
    if (aZone !== bZone) return aZone - bZone;
    return (a.zIndex ?? 10) - (b.zIndex ?? 10);
  });

  const nodeById = new Map(orderedNodes.map((n) => [n.id, n]));
  const zonesMarkup = orderedNodes
    .filter((n) => n.isZone || n.stencil === 'vpc-zone')
    .map(renderDiagramNodeSvgMarkup)
    .join('\n');

  const shapesMarkup = orderedNodes
    .filter((n) => !(n.isZone || n.stencil === 'vpc-zone'))
    .map(renderDiagramNodeSvgMarkup)
    .join('\n');

  const connectorsMarkup = doc.connectors
    .map((conn) => {
      const fromNode = nodeById.get(conn.fromNodeId);
      const toNode = nodeById.get(conn.toNodeId);
      if (!fromNode || !toNode) return '';

      const geom = computeDiagramConnectorGeometry(
        fromNode,
        conn.fromPort,
        toNode,
        conn.toPort,
        conn.routing,
        conn.waypoints,
      );
      const stroke = sanitizeDiagramColor(conn.style?.stroke, '#475569');
      const textColor = sanitizeDiagramColor(conn.style?.textColor, '#0f172a');
      const sw = conn.style?.strokeWidth ?? 2;
      const dash = getStrokeDasharray(conn.style?.lineStyle);
      const dashAttr = dash ? ` stroke-dasharray="${dash}"` : '';
      const fontSize = conn.style?.fontSize ?? 11;

      const labelText = conn.label?.trim() ?? '';
      const labelWidth = Math.max(36, labelText.length * 6.6 + 14);
      const labelMarkup = labelText
        ? `<g>
            <rect x="${geom.labelPos.x - labelWidth / 2}" y="${geom.labelPos.y - 10}" width="${labelWidth}" height="19" rx="4" fill="#ffffff" fill-opacity="0.94" stroke="${escapeXmlText(stroke)}" stroke-opacity="0.35" stroke-width="1" />
            <text x="${geom.labelPos.x}" y="${geom.labelPos.y + 3.5}" font-size="${fontSize}" font-weight="600" fill="${escapeXmlText(textColor)}" text-anchor="middle">${escapeXmlText(labelText)}</text>
          </g>`
        : '';

      const srcMultMarkup = conn.sourceLabel
        ? `<text x="${geom.sourceLabelPos.x}" y="${geom.sourceLabelPos.y}" font-size="10" font-weight="600" fill="${escapeXmlText(textColor)}" text-anchor="middle">${escapeXmlText(conn.sourceLabel)}</text>`
        : '';
      const dstMultMarkup = conn.targetLabel
        ? `<text x="${geom.targetLabelPos.x}" y="${geom.targetLabelPos.y}" font-size="10" font-weight="600" fill="${escapeXmlText(textColor)}" text-anchor="middle">${escapeXmlText(conn.targetLabel)}</text>`
        : '';

      return `<g data-connector-id="${escapeXmlText(conn.id)}" data-routing="${conn.routing}">
        <path d="${geom.pathD}" fill="none" stroke="${escapeXmlText(stroke)}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round"${dashAttr} />
        ${renderArrowheadSvgMarkup(conn.startArrow, geom.startPoint, geom.startAngleDeg, stroke, sw)}
        ${renderArrowheadSvgMarkup(conn.endArrow, geom.endPoint, geom.endAngleDeg, stroke, sw)}
        ${srcMultMarkup}
        ${dstMultMarkup}
        ${labelMarkup}
      </g>`;
    })
    .join('\n');

  const emptyStateMarkup =
    orderedNodes.length === 0
      ? `<text x="${bounds.minX + bounds.width / 2}" y="${bounds.minY + bounds.height / 2}" font-size="13" fill="#64748b" text-anchor="middle">${escapeXmlText(doc.title)} (Empty Diagram)</text>`
      : '';

  const xmlDecl = options?.includeXmlDeclaration ? '<?xml version="1.0" encoding="UTF-8"?>\n' : '';

  return `${xmlDecl}<svg xmlns="http://www.w3.org/2000/svg" viewBox="${bounds.minX} ${bounds.minY} ${bounds.width} ${bounds.height}" width="${bounds.width}" height="${bounds.height}" style="font-family: Inter, 'Noto Sans', 'DejaVu Sans', system-ui, sans-serif;">
  ${bg !== 'transparent' && bg !== 'none' ? `<rect x="${bounds.minX}" y="${bounds.minY}" width="${bounds.width}" height="${bounds.height}" fill="${escapeXmlText(bg)}" />` : ''}
  ${zonesMarkup}
  ${connectorsMarkup}
  ${shapesMarkup}
  ${emptyStateMarkup}
</svg>`;
}
