# Offline E5-small CPU embeddings

## Model and safety contract

- Publisher: [intfloat/multilingual-e5-small](https://huggingface.co/intfloat/multilingual-e5-small), MIT.
- Pinned upstream revision: `614241f622f53c4eeff9890bdc4f31cfecc418b3`.
- Pinned production candidate: **full 8-bit unsigned** (U8U8) dynamic per-channel
  ONNX graph, generated from the publisher float model with ONNX Runtime 1.31.1.
  This is integer quantization, not an FP16 or 4-bit model; its weights are
  unsigned rather than signed. We avoided the publisher's VNNI-specific graph
  because the tested x64 hosts lack VNNI. Microsoft explains the [U8U8 option
  and signed saturation on AVX2](https://onnxruntime.ai/docs/performance/model-optimizations/quantization.html).
- Runtime: `onnxruntime-node@1.31.1` CPU and HF Rust-native
  `tokenizers@1.0.0` (Node >=22, Apache-2.0); local files only. No inference
  downloads, external AI API, credentials, OCR execution, or hosted deployment.
- Encoder uses English literal `passage: ` for indexed content and
  `query: ` for searches in **all** supported languages; exact pinned
  tokenizer includes BOS/EOS and refuses truncation. Masked mean pooling
  plus L2 normalization produces 384 finite floats. The adapter rejects >384
  model tokens for both roles. Use its synchronous `tokenCounter` for
  chunking and do not store estimated chunks as ready embeddings.
- Float is an explicit quality control, never an automatic fallback or the
  same vector space. Store/compare **embeddingSpace** exactly, including
  artifact digest, model revision, and framing/pooling policy. An embedding
  space change requires reindexing. Parent-child and tenant retrieval are
  separate application components.

## Provision public assets privately (not in Git)

The source links are pinned publisher files and the output graph is vetted.
Keep the asset directory outside the checkout and browser/static output.
No model weights or client data are tracked. Provision on the server/operator's
trusted machine only; do not allow arbitrary paths from user requests.

```bash
ASSETS=/absolute/private/e5-assets
mkdir -p "$ASSETS"
BASE=https://huggingface.co/intfloat/multilingual-e5-small/resolve/614241f622f53c4eeff9890bdc4f31cfecc418b3/onnx
curl -fL "$BASE/tokenizer.json" -o "$ASSETS/tokenizer.json"
curl -fL "$BASE/model.onnx" -o "$ASSETS/model-fp32.onnx"
python -m venv /absolute/private/e5-quant-venv
/absolute/private/e5-quant-venv/bin/python -m pip install -r apps/api/scripts/e5-quant-requirements.txt
PYTHONHASHSEED=0 OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1 \
  /absolute/private/e5-quant-venv/bin/python apps/api/scripts/prepare-e5-assets.py --assets-dir "$ASSETS"
```

| File | Bytes | SHA-256 |
| --- | ---: | --- |
| tokenizer.json | 17,082,730 | `0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39` |
| model-fp32.onnx | 470,268,510 | `ca456c06b3a9505ddfd9131408916dd79290368331e7d76bb621f1cba6bc8665` |
| model-uint8.onnx | 118,330,479 | `c9391bd927dbf1aadedde96db8ad660034be110d04de4eb4ee6ec323d5dab618` |

The pinned conversion script checks upstream digests, rejects unexpected
dependencies, uses no calibration data, quantizes MatMul/Gather, validates the
graph (72 MatMulInteger nodes, 150 integer initializer tensors), and verifies
the vetted generated graph digest before installing. If conversion differs,
stop, investigate, and do not alter the pin or mix spaces. Only the quantized
graph and tokenizer are required by the normal adapter. The native tokenizer
and ONNX runtime both ship Linux x86-64 and ARM64 binaries, but this model has
not been exercised on Neon ARM64 or serverless memory limits.

```bash
cd apps/api
ONNXRUNTIME_NODE_INSTALL=skip npm ci --workspaces=false
E5_ASSETS_DIR="$ASSETS" npm run test:e5
```

Without the environment variable, the real model test is explicitly skipped,
so a successful unit-only run is not model validation.

```ts
const model = await createE5Embedder({assetsDir: trustedAbsolutePath, threads: 2, batchSize: 8});
const prepared = chunkLegalDocument(extraction.pageResults, {
  documentId, maxTokens: model.maxTokens, targetTokens: 352,
  tokenCounter: model.tokenCounter,
});
const vectors = await model.embedDocuments(prepared.children.map(child => child.embeddingText));
const [queryVector] = await model.embedQueries([query]);
// Persist vectors only after verifying ownership, source revision and embeddingSpace.
// Indexing callers batch at most 128 passages and must close the process on shutdown.
await model.dispose();
```

## Local validation — 22 Dec 2026

34 artificial bilingual passages (17 legal-style topics × two languages), 34
semantic queries in the same languages and three citation-style queries. Gold
relevance is topic-defined. No real legal corpus or client documents were used;
the synthetic cases, sections and legal phrasing are not a source of law.
Each semantic query was evaluated against the English-only, Hindi-only, and
mixed corpus. One warmup query was excluded. Both engines ran sequentially
on the same AMD EPYC 7763 x64 cloud VM, Node 24.24.0, four CPU threads, batch
size eight. Cold initialization includes SHA hashing, native imports, session
construction and tokenizer loading. The fixture SHA-256 is
`ab99d52697e828419cddaa927846feb7a10a2f8c34fd0a59e029b2412d013e40`.

| Metric | 8-bit | FP32 |
| --- | ---: | ---: |
| Graph file | 118.33 MB | 470.27 MB |
| Max process RSS observed | 613.55 MiB | 1,205.66 MiB |
| Cold initialization | 6.25 s | 13.40 s |
| Short single-query p50 | 7.52 ms | 22.31 ms |
| Short single-query p95 | 10.58 ms | 121.11 ms |
| Batched short passages/s | 55.68 | 21.67 |
| Four long (350–361-token) passages | 0.811 s | 2.073 s |
| Monolingual R@1 (EN→EN) | 17/17 | 17/17 |
| Monolingual R@1 (HI→HI) | 17/17 | 17/17 |
| Cross-language R@1 (EN→HI) | 16/17 | 16/17 |
| Cross-language R@1 (HI→EN) | 16/17 | 16/17 |
| All target-language R@1 (68 rankings) | 97.06% | 97.06% |
| All target-language nDCG@10 | 97.99% | 97.99% |
| Mixed-corpus nDCG@10 | 94.68% | 95.44% |
| Citation cohort nDCG@10 (3 queries) | 90.34% | 93.01% |

Each 37-query latency sample used 11–23 tokens; indexed short passages used
25–44 tokens. Peak RSS covers complete process including the near-ceiling
batch, and is not minimum model memory, hosting guarantee, or measured
ARM64 behavior. Shared-host latency varies. The 8-bit graph is 74.84% smaller
and the observed process peak RSS 49.11% lower; throughput 2.57x here.

Matched vector cosine (8-bit vs float) averaged 0.99655 across 34 passage
vectors and 0.99685 across 37 query vectors. Minimum cosine was 0.99423.
Top-1 rank agreement was 103/105 retrieval rankings (98.10%), mean top-five
overlap 91.62%. Both had exactly zero maximum absolute difference when
repeating one fixed query in the same runtime. Real tokenizer/embedding tests
passed 3/3, including exact 384-token acceptance and over-limit rejection,
plus 11/11 existing chunker tests. A long synthetic bilingual source emitted
9 children, maximum 361 exact model tokens with all framing included.

Notable model failures in both variants: Hindi cheque-notice query returned
an English privacy passage at #1 (true result #2); English tenant-eviction
query placed the matching Hindi passage at #14 (8-bit) / #15 (float).
These are cross-language shortcomings, not quantization-specific failures.
Synthetic results do not justify claims about Indian case law retrieval,
real OCR, or citation correctness. Keep lexical and exact-citation matching
and separately evaluate bilingual real public legal cases/sections with
human-verified relevance and provenance. No hosted performance or production
database integration is implied by this proof.

## Reproduce metrics

```bash
npm --prefix apps/api run build
node apps/api/scripts/benchmark-e5.mjs --assets "$ASSETS" --variant int8 --output /tmp/e5-int8.json --threads 4 --batch 8
node apps/api/scripts/benchmark-e5.mjs --assets "$ASSETS" --variant fp32 --output /tmp/e5-fp32.json --threads 4 --batch 8
node apps/api/scripts/compare-e5.mjs --int8 /tmp/e5-int8.json --fp32 /tmp/e5-fp32.json --output /tmp/e5-comparison.json
```

Benchmark output paths must be fresh. Outputs include raw per-query gold
ranks and vectors for this synthetic benchmark only, so they can be inspected
and rescored. Never run this reporting step against client documents.
