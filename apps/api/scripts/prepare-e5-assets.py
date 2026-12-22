#!/usr/bin/env python3
"""Offline, reproducible 8-bit conversion of the pinned MIT E5-small ONNX.
Provision the verified publisher files first; no data or network is used here.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
from time import perf_counter

MODEL_REPO = "intfloat/multilingual-e5-small"
REVISION = "614241f622f53c4eeff9890bdc4f31cfecc418b3"
FP32_SHA = "ca456c06b3a9505ddfd9131408916dd79290368331e7d76bb621f1cba6bc8665"
TOKENIZER_SHA = "0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39"
QUANT_ID = "onnxruntime-1.31.1-dynamic-u8u8-per-channel"
EXPECTED_QUANT_SHA = "c9391bd927dbf1aadedde96db8ad660034be110d04de4eb4ee6ec323d5dab618"


def digest(path):
    with Path(path).open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--assets-dir", required=True, type=Path)
    args = parser.parse_args()
    import onnx
    import onnxruntime
    import numpy
    from onnxruntime.quantization import QuantType, quantize_dynamic

    expected = ("1.19.1", "1.31.1", "2.2.6")
    actual = (onnx.__version__, onnxruntime.__version__, numpy.__version__)
    if actual != expected:
        raise RuntimeError("Install the documented exact ONNX quantizer versions.")
    if os.environ.get("PYTHONHASHSEED") != "0":
        raise RuntimeError("Set PYTHONHASHSEED=0 for deterministic provisioning.")

    directory = args.assets_dir.resolve(strict=True)
    fp32 = directory / "model-fp32.onnx"
    tokenizer = directory / "tokenizer.json"
    if digest(fp32) != FP32_SHA or digest(tokenizer) != TOKENIZER_SHA:
        raise RuntimeError("Pinned publisher assets failed integrity checks.")
    out = directory / "model-uint8.onnx"
    temporary = directory / "model-uint8.onnx.part"
    manifest = directory / "quantization-manifest.json"
    if out.exists() or temporary.exists() or manifest.exists():
        raise FileExistsError("Use a fresh assets directory to avoid overwriting vetted assets.")
    started = perf_counter()
    # Full 8-bit U8U8 permits CPU execution without signed saturation on
    # AVX2. Per-channel dynamic weight quantization; no calibration corpus.
    quantize_dynamic(
        model_input=fp32,
        model_output=temporary,
        op_types_to_quantize=["MatMul", "Gather"],
        per_channel=True,
        reduce_range=False,
        weight_type=QuantType.QUInt8,
        use_external_data_format=False,
        extra_options={"MatMulConstBOnly": True, "WeightSymmetric": False},
    )
    converted = onnx.load(temporary, load_external_data=False)
    integer_matmuls = sum(n.op_type == "MatMulInteger" for n in converted.graph.node)
    quantized_weights = sum(t.data_type in (onnx.TensorProto.UINT8, onnx.TensorProto.INT8)
                            for t in converted.graph.initializer)
    if not integer_matmuls or not quantized_weights:
        raise RuntimeError("Expected quantized operators and stored integer weights.")
    if any(t.data_location == onnx.TensorProto.EXTERNAL for t in converted.graph.initializer):
        raise RuntimeError("Unexpected external graph tensor data.")
    onnx.checker.check_model(temporary)
    if digest(temporary) != EXPECTED_QUANT_SHA:
        raise RuntimeError("Converted graph does not match the vetted artifact digest; do not index it.")
    temporary.rename(out)
    report = {
        "modelId": MODEL_REPO, "revision": REVISION,
        "quantization": QUANT_ID,
        "sourceFp32Sha256": FP32_SHA, "tokenizerSha256": TOKENIZER_SHA,
        "artifactSha256": digest(out), "artifactBytes": out.stat().st_size,
        "runtimeVersions": {"onnx": actual[0], "onnxruntime": actual[1], "numpy": actual[2]},
        "quantizedOperators": ["MatMul", "Gather"],
        "perChannel": True, "reduceRange": False, "weightType": "QUInt8",
        "matMulIntegerNodes": integer_matmuls, "integerWeightTensors": quantized_weights,
        "conversionSeconds": round(perf_counter() - started, 3),
    }
    manifest.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
