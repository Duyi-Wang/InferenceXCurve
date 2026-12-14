import assert from 'node:assert/strict';
import { createServer } from 'vite';

const server = await createServer({ server: { middlewareMode: true }, appType: 'custom' });
const originalFetch = globalThis.fetch;
try {
  const sync = await server.ssrLoadModule('/src/inferenceXSync.ts');
  const base = {
    isl: 1024, osl: 1024, precision: 'fp4', hardware: 'mi355x',
    framework: 'sglang', specMethod: 'none', enabled: true
  };
  // Official model groups, including aliases not yet present in availability.
  for (const [model, display, keys] of [
  [
    "DeepSeek-R1-0528",
    "DeepSeek-R1-0528",
    [
      "dsr1"
    ]
  ],
  [
    "gpt-oss-120b",
    "gpt-oss-120b",
    [
      "gptoss120b"
    ]
  ],
  [
    "Llama-3.3-70B-Instruct-FP8",
    "Llama-3.3-70B-Instruct-FP8",
    [
      "llama70b"
    ]
  ],
  [
    "Qwen-3.5-397B-A17B",
    "Qwen-3.5-397B-A17B",
    [
      "qwen3.5"
    ]
  ],
  [
    "Qwen3.8-Flash-Next",
    "Qwen3.8-Flash-Next",
    [
      "qwen3.8next"
    ]
  ],
  [
    "Qwen3.8-27B",
    "Qwen3.8-27B",
    [
      "qwen3.827b"
    ]
  ],
  [
    "Qwen3.8-27B-Eager",
    "Qwen3.8-27B-Eager",
    [
      "qwen3.827beager"
    ]
  ],
  [
    "Kimi-K2.5",
    "Kimi-K2.5",
    [
      "kimik2.5",
      "kimik2.6",
      "kimik2.7-code"
    ]
  ],
  [
    "Kimi-K3",
    "Kimi-K3",
    [
      "kimik3"
    ]
  ],
  [
    "Kimi-K3.1-Pro",
    "Kimi-K3.1-Pro",
    [
      "kimik3.1"
    ]
  ],
  [
    "MiniMax-M2.5",
    "MiniMax-M2.5",
    [
      "minimaxm2.5",
      "minimaxm2.7"
    ]
  ],
  [
    "MiniMax-M3",
    "MiniMax-M3",
    [
      "minimaxm3"
    ]
  ],
  [
    "MiniMax-M3.1-Flash",
    "MiniMax-M3.1-Flash",
    [
      "minimaxm31flash"
    ]
  ],
  [
    "GLM-5",
    "GLM-5",
    [
      "glm5",
      "glm5.1"
    ]
  ],
  [
    "GLM-5.2",
    "GLM-5.2",
    [
      "glm5.2",
      "glm5.3"
    ]
  ],
  [
    "GLM-5.3-Flash",
    "GLM-5.3-Flash",
    [
      "glm5.3flash"
    ]
  ],
  [
    "DeepSeek-V4-Pro",
    "DeepSeek-V4-Pro",
    [
      "dsv4"
    ]
  ],
  [
    "DeepSeek-V4.1-Flash",
    "DeepSeek-V4.1-Flash",
    [
      "dsv41flash"
    ]
  ],
  [
    "Muse-Spark-Open",
    "Muse-Spark-Open",
    [
      "musespark"
    ]
  ]
]) {
    const config = { ...base, model };
    const canonicalId = sync.makeInferenceXSyncLineId({ ...base, model: display });
    for (const alias of [model, display, ...keys]) {
      assert.equal(sync.getInferenceXDisplayModel(alias), display);
      assert.equal(sync.makeInferenceXSyncLineId({ ...base, model: alias }), canonicalId);
    }
    globalThis.fetch = async (url) => {
      assert.equal(new URL(url).searchParams.get('model'), display);
      return Response.json(keys.map((key, index) => ({
        ...base, model: key, date: '2026-11-02', spec_method: 'none', conc: index + 1,
        metrics: { median_intvty: 40 + index, tput_per_gpu: 100 + index }
      })));
    };
    const result = await sync.fetchInferenceXSyncSeries([config]);
    assert.equal(result.series.length, 1);
    assert.equal(result.series[0].model, display);
    assert.equal(result.series[0].points.length, keys.length);
    assert.equal(result.series[0].id, canonicalId);
  }
  const agentic = {
    ...base, model: 'kimik3.1', scenario: 'agentic-traces', isl: 0, osl: 0
  };
  const canonicalId = sync.makeInferenceXSyncLineId(agentic);
  for (const model of ['Kimi-K3.1-Pro', 'moonshotai/Kimi-K3.1-Pro', '/models/Kimi-K3.1-Pro-MXFP4']) {
    assert.equal(sync.makeInferenceXSyncLineId({ ...agentic, model }), canonicalId);
    assert.equal(sync.getInferenceXDisplayModel(model), 'Kimi-K3.1-Pro');
  }
  assert.notEqual(sync.makeInferenceXSyncLineId({ ...agentic, model: 'Kimi-K3' }), canonicalId);
  globalThis.fetch = async (url) => {
    assert.equal(new URL(url).searchParams.get('model'), 'Kimi-K3.1-Pro');
    return Response.json([{
      ...agentic, benchmark_type: 'agentic_traces', date: '2026-11-05',
      spec_method: 'draft_model', conc: 1,
      metrics: { p90_intvty: 100, tput_per_gpu: 200,
        spec_algorithm: 'dflash', spec_draft_model: 'RadixArk/Kimi-K3.1-Dflash2-Preview' }
    }]);
  };
  const result = await sync.fetchInferenceXSyncSeries([agentic]);
  assert.equal(result.series.length, 1);
  const line = result.series[0];
  assert.equal(line.id, canonicalId);
  assert.equal(line.mtp, undefined);
  assert.equal(line.points[0].spec_decoding, 'draft_model');
  assert.equal(line.points[0].spec_algorithm, 'dflash');
  assert.equal(line.points[0].spec_draft_model, 'RadixArk/Kimi-K3.1-Dflash2-Preview');
  const changed = structuredClone(line);
  changed.points[0].spec_algorithm = 'dspark';
  assert.notEqual(sync.fingerprintInferenceCurveSeries(line), sync.fingerprintInferenceCurveSeries(changed));
  const legacy = structuredClone(line);
  delete legacy.points[0].spec_algorithm;
  delete legacy.points[0].spec_draft_model;
  const legacyFingerprint = sync.fingerprintInferenceCurveSeries(legacy);
  const detailedFingerprint = sync.fingerprintInferenceCurveSeries(line);
  assert.equal(sync.hasInferenceXSyncSeriesUpdate(line, legacyFingerprint, legacy), false,
    'Adding descriptive metadata must not flag previously synced data');
  assert.equal(sync.hasInferenceXSyncSeriesUpdate(line, undefined, legacy), false,
    'Imported data without a saved sync fingerprint has the same compatibility');
  assert.equal(sync.hasInferenceXSyncSeriesUpdate(changed, detailedFingerprint, line), false,
    'Metadata-only backfills must also work after saving the detailed fingerprint');
  const updated = structuredClone(line);
  updated.points[0].throughput += 1;
  for (const fingerprint of [undefined, legacyFingerprint, detailedFingerprint]) {
    assert.equal(sync.hasInferenceXSyncSeriesUpdate(updated, fingerprint, legacy), true,
      'Real throughput changes must still be staged');
  }
  const specChanged = structuredClone(line);
  specChanged.points[0].spec_decoding = 'none';
  assert.equal(sync.hasInferenceXSyncSeriesUpdate(specChanged, legacyFingerprint, legacy), true,
    'Changes to the original speculative method still count as data changes');
  assert.equal(sync.hasInferenceXSyncSeriesUpdate(line, undefined, undefined), true,
    'A missing curve must still be added');
  assert.equal(sync.hasInferenceXSyncSeriesUpdate(line, 'different-source-data', legacy), true,
    'A locally edited curve must not replace the saved upstream baseline');

  // Declared KV offload pools price owning TCO by host memory use.
  const offloadRow = {
    ...agentic, benchmark_type: 'agentic_traces', date: '2026-12-08', spec_method: 'none',
    conc: 1, offload_mode: 'on', num_prefill_gpu: 4, num_decode_gpu: 4
  };
  globalThis.fetch = async () => Response.json([
    { ...offloadRow, metrics: { p90_intvty: 100, tput_per_gpu: 200, kv_offloading: 'dram-nvme',
      kv_offload_backend: 'umbp', kv_offload_dram_gb: 64, kv_offload_nvme_gb: 2000 } },
    { ...offloadRow, conc: 2, metrics: { p90_intvty: 90, tput_per_gpu: 300, kv_offloading: 'dram',
      kv_offload_backend: 'hicache' } }
  ]);
  const pooled = (await sync.fetchInferenceXSyncSeries([agentic])).series[0];
  const [twoTier, undeclared] = pooled.points.toSorted((a, b) => a.concurrency - b.concurrency);
  assert.equal(twoTier.kv_offload, 'KV offload DRAM-NVME via UMBP',
    'A two-tier target is not split into a DRAM target and an nvme backend');
  assert.equal(twoTier.kv_offload_dram_gb, 64);
  assert.equal(twoTier.kv_offload_nvme_gb, 2000);
  assert.equal(undeclared.kv_offload, 'KV offload DRAM via HICACHE');
  assert.ok(!('kv_offload_dram_gb' in undeclared) && !('kv_offload_nvme_gb' in undeclared));
  const unpooled = structuredClone(pooled);
  unpooled.points.forEach((point) => {
    delete point.kv_offload_dram_gb;
    delete point.kv_offload_nvme_gb;
  });
  assert.equal(sync.hasInferenceXSyncSeriesUpdate(pooled, sync.fingerprintInferenceCurveSeries(unpooled), unpooled), true,
    'Newly declared pools change by-use TCO, so they stage an update');
  assert.equal(sync.hasInferenceXSyncSeriesUpdate(pooled, sync.fingerprintInferenceCurveSeries(pooled), pooled), false);
  assert.equal(sync.hasInferenceXSyncSeriesUpdate(line, legacyFingerprint, legacy), false,
    'Curves without declared pools keep their saved fingerprint');
  console.log('Official model aliases, API parameters, merged curves, K3.1 Agentic metadata, and KV offload pools passed.');
} finally {
  globalThis.fetch = originalFetch;
  await server.close();
}
