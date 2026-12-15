import base64
import hashlib
import io
import json
import struct
import subprocess
from pathlib import Path
import numpy as np
from PIL import Image

repo = Path(__file__).resolve().parent.parent
root = repo / "assets/ai-runtime"
output = repo / "target/embedded-depth-smoke"
output.mkdir(parents=True, exist_ok=True)
xmp = b"http://ns.adobe.com/xap/1.0/\x00"
extended = b"http://ns.adobe.com/xmp/extension/\x00"
def jpeg_segment(value):
    return b"\xff\xe1" + struct.pack(">H", len(value)+2) + value

def packet(attributes):
    return ('<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" '
            'xmlns:d="http://ns.google.com/photos/1.0/depthmap/" '
            'xmlns:n="http://ns.adobe.com/xmp/note/">'
            f'<rdf:Description {attributes}/></rdf:RDF>').encode()

def image_bytes(image, fmt):
    buffer = io.BytesIO()
    image.save(buffer, fmt)
    return buffer.getvalue()

def source_jpg(name, segments):
    photo = image_bytes(Image.new("RGB", (4, 2), (40, 110, 150)), "JPEG")
    path = output / name
    path.write_bytes(photo[:2] + b"".join(map(jpeg_segment, segments)) + photo[2:])
    return path

depth8 = Image.fromarray(np.tile(np.array([0,85,170,255], dtype=np.uint8), (2,1)))
depth16 = Image.fromarray(np.tile(np.array([65535,32768,16384,0], dtype=np.uint16), (2,1)))
def data_field(image):
    return 'd:Data="' + base64.b64encode(image_bytes(image,"PNG")).decode() + '"'

attrs = 'd:Near="1" d:Far="5" d:Mime="image/png" d:ImageWidth="4" d:ImageHeight="2"'
inline = source_jpg("depth-inline.jpg", [xmp + packet(attrs + ' d:Format="RangeLinear" ' + data_field(depth8))])
extension = packet(data_field(depth16))
digest = hashlib.md5(extension).hexdigest().upper().encode()
tag = xmp + packet(attrs + ' d:Format="RangeInverse" n:HasExtendedXMP="' + digest.decode() + '"')
def chunk(offset, data):
    return extended + digest + struct.pack(">II",len(extension),offset) + data
split = len(extension) // 2
extra = source_jpg("depth-extended.jpg", [tag, chunk(split,extension[split:]), chunk(0,extension[:split])])
broken = source_jpg("depth-extended-broken.jpg", [tag, chunk(split+1,extension[split:]), chunk(0,extension[:split])])
worker = subprocess.Popen([str(root/'python/python.exe'),"-I","-u","-B",str(root/'worker.py'),str(root/'models')], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
try:
    def run(path, request, preview=None):
        worker.stdin.write(json.dumps(dict(sourcePath=str(path),request={"kind":"depth",**request},image=preview))+"\n")
        worker.stdin.flush()
        result = json.loads(worker.stdout.readline())
        if "error" in result:
            return result, None
        array = np.array(Image.open(io.BytesIO(base64.b64decode(result["masks"][0]["png"].split(",")[1]))))
        return result, array
    for path, expected in [(inline, [255,169,84,0]),(extra,[255,212,159,0])]:
        result, array = run(path,{})
        assert result["model"] == "Embedded Google GDepth" and result["masks"][0]["sourceSpace"]
        assert array.shape == (2,4) and np.allclose(array[0],expected,atol=1), array
        result, array = run(path,{"far":.2,"near":.9})
        assert np.array_equal(array[0],[0,255,255,0]), array
        print(path.name, "source-aligned", flush=True)
    preview = "data:image/jpeg;base64," + base64.b64encode(broken.read_bytes()).decode("ascii")
    result, _ = run(broken, {}, preview)
    assert result["model"] == "Depth Anything V2 Small" and not result["masks"][0].get("sourceSpace"), result
    print(broken.name, "rejected malformed extended offsets and used offline depth", flush=True)
finally:
    worker.stdin.close()
    worker.wait(timeout=20)
