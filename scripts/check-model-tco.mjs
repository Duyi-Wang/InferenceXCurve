import assert from 'node:assert/strict';
import { createServer } from 'vite';

const server = await createServer({ server: { middlewareMode: true }, appType: 'custom' });
const originalFetch = globalThis.fetch;
try {
  const sync = await server.ssrLoadModule('/src/inferenceXSync.ts');
  const chart = await server.ssrLoadModule('/src/inferenceCurveChart.ts');
  const tcoSync = await server.ssrLoadModule('/src/inferenceXTcoSync.ts');
  const aliases = [
    'dsv4', 'dsv4pro', 'DeepSeek V4 Pro', 'DeepSeek-V4-Pro',
    'DeepSeek-V4-Pro-0813', 'deepseek-ai/DeepSeek-V4-Pro-0813',
    '/models/DeepSeek-V4-Pro-0813-MXFP4'
  ];
  const base = {
    model: 'DeepSeek-V4-Pro', isl: 1024, osl: 1024,
    hardware: 'b200', framework: 'sglang', precision: 'fp4', specMethod: 'none'
  };
  const lineId = sync.makeInferenceXSyncLineId(base);
  for (const model of aliases) {
    assert.equal(sync.getInferenceXDisplayModel(model), 'DeepSeek-V4-Pro', model);
    assert.equal(sync.makeInferenceXSyncLineId({ ...base, model }), lineId, model);
  }
  assert.equal(sync.getInferenceXDisplayModel('DeepSeek-V4.1-Flash'), 'DeepSeek-V4.1-Flash');
  assert.equal(sync.getInferenceXDisplayModel('dsv41flash'), 'DeepSeek-V4.1-Flash');
  const configs = sync.normalizeInferenceXSyncConfigs([
    { ...base, enabled: false },
    { ...base, model: 'DeepSeek-V4-Pro-0813', enabled: true }
  ]);
  assert.equal(configs.length, 1);
  assert.equal(configs[0].enabled, true);
  assert.equal(configs[0].model, 'DeepSeek-V4-Pro');

  const requests = [];
  globalThis.fetch = async (url) => {
    requests.push(String(url));
    return Response.json([
      { ...base, model: 'dsv4', date: '2026-08-01', spec_method: 'none',
        metrics: { median_intvty: 40, tput_per_gpu: 100 } },
      { ...base, model: 'DeepSeek-V4-Pro-0813', date: '2026-09-19', spec_method: 'none',
        metrics: { median_intvty: 50, tput_per_gpu: 200 } },
      { ...base, hardware: 'gb200', model: 'dsv4', date: '2026-09-20', spec_method: 'none',
        metrics: { median_intvty: 60, tput_per_gpu: 300 } }
    ]);
  };
  const synced = await sync.fetchInferenceXSyncSeries(configs);
  assert.equal(requests.length, 1, 'Alias configs fetch one model history');
  assert.equal(new URL(requests[0]).searchParams.get('model'), 'DeepSeek-V4-Pro');
  assert.equal(synced.series.length, 1);
  assert.equal(synced.series[0].id, lineId);
  assert.deepEqual(synced.series[0].points.map((point) => point.throughput), [200]);
  requests.length = 0;
  await sync.fetchInferenceXSyncSeries([{ ...base, model: 'dsv41flash', enabled: true }]);
  assert.equal(new URL(requests[0]).searchParams.get('model'), 'DeepSeek-V4.1-Flash',
    'The benchmarks API rejects availability keys such as dsv41flash');

  const costs = Object.fromEntries(Object.entries(chart.INFERENCE_CURVE_TCO_COSTS)
    .map(([hardware, rates]) => [hardware, rates.hyperscaler]));
  const line = { id: 'custom', name: 'Custom', hwKey: 'b200_sglang', points: [] };
  const point = { throughput: 173, interactivity: 30, precision: 'fp4',
    disagg: true, num_prefill_gpu: 8, num_decode_gpu: 16 };
  assert.equal(chart.getInferenceCurvePointYValue(point, line, 'totalTokensPerDollar', costs), 360000);
  assert.equal(chart.getInferenceCurvePointYValue(point, line), 173, 'Raw throughput stays intact');
  assert.equal(chart.getInferenceCurvePointYValue(point, line, 'totalTokensPerDollar', { b200: 3.46 }), 180000);
  assert.equal(chart.getInferenceCurvePointYValue({ ...point, throughput: 0 }, line, 'totalTokensPerDollar', costs), 0);
  for (const cost of [0, -1, NaN, Infinity, undefined]) {
    assert.ok(Number.isNaN(chart.getInferenceCurvePointYValue(point, line, 'totalTokensPerDollar', { b200: cost })));
  }
  assert.equal(chart.getInferenceCurveTcoHardware({ ...line, hwKey: '', id: 'gb200_sglang' }), 'gb200');
  assert.equal(chart.getInferenceCurveTcoHardware({ ...line, hwKey: 'gb200-sglang' }), 'gb200');
  assert.equal(costs.tpuv7, 1.03, 'Owning preset matches upstream internal TCO basis');
  assert.equal(chart.getInferenceCurveTcoHardware({ ...line, hwKey: 'unknown', name: 'B200' }), 'unknown');
  assert.equal(chart.getInferenceCurveTcoHardware({ ...line, hwKey: '', name: 'B200 / GB200' }), 'line:custom');
  assert.notEqual(costs.b200, costs.gb200);

  const series = [{ ...line, points: [point, { ...point, throughput: 100, interactivity: 20 }] }];
  const before = structuredClone(series);
  const prepared = chart.prepareInferenceCurveSeries(series, false, 'dark', series,
    'interactivity', false, undefined, 'maximize', 'p90', 'totalTokensPerDollar', costs);
  assert.equal(prepared[0].roofline.length, 1);
  assert.equal(prepared[0].roofline[0].y, 360000);
  assert.deepEqual(series, before, 'TCO does not mutate source data');
  const missing = chart.prepareInferenceCurveSeries(series, false, 'dark', series,
    'interactivity', false, undefined, 'maximize', 'p90', 'totalTokensPerDollar', {});
  assert.equal(missing[0].points.length, 0, 'Unpriced points do not appear on the chart');

  const agentic = [{ ...line, islOsl: 'Agentic Traces', points: [
    { throughput: 173, interactivityPercentiles: { p90: 30 }, endToEndPercentiles: { p90: 10 } },
    { throughput: 100, interactivityPercentiles: { p90: 50 }, endToEndPercentiles: { p90: 20 } }
  ] }];
  const gated = chart.prepareInferenceCurveSeries(agentic, false, 'dark', agentic,
    'interactivity', true, undefined, 'maximize', 'p90', 'totalTokensPerDollar', costs);
  assert.equal(gated[0].points.length, 2);
  assert.deepEqual(gated[0].roofline.map((point) => point.pointIndex), [0], 'Agentic E2E Pareto gate is preserved');

  // Host memory by use, with the same cases as upstream memory-basis.test.ts.
  const memory = chart.INFERENCE_CURVE_HOST_MEMORY_PRICING;
  const mi355x = { id: 'mi355x', name: 'MI355X', hwKey: 'mi355x_vllm', points: [] };
  const offloaded = { throughput: 1000, interactivity: 30, precision: 'fp4', disagg: false,
    num_prefill_gpu: 4, num_decode_gpu: 4 };
  const byUse = (point, target = mi355x) =>
    chart.getInferenceCurvePointYValue(point, target, 'totalTokensPerDollar', costs, memory);
  const close = (actual, expected, message) =>
    assert.ok(Math.abs(actual - expected) < 1e-6 * expected, `${message}: ${actual} != ${expected}`);
  const tokensPerDollar = (cost) => 1000 * 3600 / cost;
  close(byUse({ ...offloaded, kv_offload: 'KV offload DRAM-NVME via UMBP',
    kv_offload_dram_gb: 64, kv_offload_nvme_gb: 2000 }),
    tokensPerDollar(1.5 + (16 + 16 - 384) * 0.000507 + 500 * 0.0000107), 'DRAM + NVMe pools plus the server floor');
  close(byUse({ ...offloaded, kv_offload: 'KV offload off' }),
    tokensPerDollar(1.5 + (16 - 384) * 0.000507), 'No offload is charged only the server floor');
  close(byUse({ ...offloaded, kv_offload: 'none' }),
    tokensPerDollar(1.5 + (16 - 384) * 0.000507), 'Raw upstream modes are accepted');
  close(byUse({ ...offloaded, kv_offload: 'KV offload DRAM via NVME Cache', kv_offload_dram_gb: 64,
    kv_offload_nvme_gb: 2000 }),
    tokensPerDollar(1.5 + (16 + 16 - 384) * 0.000507), 'A backend name is not an offload tier');
  close(byUse({ ...offloaded, kv_offload: 'KV offload NVME', kv_offload_nvme_gb: 2000 }),
    tokensPerDollar(1.5 + (16 - 384) * 0.000507 + 500 * 0.0000107), 'NVMe-only needs no DRAM pool');
  close(byUse({ ...offloaded, disagg: true, num_decode_gpu: 12, kv_offload: 'dram', kv_offload_dram_gb: 1600 }),
    tokensPerDollar(1.5 + (16 + 100 - 384) * 0.000507), 'Pools are shared by prefill and decode GPUs');
  for (const [point, target] of [
    [{ ...offloaded, kv_offload: 'KV offload DRAM via HICACHE' }, mi355x],
    [{ ...offloaded, kv_offload: 'dram-nvme', kv_offload_nvme_gb: 2000 }, mi355x],
    [{ ...offloaded, kv_offload: 'KV offload on', kv_offload_dram_gb: 64 }, mi355x],
    [{ ...offloaded, kv_offload_dram_gb: 64 }, mi355x],
    [{ throughput: 1000, kv_offload: 'KV offload off' }, mi355x],
    [{ ...offloaded, kv_offload: 'KV offload off' }, { ...mi355x, hwKey: 'gb300_dynamo-sglang' }]
  ]) {
    assert.ok(Number.isNaN(byUse(point, target)), 'Unknown pools, GPUs, or hardware are never priced by use');
    assert.ok(chart.getInferenceCurvePointYValue(point, target, 'totalTokensPerDollar', costs) > 0,
      'The provisioned basis is unchanged');
  }
  assert.ok(Number.isNaN(chart.getInferenceCurvePointYValue({ ...offloaded, kv_offload: 'none' }, mi355x,
    'totalTokensPerDollar', { mi355x: 0.1 }, memory)), 'A credit larger than the GPU cost is not a price');
  const byUseSeries = [{ ...mi355x, points: [
    { ...offloaded, kv_offload: 'KV offload DRAM via HICACHE', kv_offload_dram_gb: 64 },
    { ...offloaded, interactivity: 20, kv_offload: 'KV offload DRAM via HICACHE' }
  ] }];
  const byUsePrepared = chart.prepareInferenceCurveSeries(byUseSeries, false, 'dark', byUseSeries,
    'interactivity', false, undefined, 'maximize', 'p90', 'totalTokensPerDollar', costs, memory);
  assert.equal(byUsePrepared[0].points.length, 1, 'A curve never mixes by-use and provisioned prices');
  close(byUsePrepared[0].points[0].tcoHourlyCost, 1.5 + (32 - 384) * 0.000507, 'Tooltip cost is the by-use cost');
  assert.deepEqual(byUsePrepared[0].points[0].tcoHostMemoryUse, { dramGbPerGpu: 32, nvmeGbPerGpu: 0 });
  const provisionedPrepared = chart.prepareInferenceCurveSeries(byUseSeries, false, 'dark', byUseSeries,
    'interactivity', false, undefined, 'maximize', 'p90', 'totalTokensPerDollar', costs);
  assert.equal(provisionedPrepared[0].points.length, 2);
  assert.equal(provisionedPrepared[0].points[0].tcoHourlyCost, 1.5);

  const registry = `export const HW_REGISTRY: Record<string, HwEntry> = {
    // Pricing metadata and comments must not affect parsing.
    b200: { vendor: 'NVIDIA', sort: -1, costh: 2, costr: 4 },
    'tpuv7': { label: 'TPU7x', costh: 1.21, /** rate */ costr: 2 },
    trn3: { tdp: null, costh: 1.05, costr: 1.05 },
    a100: { power: null, costh: 0.78, costr: null },
    futuregpu: { costh: 0, costr: 0 },
  };`;
  const policy = `export const DEFAULT_TCO_BASIS: TcoBasis = 'internal';
    const INTERNAL_OWNER_COST: Record<string, number> = { tpuv7: 1.03, trn3: 0.83 };
    const internalCost = INTERNAL_OWNER_COST[base];
    return {
      costh: basis === 'internal' ? (internalCost ?? entry.costh ?? 0) : (entry.costh ?? 0),
      costr: entry.costr ?? 0,
    };`;
  const attribution = "export const TCO_SOURCE_TITLE =\n  'Current survey';";
  const memoryBasis = `export const DRAM_USD_PER_GB_HOUR = 0.000507;
    export const NVME_USD_PER_GB_HOUR = 0.0000107;
    /** Host DRAM every point is charged for. */
    export const SERVER_DRAM_GB_PER_GPU = 16;
    export const PROVISIONED_HOST_DRAM_GB_PER_GPU: Readonly<Record<string, number>> = {
      b200: 384,
      mi355x: 384,
    };
    const dramPool = point.kv_offload_dram_gb ?? (tiers.has('dram') ? undefined : 0);
    const nvmePool = tiers.has('nvme') ? point.kv_offload_nvme_gb : 0;
    return { dramGbPerGpu: SERVER_DRAM_GB_PER_GPU + dramPool / gpus, nvmeGbPerGpu: nvmePool / gpus };
    return (
      costh +
      (use.dramGbPerGpu - provisioned) * DRAM_USD_PER_GB_HOUR +
      use.nvmeGbPerGpu * NVME_USD_PER_GB_HOUR
    );`;
  const parseSources = (overrides = {}) => {
    const sources = { registry, policy, attribution, memoryBasis, ...overrides };
    return tcoSync.parseInferenceXTcoSources(
      sources.registry, sources.policy, sources.attribution, sources.memoryBasis);
  };
  const parsed = parseSources();
  assert.deepEqual(parsed.costs.b200, { hyperscaler: 2, rental: 4 });
  assert.equal(parsed.costs.tpuv7.hyperscaler, 1.03);
  assert.equal(parsed.costs.trn3.hyperscaler, 0.83, 'Every internal owner cost applies');
  assert.deepEqual(parsed.costs.a100, { hyperscaler: 0.78, rental: 0 }, 'A null price is unpublished');
  assert.equal(parsed.costs.futuregpu.hyperscaler, 0, 'Unpublished zero rates stay unpriced');
  assert.equal(parsed.sourceTitle, 'Current survey');
  assert.deepEqual(parsed.hostMemory, {
    dramUsdPerGbHour: 0.000507, nvmeUsdPerGbHour: 0.0000107, serverDramGbPerGpu: 16,
    provisionedDramGbPerGpu: { b200: 384, mi355x: 384 }
  });
  const external = parseSources({ policy: policy.replace("= 'internal'", "= 'external'") });
  assert.equal(external.costs.tpuv7.hyperscaler, 1.21);
  assert.equal(external.costs.trn3.hyperscaler, 1.05);
  assert.throws(() => parseSources({ registry: registry.replace('costh: 2', 'costh: calculatePrice()') }));
  assert.throws(() => parseSources({ registry: registry.replace('costh: 2', 'costh: -2') }));
  assert.throws(() => parseSources({ policy: policy.replace('internalCost ?? entry.costh', 'entry.costh * 2') }));
  assert.throws(() => parseSources({ policy: policy.replace('trn3: 0.83', 'unknowngpu: 0.83') }));
  assert.throws(() => parseSources({ attribution: '' }));
  assert.throws(() => parseSources({ memoryBasis: '' }), /by-use host memory policy changed/);
  assert.throws(() => parseSources({ memoryBasis: memoryBasis.replace('point.kv_offload_dram_gb', 'point.host_dram_peak_gb') }),
    /by-use host memory policy changed/, 'A different use definition is never priced with the old formula');
  assert.throws(() => parseSources({ memoryBasis: memoryBasis.replace('= 0.000507', '= dramRate()') }),
    /by-use host memory prices/);
  assert.throws(() => parseSources({ memoryBasis: memoryBasis.replace('mi355x: 384', 'mi355x: 0') }),
    /by-use host memory prices/);
  const revision = 'a'.repeat(40);
  const now = Date.now();
  const snapshot = { ...parsed, revision, checkedAt: new Date(now).toISOString() };
  assert.deepEqual(tcoSync.readInferenceXTcoPriceSnapshot(snapshot), snapshot);
  const { hostMemory, ...legacySnapshot } = snapshot;
  assert.deepEqual(tcoSync.readInferenceXTcoPriceSnapshot(legacySnapshot), legacySnapshot,
    'Prices cached before by-use pricing stay readable');
  assert.equal(tcoSync.readInferenceXTcoPriceSnapshot({ ...snapshot,
    hostMemory: { ...hostMemory, dramUsdPerGbHour: -1 } }), null);
  assert.equal(tcoSync.readInferenceXTcoPriceSnapshot({ ...snapshot, costs: { b200: { hyperscaler: Infinity, rental: 4 } } }), null);
  assert.equal(tcoSync.readInferenceXTcoPriceSnapshot({ ...snapshot, checkedAt: 'invalid' }), null);
  assert.equal(tcoSync.shouldRefreshInferenceXTcoPrices(snapshot, now + 23 * 3600000), false);
  assert.equal(tcoSync.shouldRefreshInferenceXTcoPrices(snapshot, now + 24 * 3600000), true);
  assert.equal(tcoSync.shouldRefreshInferenceXTcoPrices(null, now), true);
  const priceSources = {
    'packages/constants/src/gpu-keys.ts': registry,
    'packages/app/src/lib/catalog/constants.ts': policy,
    'packages/constants/src/tco.ts': attribution,
    'packages/app/src/lib/benchmarks/memory-basis.ts': memoryBasis
  };
  const priceSourceResponse = (url, ref) => {
    const path = new URL(url).pathname.split(`/${ref}/`)[1];
    return Object.hasOwn(priceSources, path)
      ? new Response(priceSources[path])
      : new Response('', { status: 404 });
  };
  const priceRequests = [];
  globalThis.fetch = async (url, options) => {
    priceRequests.push(String(url));
    assert.equal(options.credentials, 'omit');
    if (String(url).includes('api.github.com')) return Response.json([{ sha: revision }]);
    assert.ok(String(url).includes(`/${revision}/`), 'All price files use the same commit');
    return priceSourceResponse(url, revision);
  };
  assert.equal((await tcoSync.fetchInferenceXTcoPrices()).costs.b200.hyperscaler, 2);
  assert.equal(priceRequests.length, 5);
  globalThis.fetch = async (url) => {
    if (String(url).includes('api.github.com')) return new Response('', { status: 403 });
    assert.ok(String(url).includes('/HEAD/'));
    return priceSourceResponse(url, 'HEAD');
  };
  assert.equal((await tcoSync.fetchInferenceXTcoPrices()).costs.b200.hyperscaler, 2,
    'Raw sources work when GitHub API quota is exhausted');
  globalThis.fetch = async (url) => {
    if (String(url).includes('api.github.com')) return Response.json([{ sha: revision }]);
    if (String(url).endsWith('/catalog/constants.ts')) return new Response('', { status: 404 });
    return priceSourceResponse(url, revision);
  };
  await assert.rejects(tcoSync.fetchInferenceXTcoPrices(), /HTTP 404, .*\/catalog\/constants\.ts/);
  globalThis.fetch = async () => new Response('', { status: 403 });
  await assert.rejects(tcoSync.fetchInferenceXTcoPrices(), /HTTP 403/);
  console.log('Model aliases, sync, TCO math, by-use host memory, Pareto, price parsing, cache expiry, and price refresh checks passed.');
} finally {
  globalThis.fetch = originalFetch;
  await server.close();
}
