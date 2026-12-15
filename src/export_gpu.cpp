// This backend only needs the common Windows app APIs. The desktop SDK headers
// also pull in optional legacy D3D10 effects headers absent from portable SDKs.
#define WINAPI_FAMILY WINAPI_FAMILY_APP
#define NOMINMAX
#include <d3d11.h>
#include <d3dcompiler.h>
#include <dxgi1_6.h>
#include <wrl/client.h>
#include <algorithm>
#include <cstdint>
#include <cstring>
#include <mutex>

namespace {
using Microsoft::WRL::ComPtr;

// Each lane writes a complete DWORD, including the pair that straddles two RGB pixels.
constexpr char kernel[] = R"(
cbuffer Params : register(b0) {
    uint width, height, radius, samples;
    float amount;
    uint3 padding;
    float4 weights[16];
};
ByteAddressBuffer original : register(t0);
ByteAddressBuffer intermediate : register(t1);
RWByteAddressBuffer outputBuffer : register(u0);

uint extract16(uint word, uint i) { return (word >> ((i & 1) * 16)) & 65535; }

uint filtered(uint i) {
    if (i >= samples) return 0;
    uint pixel = i / 3, x = pixel % width, y = pixel / width;
    precise float sum = 0;
    [loop] for (uint k = 0; k <= radius * 2; ++k) {
#ifdef VERTICAL
        uint row = (uint)clamp((int)y + (int)k - (int)radius, 0, (int)height - 1);
        uint index = (row * width + x) * 3 + i % 3;
        uint value = extract16(intermediate.Load((index / 2) * 4), index);
#else
        uint col = (uint)clamp((int)x + (int)k - (int)radius, 0, (int)width - 1);
        uint index = (y * width + col) * 3 + i % 3;
        uint value = extract16(original.Load((index / 2) * 4), index);
#endif
        sum += (float)value * weights[k / 4][k % 4];
    }
    uint blur = (uint)clamp(sum, 0.0f, 65535.0f);
#ifdef VERTICAL
    float orig = (float)extract16(original.Load((i / 2) * 4), i);
    precise float sharpened = orig + (orig - (float)blur) * amount;
    return (uint)clamp(sharpened, 0.0f, 65535.0f);
#else
    return blur;
#endif
}

[numthreads(128,1,1)]
void main(uint3 group : SV_GroupID, uint lane : SV_GroupIndex) {
    uint word = (group.y * 1024 + group.x) * 128 + lane;
    uint i = 2 * word;
    if (i < samples)
        outputBuffer.Store(word * 4, filtered(i) | (filtered(i + 1) << 16));
}
)";

struct Params {
    uint32_t width, height, radius, samples;
    float amount;
    uint32_t padding[3];
    float weights[64];
};

struct Device {
    ComPtr<ID3D11Device> gpu;
    ComPtr<ID3D11DeviceContext> context;
    ComPtr<ID3D11ComputeShader> horizontal, vertical;

    HRESULT shader(bool second, ID3D11ComputeShader** result) {
        const D3D_SHADER_MACRO defines[] = {{"VERTICAL", "1"}, {nullptr, nullptr}};
        ComPtr<ID3DBlob> bytecode;
        HRESULT hr = D3DCompile(kernel, sizeof(kernel) - 1, nullptr, second ? defines : nullptr,
            nullptr, "main", "cs_5_0", D3DCOMPILE_IEEE_STRICTNESS | D3DCOMPILE_OPTIMIZATION_LEVEL3,
            0, &bytecode, nullptr);
        if (FAILED(hr)) return hr;
        return gpu->CreateComputeShader(bytecode->GetBufferPointer(), bytecode->GetBufferSize(),
            nullptr, result);
    }

