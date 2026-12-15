// The Rust caller supplies BT.2020 PQ code values, not linear-light RGB.
#include <libheif/heif.h>
#include <libheif/heif_tiling.h>
#include <algorithm>
#include <cstdio>
#include <cstring>
#include <memory>
#include <stdexcept>

using Append = int (*)(void*, const void*, size_t);
struct Destination { void* target; Append append; };

static heif_error write_bytes(heif_context*, const void* data, size_t size, void* userdata) {
    auto& out = *static_cast<Destination*>(userdata);
    if (out.append(out.target, data, size))
        return {heif_error_Memory_allocation_error, heif_suberror_Unspecified, "Could not allocate HEIC output"};
    return {heif_error_Ok, heif_suberror_Unspecified, "OK"};
}

static void check(heif_error result) {
    if (result.code != heif_error_Ok)
        throw std::runtime_error(result.message);
}

static auto make_tile(const uint16_t* rgb, int width, int height, int x, int y,
                      int tile_width, int tile_height, const heif_color_profile_nclx& profile) {
    heif_image* raw = nullptr;
    check(heif_image_create(tile_width, tile_height, heif_colorspace_RGB,
                            heif_chroma_interleaved_RRGGBB_LE, &raw));
    std::unique_ptr<heif_image, decltype(&heif_image_release)> image(raw, heif_image_release);
    check(heif_image_add_plane(raw, heif_channel_interleaved, tile_width, tile_height, 10));
    int stride = 0;
    uint8_t* plane = heif_image_get_plane(raw, heif_channel_interleaved, &stride);
    int valid = std::min(tile_width, width - x);
    for (int row = 0; row < tile_height; ++row) {
        const uint16_t* src = rgb + (size_t(std::min(row + y, height - 1)) * width + x) * 3;
        auto* dest = plane + size_t(row) * stride;
        std::memcpy(dest, src, size_t(valid) * 6);
        for (int col = valid; col < tile_width; ++col)
            std::memcpy(dest + size_t(col) * 6, src + size_t(valid - 1) * 3, 6);
    }
    check(heif_image_set_nclx_color_profile(raw, &profile));
    return image;
}

extern "C" int nexfilm_encode_heic(const uint16_t* rgb, int width, int height,
                                   int quality, const uint8_t* exif, int exif_size,
                                   void* target, Append append, char* error, size_t error_size) noexcept {
    try {
        std::unique_ptr<heif_context, decltype(&heif_context_free)> context(heif_context_alloc(), heif_context_free);
        std::unique_ptr<heif_encoding_options, decltype(&heif_encoding_options_free)> options(
            heif_encoding_options_alloc(), heif_encoding_options_free);
        if (!context || !options) throw std::bad_alloc();
        heif_encoder* raw_encoder = nullptr;
        check(heif_context_get_encoder_for_format(context.get(), heif_compression_HEVC, &raw_encoder));
        std::unique_ptr<heif_encoder, decltype(&heif_encoder_release)> encoder(raw_encoder, heif_encoder_release);
        check(heif_encoder_set_parameter(raw_encoder, "preset", "fast"));
        check(heif_encoder_set_lossy_quality(raw_encoder, quality));

        heif_color_profile_nclx profile{};
        profile.version = 1;
        profile.color_primaries = heif_color_primaries_ITU_R_BT_2020_2_and_2100_0;
        profile.transfer_characteristics = heif_transfer_characteristic_ITU_R_BT_2100_0_PQ;
        profile.matrix_coefficients = heif_matrix_coefficients_ITU_R_BT_2020_2_non_constant_luminance;
        profile.full_range_flag = 1;
        options->output_nclx_profile = &profile;
        // A grid keeps a full-resolution scan within mobile HEVC decoder limits.
        // The grid's display dimensions crop any edge padding, including tiny images.
        const int tile_width = std::clamp((width + 1) & ~1, 64, 1024);
        const int tile_height = std::clamp((height + 1) & ~1, 64, 1024);
        const int cols = 1 + (width - 1) / tile_width;
        const int rows = 1 + (height - 1) / tile_height;
        const bool grid = tile_width != width || tile_height != height;
        heif_image_handle* raw_primary = nullptr;
        if (grid) {
            check(heif_context_add_grid_image(context.get(), width, height, cols, rows,
                                              options.get(), &raw_primary));
        }
        std::unique_ptr<heif_image_handle, decltype(&heif_image_handle_release)> primary(
            raw_primary, heif_image_handle_release);
        for (int ty = 0; ty < rows; ++ty) {
            for (int tx = 0; tx < cols; ++tx) {
                auto image = make_tile(rgb, width, height, tx * tile_width, ty * tile_height,
                                       tile_width, tile_height, profile);
                if (grid) {
                    check(heif_context_add_image_tile(context.get(), primary.get(), tx, ty,
                                                      image.get(), encoder.get()));
                } else {
                    check(heif_context_encode_image(context.get(), image.get(), encoder.get(),
                                                    options.get(), &raw_primary));
                    primary.reset(raw_primary);
                }
            }
        }
        check(heif_context_set_primary_image(context.get(), primary.get()));
        if (exif_size > 0)
            check(heif_context_add_exif_metadata(context.get(), primary.get(), exif, exif_size));
        heif_writer writer{1, write_bytes};
        Destination output{target, append};
        check(heif_context_write(context.get(), &writer, &output));
        return 0;
    } catch (const std::exception& e) {
        std::snprintf(error, error_size, "%s", e.what());
    } catch (...) {
        std::snprintf(error, error_size, "Unexpected HEIC encoder error");
    }
    return 1;
}
