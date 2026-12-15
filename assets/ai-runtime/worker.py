"""Local, CPU-only image inference worker. Each stdin request has one stdout response."""

import base64
import hashlib
import io
import json
import math
import os
from pathlib import Path
import re
import sys
from xml.etree import ElementTree

import numpy as np
import onnxruntime as ort
from PIL import Image, ImageDraw

MODEL_DIR = Path(sys.argv[1])
SESSIONS = {}
IMAGE_CACHE = {}
IMAGE_KEY = None
SAM = "SAM 2.1 Hiera Tiny"
DEPTH = "Depth Anything V2 Small"
FLORENCE = "Florence-2-base-ft"
SCENE = "PP-MobileSeg Base (ADE20K)"
SCENE_FILE = "pp-mobileseg-base.onnx"
FACE = "BiSeNet ResNet18 (CelebAMask-HQ)"
FACE_FILE = "face-parsing.onnx"
MEAN = np.array([0.485, 0.456, 0.406], dtype=np.float32)
STD = np.array([0.229, 0.224, 0.225], dtype=np.float32)
SAM_FILES = ["sam-encoder.onnx", "sam-decoder.onnx"]
DEPTH_FILE = "depth-v2-small.onnx"
DEPTH_FILES = [DEPTH_FILE, "model.onnx_data"]
FLORENCE_FILES = [
    f"florence/{name}_quantized.onnx"
    for name in ("vision_encoder", "embed_tokens", "encoder_model", "decoder_model")
]
LOC = re.compile(r"<loc_(\d{1,3})>")
BOX = re.compile(r"([^<>]*?)(<loc_\d{1,3}>(?:<loc_\d{1,3}>){3})")
PILLOW_MAX_PIXELS = 16_000_000
Image.MAX_IMAGE_PIXELS = PILLOW_MAX_PIXELS


def available(names):
    return all((MODEL_DIR / name).is_file() for name in names)


def session(name):
    if name not in SESSIONS:
        options = ort.SessionOptions()
        options.intra_op_num_threads = min(8, os.cpu_count() or 1)
        options.log_severity_level = 3
        SESSIONS[name] = ort.InferenceSession(
            str(MODEL_DIR / name), options, providers=["CPUExecutionProvider"]
        )
    return SESSIONS[name]


def pixels(image, size, resample):
    resized = image.resize(size, resample)
    rgb = np.asarray(resized, dtype=np.float32) / 255
    return ((rgb - MEAN) / STD).transpose(2, 0, 1)[None].copy()


def get_image(data_url):
    global IMAGE_KEY
    if not isinstance(data_url, str) or len(data_url) > 20_000_000:
        raise ValueError("Invalid AI preview")
    header, separator, encoded = data_url.partition(",")
    if not separator or header not in ("data:image/jpeg;base64", "data:image/png;base64", "data:image/webp;base64"):
        raise ValueError("Expected a PNG, JPEG or WebP preview")
    raw = base64.b64decode(encoded, validate=True)
    key = hashlib.sha256(raw).digest()
    if key != IMAGE_KEY:
        with Image.open(io.BytesIO(raw), formats=["JPEG", "PNG", "WEBP"]) as original:
            if original.width * original.height > PILLOW_MAX_PIXELS:
                raise ValueError("AI preview has too many pixels")
            image = original.convert("RGB")
        image.thumbnail((1536, 1536), Image.Resampling.LANCZOS)
        IMAGE_KEY = key
        IMAGE_CACHE.clear()
        IMAGE_CACHE["image"] = image
    return IMAGE_CACHE["image"]


def coordinate(value):
    if type(value) not in (int, float) or not math.isfinite(value) or not 0 <= value <= 1:
        raise ValueError("AI coordinates must be normalized to [0,1]")
    return value


