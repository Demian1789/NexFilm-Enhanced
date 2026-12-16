---
license: apache-2.0
pipeline_tag: image-segmentation
tags:
  - onnx
  - semantic-segmentation
  - ade20k
  - pp-mobileseg
  - paddleseg
---

# PP-MobileSeg-Base (ADE20K) — ONNX FP32

ONNX (FP32, opset 17) export of **PP-MobileSeg-Base** trained on ADE20K (150 classes), originally developed and released by [PaddlePaddle/PaddleSeg](https://github.com/PaddlePaddle/PaddleSeg) under the **Apache License 2.0**.

## Upstream Source & Attribution

- **Upstream repository**: <https://github.com/PaddlePaddle/PaddleSeg>
- **Pinned commit**: `3c4db66de1d9d59d0628ed87590b6308a2f4aa2a` (`release/2.10`)
- **Config**: `configs/pp_mobileseg/pp_mobileseg_base_ade20k_512x512_80k.yml`
- **Upstream weights**: `pp_mobileseg_base/model.pdparams` (`24,052,927` bytes, SHA-256 `e005358dcb4f41b7068411cfe9799f5e93fbea09f581db10d9fb8bda37edb886`)

## Conversion Notice (Apache-2.0)

This repository distributes a format-converted ONNX export without modifying the trained model parameters:

- Exported to Paddle inference format with `--output_op none` (raw class logits, `upsample: intepolate`, VIM/argmax disabled) and converted to ONNX opset 17 using `paddlepaddle==2.6.2`, `paddle2onnx==1.3.1`, `onnx==1.16.2`, and `onnxruntime==1.22.0`.
- Numerical parity verified against PaddlePaddle dygraph on deterministic random input (`maxAbsDiff = 3.6e-5`, argmax class agreement `100%`).

## File & Checksum

| File | Precision | Size (bytes) | SHA-256 |
|---|---:|---:|---|
| `pp-mobileseg-base.onnx` | FP32 | `24139151` | `7ce5e6dd5ca4496bab5b995dc14b6c5218d48f75c0abbb5c90093473614c033f` |

## Input / Output Specification

- **Input**: `float32`, NCHW `[1, 3, 512, 512]`, RGB in `[0, 1]`, ImageNet normalized (`mean = [0.485, 0.456, 0.406]`, `std = [0.229, 0.224, 0.225]`).
- **Output**: `float32`, NCHW `[1, 150, 512, 512]` raw logits (ADE20K 150-class order; e.g., `sky = 2`).

## License

- The model code and weights are redistributed under the **Apache License 2.0** (see `LICENSE`), matching the upstream PaddleSeg license.
- Note: The upstream model was trained on the **ADE20K** dataset; the ADE20K dataset itself is governed by its own upstream terms of use.