    HRESULT initialize() {
        const D3D_FEATURE_LEVEL level = D3D_FEATURE_LEVEL_11_0;
        ComPtr<IDXGIFactory6> factory;
        ComPtr<IDXGIAdapter1> adapter;
        if (SUCCEEDED(CreateDXGIFactory1(IID_PPV_ARGS(&factory)))) {
            factory->EnumAdapterByGpuPreference(0, DXGI_GPU_PREFERENCE_HIGH_PERFORMANCE,
                IID_PPV_ARGS(&adapter));
        }
        HRESULT hr = D3D11CreateDevice(adapter.Get(), adapter ? D3D_DRIVER_TYPE_UNKNOWN :
            D3D_DRIVER_TYPE_HARDWARE, nullptr, 0, &level, 1, D3D11_SDK_VERSION, &gpu,
            nullptr, &context);
        if (FAILED(hr)) return hr;
        hr = shader(false, horizontal.GetAddressOf());
        return FAILED(hr) ? hr : shader(true, vertical.GetAddressOf());
    }

    bool buffer(UINT bytes, UINT bind, D3D11_USAGE usage, const void* data,
                ID3D11Buffer** target) {
        D3D11_BUFFER_DESC desc = {};
        desc.ByteWidth = bytes;
        desc.Usage = usage;
        desc.BindFlags = bind;
        desc.CPUAccessFlags = usage == D3D11_USAGE_STAGING ? D3D11_CPU_ACCESS_READ : 0;
        if (bind & (D3D11_BIND_SHADER_RESOURCE | D3D11_BIND_UNORDERED_ACCESS))
            desc.MiscFlags = D3D11_RESOURCE_MISC_BUFFER_ALLOW_RAW_VIEWS;
        D3D11_SUBRESOURCE_DATA init = {};
        init.pSysMem = data;
        return SUCCEEDED(gpu->CreateBuffer(&desc, data ? &init : nullptr, target));
    }

    bool run(unsigned short* rgb, const Params& p) {
        const UINT words = (p.samples + 1) / 2, bytes = words * 4;
        ComPtr<ID3D11Buffer> input, temp, output, staging, constants;
        const UINT srv = D3D11_BIND_SHADER_RESOURCE, uav = D3D11_BIND_UNORDERED_ACCESS;
        const bool odd = (p.samples & 1) != 0;
        if (!buffer(bytes, srv, D3D11_USAGE_DEFAULT, odd ? nullptr : rgb, &input) ||
            !buffer(bytes, srv | uav, D3D11_USAGE_DEFAULT, nullptr, &temp) ||
            !buffer(bytes, uav, D3D11_USAGE_DEFAULT, nullptr, &output) ||
            !buffer(bytes, 0, D3D11_USAGE_STAGING, nullptr, &staging) ||
            !buffer(sizeof(p), D3D11_BIND_CONSTANT_BUFFER, D3D11_USAGE_IMMUTABLE, &p, &constants))
            return false;
        if (odd) {
            // Avoid reading two bytes past the Rust slice on odd-sized images.
            D3D11_BOX box = {0, 0, 0, bytes - 4, 1, 1};
            context->UpdateSubresource(input.Get(), 0, &box, rgb, 0, 0);
            const uint32_t last = rgb[p.samples - 1];
            box.left = bytes - 4;
            box.right = bytes;
            context->UpdateSubresource(input.Get(), 0, &box, &last, 0, 0);
        }
        D3D11_SHADER_RESOURCE_VIEW_DESC read = {};
        read.Format = DXGI_FORMAT_R32_TYPELESS;
        read.ViewDimension = D3D11_SRV_DIMENSION_BUFFEREX;
        read.BufferEx.NumElements = words;
        read.BufferEx.Flags = D3D11_BUFFEREX_SRV_FLAG_RAW;
        D3D11_UNORDERED_ACCESS_VIEW_DESC write = {};
        write.Format = DXGI_FORMAT_R32_TYPELESS;
        write.ViewDimension = D3D11_UAV_DIMENSION_BUFFER;
        write.Buffer.NumElements = words;
        write.Buffer.Flags = D3D11_BUFFER_UAV_FLAG_RAW;
        ComPtr<ID3D11ShaderResourceView> original, intermediate;
        ComPtr<ID3D11UnorderedAccessView> horizontalOut, verticalOut;
        if (FAILED(gpu->CreateShaderResourceView(input.Get(), &read, &original)) ||
            FAILED(gpu->CreateShaderResourceView(temp.Get(), &read, &intermediate)) ||
            FAILED(gpu->CreateUnorderedAccessView(temp.Get(), &write, &horizontalOut)) ||
            FAILED(gpu->CreateUnorderedAccessView(output.Get(), &write, &verticalOut))) return false;

        UINT groups = (words + 127) / 128;
        UINT gx = std::min(1024u, groups), gy = (groups + 1023) / 1024;
        context->CSSetConstantBuffers(0, 1, constants.GetAddressOf());
        context->CSSetShaderResources(0, 1, original.GetAddressOf());
        context->CSSetUnorderedAccessViews(0, 1, horizontalOut.GetAddressOf(), nullptr);
        context->CSSetShader(horizontal.Get(), nullptr, 0);
        context->Dispatch(gx, gy, 1);
        context->CSSetUnorderedAccessViews(0, 1, verticalOut.GetAddressOf(), nullptr);
        context->CSSetShaderResources(1, 1, intermediate.GetAddressOf());
        context->CSSetShader(vertical.Get(), nullptr, 0);
        context->Dispatch(gx, gy, 1);
        context->ClearState();
        context->CopyResource(staging.Get(), output.Get());
        D3D11_MAPPED_SUBRESOURCE mapped = {};
        if (FAILED(context->Map(staging.Get(), 0, D3D11_MAP_READ, 0, &mapped))) return false;
        const bool ok = SUCCEEDED(gpu->GetDeviceRemovedReason());
        if (ok) std::memcpy(rgb, mapped.pData, p.samples * sizeof(*rgb));
        context->Unmap(staging.Get(), 0);
        return ok;
    }
};