def sam_predict(image, box=None, positive=None, negative=None):
    points = []
    labels = []
    if box is not None:
        x0, y0, x1, y1 = map(coordinate, box)
        if x0 == x1 or y0 == y1:
            raise ValueError("AI box needs an area")
        points.extend([(min(x0, x1), min(y0, y1)), (max(x0, x1), max(y0, y1))])
        labels.extend([2, 3])
    for label, prompts in ((1, positive), (0, negative)):
        if prompts is None:
            continue
        if not isinstance(prompts, list) or len(prompts) > 96:
            raise ValueError("Too many AI points")
        for x, y in prompts:
            points.append((coordinate(x), coordinate(y)))
            labels.append(label)
    if 1 not in labels and box is None:
        raise ValueError("Add an object point or draw a box first")
    if "sam" not in IMAGE_CACHE:
        IMAGE_CACHE["sam"] = session(SAM_FILES[0]).run(
            None, {"image": pixels(image, (1024, 1024), Image.Resampling.BILINEAR)}
        )
    embedding, high_res_0, high_res_1 = IMAGE_CACHE["sam"]
    logits, scores = session(SAM_FILES[1]).run(None, {
        "image_embed": embedding,
        "high_res_0": high_res_0,
        "high_res_1": high_res_1,
        "point_coords": np.array([points], dtype=np.float32) * 1024,
        "point_labels": np.array([labels], dtype=np.int64),
    })
    order = [0] if box is not None or len(labels) > 1 else list(np.argsort(-scores[0, 1:]) + 1)
    for index in order:
        upscaled = Image.fromarray(logits[0, index]).resize(image.size, Image.Resampling.BILINEAR)
        yield np.where(np.asarray(upscaled) > 0, 255, 0).astype(np.uint8)


def depth_predict(image, request):
    if "depth" not in IMAGE_CACHE:
        depth = session(DEPTH_FILE)
        dimensions = depth.get_inputs()[0].shape[-2:]
        width, height = image.size
        if all(isinstance(dimension, int) for dimension in dimensions):
            height, width = dimensions
        else:
            scale = 518 / min(width, height)
            scale = min(scale, 756 / max(width, height))
            width, height = max(14, round(width * scale / 14) * 14), max(14, round(height * scale / 14) * 14)
        values = depth.run(None, {depth.get_inputs()[0].name: pixels(
            image, (width, height), Image.Resampling.BICUBIC
        )})[0].squeeze()
        values = np.asarray(Image.fromarray(values).resize(image.size, Image.Resampling.BILINEAR))
        near, far = float(values.max()), float(values.min())
        relative = (values - far) / (near - far) if near > far else np.zeros_like(values)
        IMAGE_CACHE["depth"] = relative.clip(0, 1)
    return depth_range(IMAGE_CACHE["depth"], request)


def depth_range(relative, request):
    if "near" in request or "far" in request:
        low = coordinate(request.get("far", 0))
        high = coordinate(request.get("near", 1))
        if high < low:
            raise ValueError("Invalid relative depth range")
        relative = (relative >= low) & (relative <= high)
    return np.asarray(relative * 255, dtype=np.uint8)


GDEPTH = "{http://ns.google.com/photos/1.0/depthmap/}"
EXTENDED_XMP = "{http://ns.adobe.com/xmp/note/}HasExtendedXMP"
XMP_HEADER = b"http://ns.adobe.com/xap/1.0/\0"
XMP_EXTENSION = b"http://ns.adobe.com/xmp/extension/\0"
MAX_XMP = 16 * 1024 * 1024


def jpeg_xmp(path):
    primary = []
    extended = []
    size = None
    with Path(path).open("rb") as stream:
        if stream.read(2) != b"\xff\xd8":
            return primary, extended, size
        while stream.tell() < MAX_XMP + 1024 * 1024:
            if stream.read(1) != b"\xff":
                break
            marker = stream.read(1)
            while marker == b"\xff":
                marker = stream.read(1)
            if not marker or marker in (b"\xda", b"\xd9"):
                break
            length = int.from_bytes(stream.read(2), "big") - 2
            if length < 0:
                break
            payload = stream.read(length)
            if len(payload) != length:
                break
            if marker == b"\xe1":
                if payload.startswith(XMP_HEADER):
                    primary.append(payload[len(XMP_HEADER):])
                elif payload.startswith(XMP_EXTENSION):
                    extended.append(payload[len(XMP_EXTENSION):])
            elif marker[0] in (0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7,
                               0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf) and len(payload) >= 6:
                size = (int.from_bytes(payload[3:5], "big"), int.from_bytes(payload[1:3], "big"))
    return primary, extended, size


