# NexFilm Enhanced offline AI

The Enhanced Windows x64 installer bundles the Python 3.13 embedded runtime, ONNX Runtime, model graphs, weights and license files in this directory. The Tauri process starts a local worker on first use and communicates over standard input and standard output. Inference reads only the bundled model files and the current developed RGB preview supplied by the app. Worker startup and inference require no network connection or system Python installation.

| Model | Purpose |
| --- | --- |
| SAM 2.1 Hiera Tiny | Object points, negative points and boxes, with an image embedding cache |
| Florence-2-base-ft, INT8 ONNX | Main subject, human instances, and text-grounded parts |
| PP-MobileSeg Base, ADE20K | Pixel classifications for landscape and manmade scene elements |
| BiSeNet ResNet18, CelebAMask-HQ | Person face skin, hair, brows, lips, mouth and eye regions |
| Depth Anything V2 Small | Relative depth with near objects assigned higher values |

Sclera, iris, teeth and beard depend on text grounding and the predicted face regions. They can miss a small or occluded feature. Body skin and clothes use text-grounded proposals constrained to the selected person's mask. The person index is assigned by left-to-right bounding-box center order. Depth represents normalized relative closeness within the current image.

Model source revisions, SHA-256 checksums and runtime package versions are recorded in `manifest.json`. The model-license files in `models/` and the Python package notices in `python/` accompany the executable weights. For local staging, run `scripts/prepare-offline-ai.ps1` from the source checkout with an x64 Python 3.13 toolchain. Use `-VerifyOnly` to verify an existing bundle without a network request.

The CPU smoke test used an application-developed positive TIFF exported from the supplied `DSC_1030.NEF`. It exercised a SAM box, positive and negative refinement, a point prompt with ranked alternatives, subject selection, distinct sky/mountain/building masks, and relative depth plus a depth-range gate.

Depth selection uses an embedded Google GDepth map from a tracked JPEG when valid. Inline and extended XMP, 8-bit and 16-bit depth samples, and both linear and inverse range encodings are supported. A device mask is returned in native JPEG source coordinates. Other files and invalid metadata use the Depth Anything V2 Small model.

Run the synthetic source-depth smoke check with `assets/ai-runtime/python/python.exe -I -B scripts/verify-embedded-depth.py`. It verifies a linear inline map, a 16-bit inverse map in reordered extended XMP chunks, and model fallback if the extended XMP offsets are malformed.
