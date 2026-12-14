import type { InferenceCurveHostMemoryPricing } from './inferenceCurveChart';

export interface InferenceXTcoPriceSnapshot {
  revision: string;
  checkedAt: string;
  sourceTitle: string;
  costs: Record<string, { hyperscaler: number; rental: number }>;
  /** By-use host memory pricing; absent from snapshots cached before it was published. */
  hostMemory?: InferenceCurveHostMemoryPricing;
}

export const INFERENCEX_TCO_REPOSITORY = 'https://github.com/SemiAnalysisAI/InferenceX-app';
export const INFERENCEX_TCO_CACHE_KEY = 'inferencex-curve:tco-prices:v1';
const PRICE_REFRESH_INTERVAL_MS = 24 * 60 * 60 * 1000;

export function shouldRefreshInferenceXTcoPrices(
  snapshot: InferenceXTcoPriceSnapshot | null,
  now = Date.now()
): boolean {
  const age = snapshot ? now - Date.parse(snapshot.checkedAt) : Number.NaN;
  return !Number.isFinite(age) || age < 0 || age >= PRICE_REFRESH_INTERVAL_MS;
}

export function readInferenceXTcoPriceSnapshot(value: unknown): InferenceXTcoPriceSnapshot | null {
  if (!isRecord(value) || !isRecord(value.costs) || !isRevision(value.revision) ||
    typeof value.checkedAt !== 'string' || !Number.isFinite(Date.parse(value.checkedAt)) ||
    typeof value.sourceTitle !== 'string' || !value.sourceTitle.trim()) return null;
  const costs = readPriceEntries(value.costs, 'hyperscaler', 'rental');
  if (!costs) return null;
  const hostMemory = value.hostMemory === undefined ? undefined : readHostMemoryPricing(value.hostMemory);
  if (hostMemory === null) return null;
  return {
    revision: value.revision,
    checkedAt: value.checkedAt,
    sourceTitle: value.sourceTitle,
    costs,
    ...(hostMemory ? { hostMemory } : {})
  };
}

export async function fetchInferenceXTcoPrices(): Promise<InferenceXTcoPriceSnapshot> {
  // GitHub permits browser CORS requests, including from static GitHub Pages.
  // Pin to a commit when the anonymous GitHub API quota is available. The raw
  // default-branch files remain accessible when that separate API is rate-limited.
  let revision = 'HEAD';
  try {
    const response = await fetchPriceSource(
      'https://api.github.com/repos/SemiAnalysisAI/InferenceX-app/commits?per_page=1'
    );
    const commits: unknown = await response.json();
    const sha = Array.isArray(commits) && isRecord(commits[0]) ? commits[0].sha : undefined;
    if (isRevision(sha)) revision = sha;
  } catch {
    // Fetch and validate all raw files before replacing any cached prices.
  }
  const root = `https://raw.githubusercontent.com/SemiAnalysisAI/InferenceX-app/${revision}`;
  const [registry, policy, attribution, memoryBasis] = await Promise.all([
    'packages/constants/src/gpu-keys.ts',
    'packages/app/src/lib/catalog/constants.ts',
    'packages/constants/src/tco.ts',
    'packages/app/src/lib/benchmarks/memory-basis.ts'
  ].map(async (path) => (await fetchPriceSource(`${root}/${path}`)).text()));
  return {
    revision,
    checkedAt: new Date().toISOString(),
    ...parseInferenceXTcoSources(registry!, policy!, attribution!, memoryBasis!)
  };
}

async function fetchPriceSource(url: string): Promise<Response> {
  const response = await fetch(url, { signal: AbortSignal.timeout(15000), credentials: 'omit' });
  if (!response.ok) {
    throw new Error(`Could not fetch upstream prices (HTTP ${response.status}, ${new URL(url).pathname}).`);
  }
  return response;
}