def xmp_properties(packet):
    if b"<!DOCTYPE" in packet.upper():
        raise ValueError("Unsupported XMP document type")
    root = ElementTree.fromstring(packet.strip(b"\0 \r\n\t"))
    properties = {}
    for element in root.iter():
        if element.tag.startswith((GDEPTH, EXTENDED_XMP)) and element.text:
            properties[element.tag] = element.text
        properties.update({key: value for key, value in element.attrib.items()
                           if key.startswith((GDEPTH, EXTENDED_XMP))})
    return properties


def join_extended_xmp(parts, guid):
    if not re.fullmatch("[A-Fa-f0-9]{32}", guid):
        raise ValueError("Invalid extended XMP identifier")
    guid = guid.upper().encode("ascii")
    sections = []
    length = None
    for part in parts:
        if len(part) < 40 or part[:32].upper() != guid:
            continue
        total = int.from_bytes(part[32:36], "big")
        if not 0 < total <= MAX_XMP or (length is not None and length != total):
            raise ValueError("Invalid extended XMP size")
        length = total
        sections.append((int.from_bytes(part[36:40], "big"), part[40:]))
    packet = bytearray()
    for offset, data in sorted(sections):
        if offset != len(packet) or offset + len(data) > length:
            raise ValueError("Invalid extended XMP chunk offset")
        packet.extend(data)
    if length != len(packet) or hashlib.md5(packet, usedforsecurity=False).hexdigest().upper().encode("ascii") != guid:
        raise ValueError("Incomplete or mismatched extended XMP")
    return bytes(packet)


def embedded_depth(path):
    if not path:
        return None
    try:
        packets, parts, size = jpeg_xmp(path)
        if not size or not min(size):
            return None
        properties = {}
        for packet in packets:
            properties.update(xmp_properties(packet))
        guid = properties.get(EXTENDED_XMP)
        if guid and GDEPTH + "Data" not in properties:
            properties.update(xmp_properties(join_extended_xmp(parts, guid)))
        data = properties.get(GDEPTH + "Data")
        if not data:
            return None
        kind, mime, near, far = (properties[GDEPTH + key] for key in ("Format", "Mime", "Near", "Far"))
        near, far = float(near), float(far)
        if kind not in ("RangeLinear", "RangeInverse") or not math.isfinite(near) or not math.isfinite(far):
            return None
        if not 0 <= near < far or (near == 0 and kind == "RangeInverse"):
            return None
        fmt = {"image/jpeg": "JPEG", "image/png": "PNG"}.get(mime)
        if fmt is None:
            return None
        xmp_size = [properties.get(GDEPTH + key) for key in ("ImageWidth", "ImageHeight")]
        if all(xmp_size) and tuple(map(int, xmp_size)) != size:
            return None
        raw = base64.b64decode("".join(data.split()), validate=True)
        with Image.open(io.BytesIO(raw), formats=[fmt]) as decoded:
            if decoded.width * decoded.height > PILLOW_MAX_PIXELS:
                return None
            if decoded.mode in ("I", "I;16", "I;16B", "I;16L"):
                values = np.asarray(decoded, dtype=np.float32) / 65535
            elif decoded.mode in ("L", "RGB", "RGBA"):
                values = np.asarray(decoded.convert("L"), dtype=np.float32) / 255
            else:
                return None
        # The mask editor uses the unrotated JPEG pixel space from the native decoder.
        scale = min(1, 1536 / max(size))
        target_size = tuple(max(1, round(edge * scale)) for edge in size)
        values = np.asarray(Image.fromarray(values).resize(target_size, Image.Resampling.BILINEAR))
        if kind == "RangeLinear":
            relative = 1 - values
        else:
            relative = far * values / (near + (far - near) * values)
        return relative.clip(0, 1)
    except (OSError, KeyError, TypeError, ValueError, ElementTree.ParseError, Image.DecompressionBombError):
        return None


def model_call(model, inputs):
    output = model.get_outputs()[0].name
    return model.run([output], {entry.name: inputs[entry.name] for entry in model.get_inputs()})[0]


