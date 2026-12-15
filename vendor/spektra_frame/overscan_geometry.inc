// Spektra Studio 1.0.5-win.1 overscan shader geometry, adapted for C++.
vec2 canvas_to_film(float x, float y) {
    const float u = (x + 0.5f) * params.v[P_PX] - params.v[P_CU];
    const float v = (y + 0.5f) * params.v[P_PX] - params.v[P_CV];
    return vec2(params.v[P_A00] * u + params.v[P_A01] * v + params.v[P_CS], params.v[P_A10] * u + params.v[P_A11] * v + params.v[P_CT]);
}

uint hash_u(uint x) {
    x ^= x >> 16; x *= 0x7feb352du; x ^= x >> 15; x *= 0x846ca68bu; x ^= x >> 16;
    return x;
}
float hash_f(int i, uint seed) { return float(hash_u(uint(i) * 0x9E3779B9u ^ seed)) * (1.0f / 4294967295.0f); }
float value_noise(float x, uint seed) {
    const float i0 = floor(x), f = x - i0;
    const float w = f * f * (3.0f - 2.0f * f);
    return mix(hash_f(int(i0), seed), hash_f(int(i0) + 1, seed), w);
}

// Signed distance to a convex quad (either winding; a repeated vertex makes a
// triangle), negative inside.
float sd_quad(vec2 p, uint qbase) {
    vec2 v[4] = {vec2(params.v[qbase + 0u], params.v[qbase + 1u]), vec2(params.v[qbase + 2u], params.v[qbase + 3u]), vec2(params.v[qbase + 4u], params.v[qbase + 5u]), vec2(params.v[qbase + 6u], params.v[qbase + 7u])};
    float d = dot(p - v[0], p - v[0]);
    float sgn = 1.0f;
    for (uint i = 0u, j = 3u; i < 4u; j = i, ++i) {
        const vec2 e = v[j] - v[i], w = p - v[i];
        const float ee = dot(e, e);
        if (ee < 1e-12f) continue;
        const vec2 b = w - e * clamp(dot(w, e) / ee, 0.0f, 1.0f);
        d = min(d, dot(b, b));
        const bool c0 = p.y >= v[i].y, c1 = p.y < v[j].y, c2 = e.x * w.y > e.y * w.x;
        if ((c0 && c1 && c2) || (!c0 && !c1 && !c2)) sgn = -sgn;
    }
    return sgn * sqrt(d);
}

// The gate (RFC-032 §29). Real gates are not symmetric rounded rectangles:
// each corner has its own radius, and a camera's gate carries its own
// features -- the eared sides of a 645 whose film rails stand proud, the
// shoulders of a 6x8 mask, the kicked-out corners of a 6x6 insert, a burr.
// Those come in as convex quads that add to or cut from the opening, and a
// fine roughness models the machined edge. On top, each side keeps the
// camera's low-frequency wobble (three harmonics, vanishing at the corners).
// Signed distance, negative inside, in mm.
float gate_sdf(vec2 st) {
    const float hw = 0.5f * params.v[P_GW], hh = 0.5f * params.v[P_GH];
    const float ds = st.x - (params.v[P_GS0] + hw), dt = st.y - (params.v[P_GT0] + hh);
    const float r = ds > 0.0f ? (dt > 0.0f ? params.v[P_GATE_R + 2u] : params.v[P_GATE_R + 1u])
                              : (dt > 0.0f ? params.v[P_GATE_R + 3u] : params.v[P_GATE_R + 0u]);
    const float qs = abs(ds) - (hw - r), qt = abs(dt) - (hh - r);
    float d = length(max(vec2(qs, qt), 0.0f)) + min(max(qs, qt), 0.0f) - r;
    uint side; float along, len;
    if (qs > qt) { side = ds > 0.0f ? 1u : 3u; along = dt + hh; len = 2.0f * hh; }
    else         { side = dt > 0.0f ? 2u : 0u; along = ds + hw; len = 2.0f * hw; }
    const float u = clamp(along / len, 0.0f, 1.0f);
    float w = 0.0f;
    for (uint k = 0; k < 3u; ++k)
        w += params.v[P_WOB_A + side * 3u + k] * sin(float(k + 1u) * 3.14159265358979323846f * u + params.v[P_WOB_PH + side * 3u + k]);
    d -= w * sin(3.14159265358979323846f * u);
    const uint nq = uint(params.v[P_N_Q]);
    for (uint k = 0; k < nq; ++k) {
        uint qbase = P_Q + kQStride * k;
        float dq;
        if (abs(params.v[qbase + 9u]) > 1.5f) {
            // an ellipse: centre q[0..1], radii q[2..3]; distance scaled by the
            // smaller radius, exact on the boundary, which is all a penumbra reads
            const vec2 r = max(vec2(params.v[qbase + 2u], params.v[qbase + 3u]), vec2(1e-4f));
            dq = (length((st - vec2(params.v[qbase + 0u], params.v[qbase + 1u])) / r) - 1.0f) * min(r.x, r.y);
        } else {
            dq = sd_quad(st, qbase) - params.v[qbase + 8u];
        }
        d = params.v[qbase + 9u] > 0.0f ? min(d, dq) : max(d, -dq);
    }
    if (params.v[P_ROUGH_AMP] > 0.0f) {
        const uint seed = uint(params.v[P_ROUGH_SEED]);
        const float per = max(params.v[P_ROUGH_PERIOD], 1e-3f);
        d += params.v[P_ROUGH_AMP] * (value_noise(st.x / per, seed) + value_noise(st.y / per, seed ^ 0x5bd1e995u) - 1.0f);
    }
    return d;
}