export function parseInferenceXTcoSources(
  registry: string,
  policy: string,
  attribution: string,
  memoryBasis: string
): Pick<InferenceXTcoPriceSnapshot, 'costs' | 'sourceTitle' | 'hostMemory'> {
  const entries = readLiteralDeclaration(registry, 'HW_REGISTRY');
  if (!entries) throw new Error('Upstream hardware price registry was not found.');
  const costs = readPriceEntries(entries, 'costh', 'costr');
  if (!costs) throw new Error('Upstream hardware prices have an unsupported format.');

  // Follow the upstream default owning basis, including internal owner costs.
  // Fail on an unfamiliar policy instead of silently substituting a wrong rate.
  const basis = /DEFAULT_TCO_BASIS[^=]*=\s*['"](internal|external)['"]/u.exec(policy)?.[1];
  const compactPolicy = compactSource(policy);
  if (!basis || !compactPolicy.includes('constinternalCost=INTERNAL_OWNER_COST[base];') ||
    !compactPolicy.includes("costh:basis==='internal'?(internalCost??entry.costh??0):(entry.costh??0)") ||
    !compactPolicy.includes('costr:entry.costr??0')) {
    throw new Error('Upstream pricing policy changed; existing prices were kept.');
  }
  const overrides = readLiteralDeclaration(policy, 'INTERNAL_OWNER_COST');
  if (!overrides ||
    !Object.entries(overrides).every(([hardware, cost]) => Object.hasOwn(costs, hardware) && isPrice(cost))) {
    throw new Error('Upstream owning-cost adjustment has an unsupported format.');
  }
  if (basis === 'internal') {
    Object.entries(overrides).forEach(([hardware, cost]) => { costs[hardware]!.hyperscaler = cost as number; });
  }
  const sourceTitle = /\bTCO_SOURCE_TITLE\s*=\s*['"]([^'"\n]+)['"]/u.exec(attribution)?.[1];
  if (!sourceTitle) throw new Error('Upstream price attribution was not found.');
  return { costs, sourceTitle, hostMemory: parseHostMemoryPricing(memoryBasis) };
}

// By-use host memory pricing. The chart reimplements this formula, so reject any
// upstream change to it instead of pricing with constants that no longer mean the same.
function parseHostMemoryPricing(source: string): InferenceCurveHostMemoryPricing {
  const compact = compactSource(source);
  if (![
    "constdramPool=point.kv_offload_dram_gb??(tiers.has('dram')?undefined:0);",
    "constnvmePool=tiers.has('nvme')?point.kv_offload_nvme_gb:0;",
    'dramGbPerGpu:SERVER_DRAM_GB_PER_GPU+dramPool/gpus',
    'nvmeGbPerGpu:nvmePool/gpus',
    'costh+(use.dramGbPerGpu-provisioned)*DRAM_USD_PER_GB_HOUR+use.nvmeGbPerGpu*NVME_USD_PER_GB_HOUR'
  ].every((rule) => compact.includes(rule))) {
    throw new Error('Upstream by-use host memory policy changed; existing prices were kept.');
  }
  const readRate = (name: string): unknown => {
    const value = new RegExp(`\\bexport\\s+const\\s+${name}\\s*=\\s*(\\d+(?:\\.\\d+)?(?:e[+-]?\\d+)?)\\s*;`, 'iu')
      .exec(source)?.[1];
    return value === undefined ? undefined : Number(value);
  };
  const pricing = readHostMemoryPricing({
    dramUsdPerGbHour: readRate('DRAM_USD_PER_GB_HOUR'),
    nvmeUsdPerGbHour: readRate('NVME_USD_PER_GB_HOUR'),
    serverDramGbPerGpu: readRate('SERVER_DRAM_GB_PER_GPU'),
    provisionedDramGbPerGpu: readLiteralDeclaration(source, 'PROVISIONED_HOST_DRAM_GB_PER_GPU')
  });
  if (!pricing) throw new Error('Upstream by-use host memory prices have an unsupported format.');
  return pricing;
}

function readHostMemoryPricing(value: unknown): InferenceCurveHostMemoryPricing | null {
  if (!isRecord(value) || !isRecord(value.provisionedDramGbPerGpu)) return null;
  const { dramUsdPerGbHour, nvmeUsdPerGbHour, serverDramGbPerGpu } = value;
  const provisioned = Object.entries(value.provisionedDramGbPerGpu);
  if (!isPositive(dramUsdPerGbHour) || !isPositive(nvmeUsdPerGbHour) || !isPrice(serverDramGbPerGpu) ||
    !provisioned.length ||
    !provisioned.every(([hardware, dram]) => /^[a-z][a-z0-9]*$/u.test(hardware) && isPositive(dram))) {
    return null;
  }
  return {
    dramUsdPerGbHour,
    nvmeUsdPerGbHour,
    serverDramGbPerGpu,
    provisionedDramGbPerGpu: Object.fromEntries(provisioned) as Record<string, number>
  };
}

function compactSource(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/\/\/[^\n]*/gu, '').replace(/\s+/gu, '');
}