def generate(image, task, region=None):
    from tokenizers import Tokenizer

    if "florence_tokens" not in SESSIONS:
        SESSIONS["florence_tokens"] = Tokenizer.from_file(str(MODEL_DIR / "florence/tokenizer.json"))
    tokenizer = SESSIONS["florence_tokens"]
    vision, embedding, encoder, decoder = [session(name) for name in FLORENCE_FILES]
    image_key = ("florence_image", region)
    if image_key not in IMAGE_CACHE:
        IMAGE_CACHE[image_key] = model_call(vision, {
            "pixel_values": pixels(image, (768, 768), Image.Resampling.BICUBIC)
        })
    task_key = (task, region)
    if task_key not in IMAGE_CACHE:
        prompt_ids = np.array([tokenizer.encode(task).ids], dtype=np.int64)
        text = model_call(embedding, {"input_ids": prompt_ids})
        inputs = np.concatenate((IMAGE_CACHE[image_key], text), axis=1)
        attention = np.ones(inputs.shape[:2], dtype=np.int64)
        hidden = model_call(encoder, {"inputs_embeds": inputs, "attention_mask": attention})
        ids = [2]
        for _ in range(128 if "with mask" in task else 96):
            input_ids = np.array([ids], dtype=np.int64)
            logits = model_call(decoder, {
                "input_ids": input_ids,
                "inputs_embeds": model_call(embedding, {"input_ids": input_ids}),
                "encoder_attention_mask": attention,
                "encoder_hidden_states": hidden,
            })
            token = int(logits[0, -1].argmax())
            if token == 2:
                break
            ids.append(token)
        IMAGE_CACHE[task_key] = tokenizer.decode(ids[1:], skip_special_tokens=False).replace("<s>", "").strip()
    return IMAGE_CACHE[task_key]


def ground(image, task, region=None):
    boxes = []
    category = ""
    for label, locations in BOX.findall(generate(image, task, region)):
        category = label.strip() or category
        coords = [(int(loc) + .5) / 1000 for loc in LOC.findall(locations)]
        if coords[0] < coords[2] and coords[1] < coords[3]:
            boxes.append((category, coords))
    return boxes[:24]


# ADE20K labels are disjoint at the pixel level. Group related trained classes for these tools.
SCENE_CLASSES = {
    "sky": (2,),
    "mountain": (16, 68),
    "vegetation": (4, 9, 17, 29, 66, 72),
    "water": (21, 26, 60, 109, 113, 128),
    "building": (1, 25, 48, 79, 84),
    "manmade": (0, 1, 6, 8, 11, 14, 20, 25, 32, 38, 42, 43, 48, 51, 53, 54, 59, 61,
                76, 79, 80, 83, 84, 86, 87, 88, 90, 93, 102, 103, 104, 106, 109, 114, 116,
                121, 122, 127, 132, 136, 140),
    "natural ground": (13, 34, 46, 91, 94),
}
PARTS = {
    "face skin": "facial skin",
    "body skin": "exposed skin on the arms, legs or torso",
    "hair": "hair on the head",
    "brows": "eyebrows",
    "sclera": "white parts of the eyes",
    "iris": "irises of the eyes",
    "lips": "lips",
    "teeth": "visible teeth",
    "beard": "facial hair or beard",
    "clothes": "clothing on the body",
}
FACE_CLASSES = {"face skin": (1, 7, 8, 10), "hair": (17,), "brows": (2, 3), "lips": (12, 13)}
DETECT = "Locate the objects with category name in the image."


def scene_classes(image):
    if "scene_classes" not in IMAGE_CACHE:
        model = session(SCENE_FILE)
        tensor = pixels(image, (512, 512), Image.Resampling.BILINEAR)
        logits = model_call(model, {model.get_inputs()[0].name: tensor})[0]
        classes = np.argmax(logits, axis=0).astype(np.uint8)
        IMAGE_CACHE["scene_classes"] = np.asarray(
            Image.fromarray(classes).resize(image.size, Image.Resampling.NEAREST)
        )
    return IMAGE_CACHE["scene_classes"]


def region_pixels(image, box, margin=0):
    x0, y0, x1, y1 = box
    mx, my = (x1 - x0) * margin, (y1 - y0) * margin
    w, h = image.size
    return (max(0, int((x0 - mx) * w)), max(0, int((y0 - my) * h)),
            min(w, math.ceil((x1 + mx) * w)), min(h, math.ceil((y1 + my) * h)))


def mask_in_region(image, region, mask):
    canvas = Image.new("L", image.size)
    canvas.paste(Image.fromarray(mask), region[:2])
    return np.asarray(canvas)


