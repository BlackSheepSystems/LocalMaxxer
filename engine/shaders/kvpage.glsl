layout(buffer_reference, std430, buffer_reference_align = 4) buffer KVP { uint v[]; };

KVP kv_page(U32 tab, uint pos, uint pt) {
    uint pg = pos / pt;
    return KVP(uvec2(tab.v[2u * pg], tab.v[2u * pg + 1u]));
}

uint kv_row(uint pos, uint pt, uint n_kv, uint kvh, uint hw) {
    return ((pos % pt) * n_kv + kvh) * hw;
}

uint kv_words(uint hd, uint kvq) {
    return kvq != 0u ? hd / 4u + hd / 64u : hd / 2u;
}

float kv_scale(KVP r, uint kb, uint hd, uint blk) {
    uint sw = r.v[kb + hd / 4u + (blk >> 1)];
    return unpackHalf2x16(sw >> (16u * (blk & 1u))).x;
}

float kv_val(KVP r, uint kb, uint d, uint hd, uint kvq) {
    if (kvq == 0u) return unpackHalf2x16(r.v[kb + (d >> 1)] >> (16u * (d & 1u))).x;
    uint w = r.v[kb + (d >> 2)];
    return float(int(w << (24u - 8u * (d & 3u))) >> 24) * kv_scale(r, kb, hd, d >> 5);
}

vec4 kv_q4(uint w) {
    return vec4(float(int(w << 24) >> 24), float(int(w << 16) >> 24), float(int(w << 8) >> 24), float(int(w) >> 24));
}