function readLiteralDeclaration(source: string, name: string): Record<string, unknown> | null {
  const declaration = new RegExp(`\\bconst\\s+${name}\\b[^=]*=\\s*`, 'u').exec(source);
  if (!declaration) return null;
  const value = parseLiteralObject(source.slice(declaration.index + declaration[0].length));
  return isRecord(value) ? value : null;
}

function readPriceEntries(
  entries: Record<string, unknown>,
  owningKey: string,
  rentalKey: string
): InferenceXTcoPriceSnapshot['costs'] | null {
  const costs: InferenceXTcoPriceSnapshot['costs'] = {};
  for (const [hardware, entry] of Object.entries(entries)) {
    if (!/^[a-z][a-z0-9]*$/u.test(hardware) || !isRecord(entry)) return null;
    // Null or zero denotes an unpublished price; the chart excludes it until priced.
    const hyperscaler = entry[owningKey] ?? 0;
    const rental = entry[rentalKey] ?? 0;
    if (!isPrice(hyperscaler) || !isPrice(rental)) return null;
    costs[hardware] = { hyperscaler, rental };
  }
  return Object.keys(costs).length ? costs : null;
}

function isPrice(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function isPositive(value: unknown): value is number {
  return isPrice(value) && value > 0;
}

function isRevision(value: unknown): value is string {
  return typeof value === 'string' && (value === 'HEAD' || /^[a-f0-9]{40}$/u.test(value));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// Read only literal objects, strings, numbers and null. Never evaluate remote code.
function parseLiteralObject(source: string): unknown {
  let position = 0;
  const skip = () => {
    const whitespace = /^(?:\s+|\/\*[\s\S]*?\*\/|\/\/[^\n]*)*/u.exec(source.slice(position))![0];
    position += whitespace.length;
  };
  const readString = (): string => {
    const quote = source[position++]!;
    let result = '';
    while (position < source.length) {
      const char = source[position++]!;
      if (char === quote) return result;
      if (char === '\\') {
        const escaped = source[position++]!;
        if (![quote, '\\'].includes(escaped)) throw new Error('Unsupported upstream string escape.');
        result += escaped;
      } else result += char;
    }
    throw new Error('Unterminated upstream price string.');
  };
  const read = (): unknown => {
    skip();
    if (source[position] === '"' || source[position] === "'") return readString();
    if (/^null\b/u.test(source.slice(position, position + 5))) {
      position += 4;
      return null;
    }
    if (source[position] !== '{') {
      const number = /^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/iu.exec(source.slice(position));
      if (!number) throw new Error('Unsupported expression in upstream price registry.');
      position += number[0].length;
      return Number(number[0]);
    }
    position += 1;
    const result: Record<string, unknown> = Object.create(null);
    skip();
    while (source[position] !== '}') {
      const quoted = source[position] === '"' || source[position] === "'";
      const key = quoted ? readString() : /^[a-zA-Z_][a-zA-Z0-9_]*/u.exec(source.slice(position))?.[0];
      if (!key) throw new Error('Unsupported upstream price key.');
      if (!quoted) position += key.length;
      skip();
      if (source[position++] !== ':') throw new Error('Unsupported upstream price entry.');
      result[key] = read();
      skip();
      if (source[position] === '}') break;
      if (source[position++] !== ',') throw new Error('Unsupported upstream price expression.');
      skip();
    }
    position += 1;
    return result;
  };
  return read();
}