def polygon_mask(image, description, region=None):
    output = generate(image, f"Locate {description} in the image with mask", region)
    canvas = Image.new("L", image.size)
    draw = ImageDraw.Draw(canvas)
    for group in re.split(r"</?poly>|<sep>", output):
        raw = list(map(int, LOC.findall(group)))
        coords = list(dict.fromkeys(zip(raw[::2], raw[1::2])))
        if len(coords) < 3:
            continue
        x, y = zip(*coords)
        if max(x) - min(x) > 985 and max(y) - min(y) > 985:
            continue
        draw.polygon([(u * image.width / 1000, v * image.height / 1000) for u, v in coords], fill=255)
    return np.asarray(canvas)


def people_boxes(image):
    words = {"adult", "boy", "child", "girl", "human", "man", "men", "people", "person", "woman", "women"}
    boxes = []
    for label, box in ground(image, DETECT):
        tokens = set(re.findall(r"[a-z]+", label.lower()))
        if words.intersection(tokens) and not tokens.intersection({"face", "head", "hand", "arm", "leg"}):
            boxes.append(box)
    if available([SCENE_FILE]):
        people = scene_classes(image) == 12
        if not boxes and people.any():
            boxes = [box for _, box in ground(image, "Locate the phrases in the caption: people")]
        if people.any():
            kept = []
            for box in boxes:
                x0, y0, x1, y1 = region_pixels(image, box)
                if people[y0:y1, x0:x1].mean() >= .05:
                    kept.append(box)
            boxes = kept
    return sorted(boxes, key=lambda box: ((box[0] + box[2]) / 2, (box[1] + box[3]) / 2))


def face_categories(image, person_region):
    cache_key = ("face", person_region)
    if cache_key not in IMAGE_CACHE:
        person = image.crop(person_region)
        boxes = ground(person, "Locate the phrases in the caption: the face", person_region)
        if not boxes:
            raise ValueError("The local model found no face for this person")
        _, box = max(boxes, key=lambda candidate: (candidate[1][2] - candidate[1][0])
                     * (candidate[1][3] - candidate[1][1]))
        x0, y0, x1, y1 = region_pixels(person, box, margin=.5)
        face_region = (person_region[0] + x0, person_region[1] + y0,
                       person_region[0] + x1, person_region[1] + y1)
        face = image.crop(face_region)
        model = session(FACE_FILE)
        tensor = pixels(face, (512, 512), Image.Resampling.BILINEAR)
        logits = model_call(model, {model.get_inputs()[0].name: tensor})[0]
        classes = np.argmax(logits, axis=0).astype(np.uint8)
        classes = np.asarray(Image.fromarray(classes).resize(face.size, Image.Resampling.NEAREST))
        IMAGE_CACHE[cache_key] = (face_region, classes)
    return IMAGE_CACHE[cache_key]


