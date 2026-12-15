/// Encode display-referred BT.2020/ST 2084 RGB samples, right-aligned in 10 bits.
#[cfg(all(target_os = "windows", target_arch = "x86_64", target_env = "msvc"))]
pub(crate) fn encode_hdr_heic(
    rgb_pq: &[u16],
    width: u32,
    height: u32,
    quality: u8,
    exif: Option<&[u8]>,
) -> Result<Vec<u8>, String> {
    use std::ffi::{c_char, c_int, c_void, CStr};
    type Append = unsafe extern "C" fn(*mut c_void, *const u8, usize) -> c_int;
    extern "C" {
        fn nexfilm_encode_heic(
            rgb: *const u16,
            width: c_int,
            height: c_int,
            quality: c_int,
            exif: *const u8,
            exif_size: c_int,
            output: *mut c_void,
            append: Append,
            error: *mut c_char,
            error_size: usize,
        ) -> c_int;
    }

    unsafe extern "C" fn append(target: *mut c_void, data: *const u8, len: usize) -> c_int {
        if len == 0 {
            return 0;
        }
        // libheif writes synchronously and does not retain either pointer.
        let bytes = unsafe { &mut *target.cast::<Vec<u8>>() };
        if data.is_null() || bytes.try_reserve(len).is_err() {
            return 1;
        }
        bytes.extend_from_slice(unsafe { std::slice::from_raw_parts(data, len) });
        0
    }

    let expected = (width as usize)
        .checked_mul(height as usize)
        .and_then(|n| n.checked_mul(3));
    if width == 0
        || height == 0
        || width > i32::MAX as u32 / 6
        || height > i32::MAX as u32
        || expected != Some(rgb_pq.len())
        || rgb_pq.iter().any(|&v| v > 1023)
    {
        return Err("Invalid 10-bit HDR pixel buffer".into());
    }
    let exif = exif.unwrap_or_default();
    let exif_size = i32::try_from(exif.len()).map_err(|_| "EXIF block is too large")?;
    let mut bytes = Vec::new();
    let mut error = [0 as c_char; 512];
    let status = unsafe {
        nexfilm_encode_heic(
            rgb_pq.as_ptr(),
            width as i32,
            height as i32,
            quality.into(),
            exif.as_ptr(),
            exif_size,
            (&mut bytes as *mut Vec<u8>).cast(),
            append,
            error.as_mut_ptr(),
            error.len(),
        )
    };
    if status != 0 {
        let reason = unsafe { CStr::from_ptr(error.as_ptr()) }.to_string_lossy();
        return Err(format!("HEIC encoding failed: {reason}"));
    }
    Ok(bytes)
}

#[cfg(not(all(target_os = "windows", target_arch = "x86_64", target_env = "msvc")))]
pub(crate) fn encode_hdr_heic(
    _: &[u16],
    _: u32,
    _: u32,
    _: u8,
    _: Option<&[u8]>,
) -> Result<Vec<u8>, String> {
    Err("HDR HEIC encoding is available in the Windows x64 build.".into())
}