struct ExportBackend {
    std::mutex lock;
    Device device;
    bool unavailable = false;

    // Both callers hold lock. Recreate a lost device on the next export.
    bool prepare() {
        if (device.gpu) return true;
        if (unavailable) return false;
        HRESULT hr = device.initialize();
        if (SUCCEEDED(hr)) return true;
        device = Device{};
        unavailable = hr != DXGI_ERROR_DEVICE_REMOVED && hr != DXGI_ERROR_DEVICE_RESET &&
            hr != DXGI_ERROR_DEVICE_HUNG && hr != E_OUTOFMEMORY &&
            hr != DXGI_ERROR_NOT_CURRENTLY_AVAILABLE;
        return false;
    }
};

ExportBackend& backend() {
    static ExportBackend value;
    return value;
}
}

extern "C" void nexfilm_gpu_prepare() {
    try {
        auto& state = backend();
        std::lock_guard<std::mutex> guard(state.lock);
        state.prepare();
    } catch (...) {
        // Prewarming is optional. Sharpening can still fall back to the CPU.
    }
}

extern "C" int nexfilm_gpu_sharpen(unsigned short* rgb, unsigned width, unsigned height,
                                   const float* weights, unsigned radius, float amount) {
    const uint64_t pixels = uint64_t(width) * height;
    if (!rgb || !weights || !pixels || pixels > (UINT32_MAX - 3u) / 6u || radius > 31)
        return 0;
    Params params = {width, height, radius, static_cast<uint32_t>(pixels * 3), amount, {}, {}};
    std::memcpy(params.weights, weights, (radius * 2 + 1) * sizeof(float));
    try {
        auto& state = backend();
        std::lock_guard<std::mutex> guard(state.lock);
        if (!state.prepare()) return 0;
        if (state.device.run(rgb, params)) return 1;
        if (FAILED(state.device.gpu->GetDeviceRemovedReason())) state.device = Device{};
    } catch (...) {
        // Rust retries the operation on the CPU using the untouched input.
    }
    return 0;
}