def semantic_predict(image, request):
    label = str(request.get("label", "")).lower().replace("_", " ").replace("-", " ")
    if label in SCENE_CLASSES and available([SCENE_FILE]):
        ids = SCENE_CLASSES[label]
        mask = np.where(np.isin(scene_classes(image), ids), 255, 0).astype(np.uint8)
        if not mask.any():
            raise ValueError(f"The local model found no {label}")
        return SCENE, [(label, mask)]
    if label in SCENE_CLASSES:
        descriptions = {"manmade": "manmade objects and structures", "natural ground": "soil, sand or rock"}
        mask = polygon_mask(image, descriptions.get(label, label))
        if not mask.any():
            raise ValueError(f"The local model found no {label}")
        return FLORENCE, [(label, mask)]
    if label in ("subject", "background"):
        boxes = ground(image, DETECT)
        if not boxes:
            raise ValueError("The local model found no subject")
        _, box = max(boxes, key=lambda item: (item[1][2] - item[1][0]) * (item[1][3] - item[1][1]))
        mask = next(sam_predict(image, box=box))
        return FLORENCE + " + " + SAM, [(label, 255 - mask if label == "background" else mask)]
    if label not in PARTS and label not in ("person", "people"):
        raise ValueError("Unknown AI selection category")
    boxes = people_boxes(image)
    if not boxes:
        raise ValueError("The local model found no people")
    if label in ("person", "people"):
        results = [(f"person {index}", next(sam_predict(image, box=box))) for index, box in enumerate(boxes, 1)]
        return FLORENCE + " + " + SAM, [(name, mask) for name, mask in results if mask.any()]
    index = request.get("person", 1)
    if type(index) is not int or not 1 <= index <= len(boxes):
        raise ValueError("The selected person is unavailable")
    box = boxes[index - 1]
    region = region_pixels(image, box, margin=.1)
    model = FLORENCE + " + " + SAM
    if (label in FACE_CLASSES or label in ("sclera", "iris", "teeth", "beard")) and available([FACE_FILE]):
        region, classes = face_categories(image, region)
        face = image.crop(region)
        model += " + " + FACE
        if label in FACE_CLASSES:
            mask = np.isin(classes, FACE_CLASSES[label])
        elif label in ("sclera", "iris"):
            eyes = np.isin(classes, (4, 5))
            iris = (polygon_mask(face, PARTS["iris"], region) > 0) & eyes
            if not iris.any():
                luminance = np.asarray(face.convert("L"))
                for eye in (4, 5):
                    inside = classes == eye
                    row, col = np.nonzero(inside)
                    if row.size < 12:
                        continue
                    values = luminance[inside]
                    cutoff = np.percentile(values, 35)
                    if np.percentile(values, 80) - cutoff >= 12:
                        middle = (col.max() + col.min()) / 2
                        center = abs(np.arange(classes.shape[1]) - middle) <= (col.max() - col.min()) * .32
                        iris |= inside & center & (luminance <= cutoff)
            mask = iris if label == "iris" else eyes & ~iris
        elif label == "teeth":
            rgb = np.asarray(face, dtype=np.float32)
            bright = (rgb.min(axis=2) >= 95) & (rgb.max(axis=2) - rgb.min(axis=2) <= 65)
            mask = (classes == 11) & bright & (polygon_mask(face, PARTS[label], region) > 0)
        else:
            face_skin = classes == 1
            lip_rows = np.nonzero(np.isin(classes, FACE_CLASSES["lips"]))[0]
            first_row = int(lip_rows.min()) if lip_rows.size else classes.shape[0]
            rows = np.arange(classes.shape[0])[:, None] >= first_row
            mask = face_skin & rows & (polygon_mask(face, PARTS[label], region) > 0)
        mask = np.where(mask, 255, 0).astype(np.uint8)
    else:
        mask = polygon_mask(image.crop(region), PARTS[label], region)
    mask = np.minimum(mask_in_region(image, region, mask), next(sam_predict(image, box=box)))
    if not mask.any():
        raise ValueError(f"The local model found no {label} for person {index}")
    return model, [(label, mask)]


def response(model, results):
    masks = []
    for label, mask in results:
        buffer = io.BytesIO()
        Image.fromarray(mask).save(buffer, format="PNG")
        png = "data:image/png;base64," + base64.b64encode(buffer.getvalue()).decode("ascii")
        masks.append({"label": label, "png": png})
    return {"model": model, "provider": "CPUExecutionProvider", "masks": masks}


def run(message):
    request = message["request"]
    kind = request.get("kind")
    if kind == "status":
        has_sam = available(SAM_FILES)
        return {"object": has_sam, "semantic": has_sam and available(FLORENCE_FILES + ["florence/tokenizer.json"]),
                "depth": available(DEPTH_FILES)}
    if kind == "depth":
        relative = embedded_depth(message.get("sourcePath"))
        if relative is not None:
            result = response("Embedded Google GDepth", [("device depth", depth_range(relative, request))])
            result["provider"] = "source metadata"
            result["masks"][0]["sourceSpace"] = True
            return result
    image = get_image(message.get("image"))
    if kind == "object":
        candidates = sam_predict(image, request.get("box"), request.get("positive"), request.get("negative"))
        return response(SAM, [("object", candidate) for candidate in candidates])
    if kind == "depth":
        return response(DEPTH, [("relative depth", depth_predict(image, request))])
    if kind == "semantic":
        model, masks = semantic_predict(image, request)
        return response(model, masks)
    raise ValueError("Unknown offline AI request")


if __name__ == "__main__":
    for line in sys.stdin:
        try:
            result = run(json.loads(line))
        except Exception as error:
            result = {"error": str(error)}
        print(json.dumps(result, ensure_ascii=True, separators=(",", ":")), flush=True)
