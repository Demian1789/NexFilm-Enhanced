"""Rebuild the bundled Windows x64 archive in an x64 MSVC developer prompt.
Requires Python 3.12+, Ninja and CMake. Dependency sources stay in target/.
"""
import hashlib
from pathlib import Path
import subprocess
import tarfile
from urllib.request import urlopen

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
WORK = ROOT / "target" / "hdr-deps"
PREFIX = WORK / "prefix"


def source(name, url, sha256):
    archive = WORK / (name + ".tar.gz")
    if not archive.exists():
        with urlopen(url) as response:
            archive.write_bytes(response.read())
    if hashlib.sha256(archive.read_bytes()).hexdigest() != sha256:
        raise ValueError(f"{name} source checksum mismatch")
    with tarfile.open(archive) as package:
        top = package.getmembers()[0].name.split("/")[0]
        package.extractall(WORK, filter="data")
    return WORK / top


def build(name, src, *options):
    build_dir = WORK / (name + "-build")
    subprocess.run(["cmake", "-S", src, "-B", build_dir, "-G", "Ninja",
                    "-DCMAKE_BUILD_TYPE=Release", "-DCMAKE_TRY_COMPILE_CONFIGURATION=Release",
                    f"-DCMAKE_INSTALL_PREFIX={PREFIX}", *options], check=True)
    subprocess.run(["cmake", "--build", build_dir, "--parallel", "6", "--target", "install"], check=True)


def archive_codec():
    obj = WORK / "encode.obj"
    subprocess.run(["cl", "/nologo", "/c", "/EHsc", "/MD", "/O2", "/std:c++17",
                    "/DLIBHEIF_STATIC_BUILD", f"/I{PREFIX / 'include'}", f"/Fo{obj}",
                    HERE / "encode.cpp"], check=True)
    subprocess.run(["lib", "/nologo", "/MACHINE:X64", f"/OUT:{HERE / 'nexfilm_hdr.lib'}",
                    obj, PREFIX / "lib/heif.lib", PREFIX / "lib/x265-static.lib"], check=True)


if __name__ == "__main__":
    WORK.mkdir(parents=True, exist_ok=True)
    x265 = source("x265", "https://bitbucket.org/multicoreware/x265_git/get/4.1.tar.gz",
                  "7d23cdcdbd510728202c0dfbf7c51eda26a395de2096c504c2b10d6035711102")
    heif = source("libheif", "https://codeload.github.com/strukturag/libheif/tar.gz/refs/tags/v1.21.2",
                  "79996de959d28ca82ef070c382304683f5cdaf04cbe2953a74587160a3710a36")
    build("x265", x265 / "source", "-DHIGH_BIT_DEPTH=ON", "-DENABLE_SHARED=OFF",
          "-DENABLE_CLI=OFF", "-DENABLE_ASSEMBLY=OFF", "-DSTATIC_LINK_CRT=OFF")
    # Upstream defines HAVE_VISIBILITY even for static MSVC builds.
    header = heif / "libheif/api/libheif/heif_library.h"
    header.write_text(header.read_text(encoding="utf-8").replace("#elif defined(HAVE_VISIBILITY)",
                                                "#elif !defined(_MSC_VER) && defined(HAVE_VISIBILITY)"), encoding="utf-8")
    build("heif", heif, f"-DX265_LIBRARY={PREFIX / 'lib/x265-static.lib'}",
          f"-DX265_INCLUDE_DIR={PREFIX / 'include'}",
          "-DBUILD_SHARED_LIBS=OFF",
          "-DBUILD_TESTING=OFF",
          "-DBUILD_DOCUMENTATION=OFF",
          "-DWITH_EXAMPLES=OFF",
          "-DWITH_GDK_PIXBUF=OFF",
          "-DWITH_LIBSHARPYUV=OFF",
          "-DENABLE_PLUGIN_LOADING=OFF",
          "-DWITH_LIBDE265=OFF",
          "-DWITH_X264=OFF",
          "-DWITH_OpenH264_DECODER=OFF",
          "-DWITH_AOM_DECODER=OFF",
          "-DWITH_AOM_ENCODER=OFF",
          "-DCMAKE_DISABLE_FIND_PACKAGE_ZLIB=TRUE",
          "-DCMAKE_DISABLE_FIND_PACKAGE_Brotli=TRUE",
          "-DCMAKE_CXX_FLAGS=/DLIBHEIF_STATIC_BUILD")
    archive_codec()