// The gate's shadow on the emulsion from a circular aperture: the lit fraction
// of a disc of radius r cut by a straight edge at signed distance d. Not a
// Gaussian -- a Gaussian has tails a real penumbra does not have.
float penumbra(float d, float r) {
    if (r <= 1e-6f) return d < 0.0f ? 1.0f : 0.0f;
    const float u = clamp(-d / r, -1.0f, 1.0f);
    return 0.5f + (u * sqrt(max(1.0f - u * u, 0.0f)) + asin(u)) * (1.0f / 3.14159265358979323846f);
}

float perf_sdf(vec2 st, uint& hole) {
    const float W = params.v[P_FILM_W];
    const float pitch = params.v[P_PERF_PITCH], ph = params.v[P_PERF_PHASE];
    // The nearest hole: the cell is centred on it. (It began at the hole's
    // leading edge, so just outside that edge the distance was the previous
    // hole's -- 2.8 mm -- and that side had no shoulder, no flare, and a hard
    // cut where the other three sides were soft.)
    const float k = floor((st.x - ph - 0.5f * params.v[P_PERF_W]) / pitch + 0.5f);
    const bool top = st.y < 0.5f * W;
    const uint seed = uint(params.v[P_PERF_SEED]);
    hole = hash_u(uint(int(k) * 2 + (top ? 0 : 1)) * 0x9E3779B9u ^ seed);
    const float j0 = hash_f(int(hole & 0xFFFFu), seed ^ 0x1u) - 0.5f, j1 = hash_f(int(hole & 0xFFFFu), seed ^ 0x2u) - 0.5f;
    const float j2 = hash_f(int(hole & 0xFFFFu), seed ^ 0x3u) - 0.5f, j3 = hash_f(int(hole & 0xFFFFu), seed ^ 0x4u) - 0.5f;
    const float j4 = hash_f(int(hole & 0xFFFFu), seed ^ 0x5u) - 0.5f;
    const float wa = params.v[P_PERF_W] + 0.016f * j2, hc = params.v[P_PERF_H] + 0.016f * j3;
    const float r = clamp(params.v[P_PERF_R] + 0.08f * j4, 0.3f, 0.6f);
    const float sc = ph + k * pitch + 0.5f * params.v[P_PERF_W] + 0.020f * j0;
    const float tc = (top ? params.v[P_PERF_EDGE] + 0.5f * params.v[P_PERF_H] : W - params.v[P_PERF_EDGE] - 0.5f * params.v[P_PERF_H]) + 0.024f * j1;
    const vec2 q = abs(vec2(st.x - sc, st.y - tc)) - vec2(0.5f * wa - r, 0.5f * hc - r);
    float d = length(max(q, 0.0f)) + min(max(q.x, q.y), 0.0f) - r;
    // the punched edge: each hole's own roughness, 1-4 microns
    const float rough = 0.001f + 0.003f * hash_f(int(hole & 0xFFFFu), seed ^ 0x6u);
    d += rough * (value_noise(st.x / 0.05f, seed ^ 0x77u) + value_noise(st.y / 0.05f, seed ^ 0x99u) - 1.0f) * 2.0f;
    // a burr or a chip on about one hole in four: a 20-50 micron bump on the
    // edge, into the hole or out of it, somewhere around its outline
    if (hash_f(int(hole & 0xFFFFu), seed ^ 0x7u) < 0.25f) {
        const float ang = 6.2831853f * hash_f(int(hole & 0xFFFFu), seed ^ 0x8u);
        const vec2 pb = vec2(sc, tc) + vec2(cos(ang) * 0.5f * wa, sin(ang) * 0.5f * hc);
        const float sig = 0.020f + 0.030f * hash_f(int(hole & 0xFFFFu), seed ^ 0x9u);
        const float amp = (hash_f(int(hole & 0xFFFFu), seed ^ 0xAu) < 0.5f ? -1.0f : 1.0f) *
                          (0.006f + 0.010f * hash_f(int(hole & 0xFFFFu), seed ^ 0xBu));
        d += amp * exp(-dot(st - pb, st - pb) / (sig * sig));
    }
    return d;
}

