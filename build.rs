use std::env;
use std::path::{Path, PathBuf};

fn find_rawlib_include(target: &str) -> Option<PathBuf> {
    let cargo_home = env::var_os("CARGO_HOME")
        .map(PathBuf::from)
        .or_else(|| env::var_os("USERPROFILE").map(|home| PathBuf::from(home).join(".cargo")))
        .or_else(|| env::var_os("HOME").map(|home| PathBuf::from(home).join(".cargo")))?;
    let registry_sources = cargo_home.join("registry").join("src");
    let layout = if target.contains("msvc") {
        "msvc"
    } else {
        "gnu"
    };
    for registry in std::fs::read_dir(registry_sources).ok()?.flatten() {
        let source = registry
            .path()
            .join("rawlib-0.7.1")
            .join("libraw")
            .join(layout);
        if source.join("libraw").join("libraw.h").is_file() {
            return Some(source);
        }
    }
    None
}

fn build_raw_mosaic_shim() {
    let target = env::var("TARGET").unwrap_or_default();
    if target.contains("apple-darwin") {
        return;
    }
    let include = find_rawlib_include(&target).unwrap_or_else(|| {
        panic!("rawlib 0.7.1 LibRaw headers were not found in the Cargo registry")
    });
    cc::Build::new()
        .cpp(true)
        .file(Path::new("src").join("raw_mosaic_shim.cpp"))
        .include(include)
        .warnings(true)
        .compile("nexfilm_raw_mosaic_shim");
    println!("cargo:rerun-if-changed=src/raw_mosaic_shim.cpp");
}

fn build_spektra_frame() {
    use std::fmt::Write;
    let source = Path::new("vendor/spektra_frame");
    let output = PathBuf::from(env::var_os("OUT_DIR").expect("OUT_DIR"));
    let mut header = String::from("#pragma once\nnamespace spk::imprint::font_data {\n");
    for (identifier, filename) in [
        ("regular", "LiberationSans-Regular.ttf"),
        ("bold", "LiberationSans-Bold.ttf"),
        ("mono_bold", "DejaVuSansMono-Bold.ttf"),
    ] {
        let bytes =
            std::fs::read(source.join("fonts").join(filename)).expect("Spektra imprint font");
        writeln!(header, "const unsigned char {identifier}[] = {{").unwrap();
        for line in bytes.chunks(24) {
            for byte in line {
                write!(header, "0x{byte:02x},").unwrap();
            }
            header.push('\n');
        }
        header.push_str("};\n");
    }
    header.push_str("}\n");
    std::fs::write(output.join("spk_imprint_fonts.hpp"), header)
        .expect("write embedded imprint fonts");
    cc::Build::new()
        .cpp(true)
        .std("c++17")
        .flag_if_supported("/EHsc")
        .flag_if_supported("/utf-8")
        .define("SPK_VULKAN_BACKEND", None)
        .include(output)
        .file(source.join("film_frame.cpp"))
        .file(source.join("imprint_raster.cpp"))
        .compile("nexfilm_spektra_frame");
    println!("cargo:rerun-if-changed=vendor/spektra_frame");
}

fn main() {
    if env::var("TARGET").as_deref() == Ok("x86_64-pc-windows-msvc") {
        let archive_dir =
            PathBuf::from(env::var_os("CARGO_MANIFEST_DIR").unwrap()).join("vendor/hdr-heic");
        println!("cargo:rustc-link-search=native={}", archive_dir.display());
        println!("cargo:rustc-link-lib=static=nexfilm_hdr");
        println!("cargo:rerun-if-changed=vendor/hdr-heic/nexfilm_hdr.lib");
    }
    build_raw_mosaic_shim();
    build_spektra_frame();
    tauri_build::build();
    if env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        cc::Build::new()
            .cpp(true)
            .std("c++17")
            .flag_if_supported("/EHsc")
            .file("src/export_gpu.cpp")
            .compile("nexfilm_export_gpu");
        println!("cargo:rerun-if-changed=src/export_gpu.cpp");
        println!("cargo:rustc-link-lib=d3d11");
        println!("cargo:rustc-link-lib=dxgi");
        println!("cargo:rustc-link-lib=d3dcompiler");
        // Unit tests that build a mock Tauri app link common controls without
        // the application resource, so declare the v6 dependency for the linker.
        println!(
            "cargo:rustc-link-arg=/MANIFESTDEPENDENCY:type='win32' name='Microsoft.Windows.Common-Controls' version='6.0.0.0' processorArchitecture='*' publicKeyToken='6595b64144ccf1df' language='*'"
        );
    }
}
