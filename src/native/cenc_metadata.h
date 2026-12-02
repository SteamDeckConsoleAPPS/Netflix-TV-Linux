#ifndef NETFLIX_TV_CENC_METADATA_H
#define NETFLIX_TV_CENC_METADATA_H

#include <array>
#include <algorithm>
#include <cstdint>
#include <cstring>
#include <limits>
#include <string>
#include <utility>
#include <vector>

// Metadata only. No CDM, key material, I/O, or logging belongs in this parser.
// CENC seig layout and track/fragment group-index scopes are cross-checked with
// Chromium media/formats/mp4/{box_definitions,track_run_iterator}.cc and Shaka
// Packager packager/media/formats/mp4/box_definitions.cc. Version 2 sgpd default
// inheritance and multi-trun implicit offsets are deliberately unsupported.
namespace ntv_cenc {
using Bytes = std::vector<uint8_t>;
constexpr uint32_t MAX_SAMPLES = 65536;
constexpr uint32_t MAX_DESCRIPTIONS = 4096;
constexpr size_t MAX_BOXES = 65536;

inline bool fail(std::string& error, const char* code) { error = code; return false; }
inline uint32_t be32(const uint8_t* p) {
    return (uint32_t(p[0]) << 24) | (uint32_t(p[1]) << 16) | (uint32_t(p[2]) << 8) | uint32_t(p[3]);
}
inline uint64_t be64(const uint8_t* p) { return (uint64_t(be32(p)) << 32) | be32(p + 4); }
struct Box { size_t offset = 0, size = 0, header = 0; uint32_t type = 0;
    size_t body() const { return offset + header; } size_t end() const { return offset + size; }
};
constexpr uint32_t tag(char a, char b, char c, char d) {
    return (uint32_t(a) << 24) | (uint32_t(b) << 16) | (uint32_t(c) << 8) | uint32_t(d);
}
inline bool boxes(const Bytes& data, size_t begin, size_t end, std::vector<Box>& out, std::string& error) {
    if (begin > end || end > data.size()) return fail(error, "CENC_BOX_BOUNDS");
    for (size_t pos = begin; pos < end;) {
        if (out.size() >= MAX_BOXES || end - pos < 8) return fail(error, "CENC_BOX_BOUNDS");
        uint64_t size = be32(data.data() + pos); size_t header = 8;
        if (size == 1) { if (end - pos < 16) return fail(error, "CENC_BOX_BOUNDS"); size = be64(data.data() + pos + 8); header = 16; }
        else if (!size) size = end - pos;
        if (size < header || size > end - pos) return fail(error, "CENC_BOX_BOUNDS");
        out.push_back({pos, size_t(size), header, be32(data.data() + pos + 4)}); pos += size_t(size);
    }
    return true;
}
struct Reader {
    const Bytes& data; size_t pos, end;
    bool take(size_t n) { if (pos > end || n > end - pos) return false; pos += n; return true; }
    bool u8(uint8_t& v) { if (!take(1)) return false; v = data[pos - 1]; return true; }
    bool u16(uint16_t& v) { if (!take(2)) return false; v = (uint16_t(data[pos - 2]) << 8) | data[pos - 1]; return true; }
    bool u32(uint32_t& v) { if (!take(4)) return false; v = be32(data.data() + pos - 4); return true; }
    bool u64(uint64_t& v) { if (!take(8)) return false; v = be64(data.data() + pos - 8); return true; }
    bool bytes(size_t n, Bytes& v) { if (!take(n)) return false; v.assign(data.begin() + pos - n, data.begin() + pos); return true; }
};
struct Encryption {
    bool isProtected = false; uint8_t ivSize = 0, crypt = 0, skip = 0;
    std::array<uint8_t, 16> kid{}; Bytes constantIv;
};
struct Groups { std::vector<Encryption> entries; };
inline bool encryption_entry(Reader& r, Encryption& out, bool tenc, std::string& error) {
    uint8_t version = 0, reserved = 0, pattern = 0, flag = 0;
    if (tenc) {
        uint32_t full; if (!r.u32(full) || (full & 0xffffff) || (full >> 24) > 1) return fail(error, "CENC_TENC_VERSION");
        version = uint8_t(full >> 24);
    }
    if (!r.u8(reserved) || !r.u8(pattern) || !r.u8(flag) || !r.u8(out.ivSize) || !r.take(16)) return fail(error, "CENC_ENTRY_TRUNCATED");
    if (reserved || flag > 1 || (tenc && !version && pattern)) return fail(error, "CENC_ENTRY_UNSUPPORTED");
    std::memcpy(out.kid.data(), r.data.data() + r.pos - 16, 16);
    out.isProtected = flag == 1; out.crypt = pattern >> 4; out.skip = pattern & 15;
    if (!out.isProtected) {
        if (out.ivSize || pattern) return fail(error, "CENC_CLEAR_ENTRY");
    } else if (!out.ivSize) {
        uint8_t length; if (!r.u8(length) || (length != 8 && length != 16) || !r.bytes(length, out.constantIv)) return fail(error, "CENC_CONSTANT_IV");
    } else if (out.ivSize != 8 && out.ivSize != 16) return fail(error, "CENC_IV_SIZE");
    return true;
}
inline bool descriptions(const Bytes& data, const Box& box, Groups& out, bool& relevant, std::string& error) {
    Reader r{data, box.body(), box.end()}; uint32_t full, type, length = 0, count;
    relevant = false;
    if (!r.u32(full) || !r.u32(type)) return fail(error, "CENC_SGPD_TRUNCATED");
    if (type != tag('s','e','i','g')) return true;
    relevant = true; uint32_t version = full >> 24;
    if ((full & 0xffffff) || version > 1) return fail(error, "CENC_SGPD_UNSUPPORTED_VERSION");
    if ((version == 1 && !r.u32(length)) || !r.u32(count)) return fail(error, "CENC_SGPD_TRUNCATED");
    if (count > MAX_DESCRIPTIONS || count > (r.end - r.pos) / 20) return fail(error, "CENC_SGPD_COUNT");
    for (uint32_t i = 0; i < count; ++i) {
        uint32_t entryLength = length;
        if (version && !length && !r.u32(entryLength)) return fail(error, "CENC_SGPD_TRUNCATED");
        if (version && (entryLength < 20 || entryLength > r.end - r.pos)) return fail(error, "CENC_SGPD_LENGTH");
        Reader entry{data, r.pos, version ? r.pos + entryLength : r.end}; Encryption e;
        if (!encryption_entry(entry, e, false, error)) return false;
        if (version && entry.pos != entry.end) return fail(error, "CENC_SGPD_LENGTH");
        r.pos = entry.pos; out.entries.push_back(e);
    }
    return r.pos == r.end || fail(error, "CENC_SGPD_LENGTH");
}
inline bool groups_in(const Bytes& data, const std::vector<Box>& children, Groups& result, std::vector<size_t>* clear, std::string& error) {
    bool seen = false;
    for (const auto& b : children) if (b.type == tag('s','g','p','d')) {
        Groups g; bool relevant;
        if (!descriptions(data, b, g, relevant, error)) return false;
        if (!relevant) continue;
        if (seen) return fail(error, "CENC_DUPLICATE_SGPD");
        seen = true; result = std::move(g); if (clear) clear->push_back(b.offset + 4);
    }
    return true;
}
inline bool sample_groups(const Bytes& data, const std::vector<Box>& children, uint32_t count,
                          std::vector<uint32_t>& indexes, std::vector<size_t>& clear, std::string& error) {
    indexes.assign(count, 0); bool seen = false;
    for (const auto& b : children) if (b.type == tag('s','b','g','p')) {
        Reader r{data, b.body(), b.end()}; uint32_t full, type, parameter = 0, entries;
        if (!r.u32(full) || !r.u32(type)) return fail(error, "CENC_SBGP_TRUNCATED");
        if (type != tag('s','e','i','g')) continue;
        if (seen) return fail(error, "CENC_DUPLICATE_SBGP"); seen = true;
        if ((full & 0xffffff) || (full >> 24) > 1) return fail(error, "CENC_SBGP_UNSUPPORTED_VERSION");
        if (((full >> 24) && !r.u32(parameter)) || parameter) return fail(error, "CENC_SBGP_PARAMETER");
        if (!r.u32(entries) || entries > MAX_SAMPLES || entries > (r.end - r.pos) / 8) return fail(error, "CENC_SBGP_COUNT");
        size_t used = 0;
        for (uint32_t i = 0; i < entries; ++i) {
            uint32_t n, index; if (!r.u32(n) || !r.u32(index) || !n || n > count - used) return fail(error, "CENC_SBGP_COUNT");
            for (uint32_t j = 0; j < n; ++j) indexes[used++] = index;
        }
        // A trailing portion outside the run-length table has no group (tenc).
        if (r.pos != r.end) return fail(error, "CENC_SBGP_LENGTH"); clear.push_back(b.offset + 4);
    }
    return true;
}
inline bool effective(const Encryption& defaults, const Groups& track, const Groups& fragment, uint32_t index, Encryption& out, std::string& error) {
    if (!index) { out = defaults; return true; }
    const Groups* groups = &track;
    if (index > 0x10000) { index -= 0x10000; groups = &fragment; }
    if (index == 0x10000 || !index || index > groups->entries.size()) return fail(error, "CENC_GROUP_INDEX");
    out = groups->entries[index - 1]; return true;
}
struct Init { uint32_t trackId = 0, scheme = 0; Encryption defaults; Groups groups; std::vector<size_t> clearTypes; };
inline bool unique_child(const std::vector<Box>& children, uint32_t type, const Box*& out, std::string& error) {
    out = nullptr; for (const auto& b : children) if (b.type == type) { if (out) return fail(error, "CENC_DUPLICATE_BOX"); out = &b; } return true;
}
inline bool children(const Bytes& data, const Box& parent, std::vector<Box>& out, std::string& error, size_t skip = 0) {
    if (skip > parent.size - parent.header) return fail(error, "CENC_BOX_BOUNDS");
    return boxes(data, parent.body() + skip, parent.end(), out, error);
}
inline bool init_metadata(const Bytes& data, Init& out, std::string& error) {
    std::vector<Box> top; if (!boxes(data, 0, data.size(), top, error)) return false;
    const Box* moov; if (!unique_child(top, tag('m','o','o','v'), moov, error) || !moov) return fail(error, "CENC_INIT_MOOV");
    std::vector<Box> tracks; if (!children(data, *moov, tracks, error)) return false; bool found = false;
    for (const auto& trak : tracks) if (trak.type == tag('t','r','a','k')) {
        std::vector<Box> tk; if (!children(data, trak, tk, error)) return false;
        const Box *tkhd, *mdia; if (!unique_child(tk, tag('t','k','h','d'), tkhd, error) || !unique_child(tk, tag('m','d','i','a'), mdia, error)) return false;
        if (!mdia) continue;
        Box parent = *mdia; std::vector<Box> level;
        for (uint32_t type : {tag('m','i','n','f'), tag('s','t','b','l')}) {
            level.clear(); if (!children(data, parent, level, error)) return false;
            const Box* child; if (!unique_child(level, type, child, error)) return false;
            if (!child) return fail(error, "CENC_INIT_PATH"); parent = *child;
        }
        level.clear(); if (!children(data, parent, level, error)) return false;
        const Box* stsd; if (!unique_child(level, tag('s','t','s','d'), stsd, error) || !stsd) continue;
        Groups trackGroups; std::vector<size_t> clearTypes;
        if (!groups_in(data, level, trackGroups, &clearTypes, error)) return false;
        std::vector<uint32_t> noSamples;
        if (!sample_groups(data, level, 0, noSamples, clearTypes, error)) return false;
        Reader sd{data, stsd->body(), stsd->end()}; uint32_t full, n;
        if (!sd.u32(full) || full || !sd.u32(n)) return fail(error, "CENC_STSD_HEADER");
        std::vector<Box> entries; if (!boxes(data, sd.pos, sd.end, entries, error) || n != entries.size()) return fail(error, "CENC_STSD_COUNT");
        for (const auto& entry : entries) if (entry.type == tag('e','n','c','v') || entry.type == tag('e','n','c','a')) {
            if (n != 1) return fail(error, "CENC_MULTI_SAMPLE_DESCRIPTION_UNSUPPORTED");
            if (found) return fail(error, "CENC_AMBIGUOUS_INIT"); found = true;
            if (!tkhd) return fail(error, "CENC_TRACK_ID_MISSING");
            Reader id{data, tkhd->body(), tkhd->end()}; uint32_t header;
            if (!id.u32(header) || (header >> 24) > 1 || !id.take((header >> 24) ? 16 : 8) || !id.u32(out.trackId) || !out.trackId) return fail(error, "CENC_TRACK_ID");
            std::vector<Box> fields; if (!children(data, entry, fields, error, entry.type == tag('e','n','c','v') ? 78 : 28)) return false;
            const Box* sinf; if (!unique_child(fields, tag('s','i','n','f'), sinf, error) || !sinf) return fail(error, "CENC_SINF_MISSING");
            std::vector<Box> protection; if (!children(data, *sinf, protection, error)) return false;
            const Box *schm, *schi, *frma;
            if (!unique_child(protection, tag('s','c','h','m'), schm, error) || !unique_child(protection, tag('s','c','h','i'), schi, error) || !unique_child(protection, tag('f','r','m','a'), frma, error) || !schm || !schi || !frma || frma->size - frma->header != 4) return fail(error, "CENC_PROTECTION_BOX");
            Reader scheme{data, schm->body(), schm->end()}; uint32_t sh;
            if (!scheme.u32(sh) || sh || !scheme.u32(out.scheme) || !scheme.take(4) || scheme.pos != scheme.end || (out.scheme != tag('c','e','n','c') && out.scheme != tag('c','b','c','s'))) return fail(error, "CENC_SCHEME_UNSUPPORTED");
            std::vector<Box> encryption; if (!children(data, *schi, encryption, error)) return false;
            const Box* tenc; if (!unique_child(encryption, tag('t','e','n','c'), tenc, error) || !tenc) return fail(error, "CENC_TENC_MISSING");
            Reader defaults{data, tenc->body(), tenc->end()};
            if (!encryption_entry(defaults, out.defaults, true, error) || defaults.pos != defaults.end) return fail(error, "CENC_TENC_LENGTH");
            if (out.scheme == tag('c','e','n','c')) {
                if (out.defaults.crypt || out.defaults.skip) return fail(error, "CENC_PATTERN_SCHEME_UNSUPPORTED");
                for (const auto& group : trackGroups.entries) if (group.crypt || group.skip) return fail(error, "CENC_PATTERN_SCHEME_UNSUPPORTED");
            }
            out.groups = std::move(trackGroups); out.clearTypes = std::move(clearTypes);
        }
    }
    return found || fail(error, "CENC_ENCRYPTED_TRACK_MISSING");
}
struct Subsample { uint32_t clear = 0, cipher = 0; };
struct Sample { size_t offset = 0; uint32_t size = 0; Encryption encryption; Bytes iv; std::vector<Subsample> subsamples; };
// For monotonically increasing NAL offsets, consume each subsample at most once.
// Re-scanning up to 65535 subsamples per NAL would turn a small packet into
// quadratic work on the native decode thread.
struct ClearCursor {
    const Sample& sample; size_t index = 0, lastOffset = 0; uint64_t position = 0;
    explicit ClearCursor(const Sample& value) : sample(value) {}
    bool contains(size_t offset, size_t length) {
        if (offset < lastOffset || offset > sample.size || length > sample.size - offset) return false;
        lastOffset = offset;
        if (!sample.encryption.isProtected) return true;
        while (index < sample.subsamples.size()) {
            const auto& entry = sample.subsamples[index];
            uint64_t end = position + uint64_t(entry.clear) + entry.cipher;
            if (offset >= end) { position = end; ++index; continue; }
            return offset >= position && offset - position <= entry.clear && length <= entry.clear - (offset - position);
        }
        return false;
    }
};
inline bool sample_aux(Reader& r, const Encryption& cfg, bool subsamples, uint32_t sampleSize, Sample& sample, std::string& error) {
    if (cfg.isProtected) {
        if (cfg.ivSize) { if (!r.bytes(cfg.ivSize, sample.iv)) return fail(error, "CENC_AUX_TRUNCATED"); }
        else sample.iv = cfg.constantIv;
    }
    if (subsamples) {
        uint16_t count; if (!r.u16(count) || !count || count > (r.end - r.pos) / 6) return fail(error, "CENC_SUBSAMPLE_COUNT");
        uint64_t total = 0;
        for (uint16_t i = 0; i < count; ++i) {
            uint16_t clear; uint32_t cipher; if (!r.u16(clear) || !r.u32(cipher)) return fail(error, "CENC_AUX_TRUNCATED");
            total += uint64_t(clear) + cipher; if (total > sampleSize) return fail(error, "CENC_SUBSAMPLE_SIZE");
            sample.subsamples.push_back({clear, cipher});
        }
        if (total != sampleSize) return fail(error, "CENC_SUBSAMPLE_SIZE");
    }
    return true;
}
inline bool auxiliary_table(const Bytes& data, const Box& saiz, const Box& saio, uint64_t base,
                            uint32_t scheme, std::vector<Sample>& samples, std::string& error) {
    Reader sizes{data, saiz.body(), saiz.end()}, offsets{data, saio.body(), saio.end()};
    uint32_t zf, of, n, entries, value, type, parameter; uint8_t defaultAux;
    if (!sizes.u32(zf) || (zf & ~1u) || !offsets.u32(of) || (of >> 24) > 1 || (of & 0x00fffffeu) || (zf & 1) != (of & 1)) return fail(error, "CENC_AUX_HEADER");
    if (zf & 1) {
        uint32_t ot, op; if (!sizes.u32(type) || !sizes.u32(parameter) || !offsets.u32(ot) || !offsets.u32(op) || type != scheme || parameter || ot != type || op != parameter) return fail(error, "CENC_AUX_TYPE_UNSUPPORTED");
    }
    if (!sizes.u8(defaultAux) || !sizes.u32(n) || n != samples.size() || !offsets.u32(entries) || entries != 1) return fail(error, "CENC_AUX_COUNT");
    uint64_t relative;
    if (of >> 24) { if (!offsets.u64(relative)) return fail(error, "CENC_AUX_TRUNCATED"); }
    else { if (!offsets.u32(value)) return fail(error, "CENC_AUX_TRUNCATED"); relative = value; }
    if (offsets.pos != offsets.end || base > data.size() || relative > data.size() - base) return fail(error, "CENC_AUX_OFFSET");
    size_t at = size_t(base + relative);
    for (auto& sample : samples) {
        uint8_t length = defaultAux; if (!length && !sizes.u8(length)) return fail(error, "CENC_AUX_TRUNCATED");
        if (length > data.size() - at) return fail(error, "CENC_AUX_BOUNDS");
        size_t end = at + length;
        // A trun's samples are contiguous; test its interval once rather than
        // comparing every auxiliary entry with every sample (quadratic work).
        if (length && !samples.empty() && at < samples.back().offset + samples.back().size && end > samples.front().offset) return fail(error, "CENC_AUX_OVERLAPS_SAMPLE");
        Reader aux{data, at, end}; uint32_t ivBytes = sample.encryption.isProtected ? sample.encryption.ivSize : 0;
        if (length < ivBytes || !sample_aux(aux, sample.encryption, length > ivBytes, sample.size, sample, error) || aux.pos != end) return fail(error, "CENC_AUX_LENGTH"); at = end;
    }
    return sizes.pos == sizes.end || fail(error, "CENC_AUX_LENGTH");
}
inline bool fragment_metadata(const Bytes& data, const Init& init, std::vector<Sample>& result,
                              std::vector<size_t>& clear, std::string& error) {
    result.clear(); clear.clear(); std::vector<Box> top;
    if (!boxes(data, 0, data.size(), top, error)) return false;
    std::vector<Box> mediaBoxes;
    for (const auto& b : top) if (b.type == tag('m','d','a','t')) mediaBoxes.push_back(b);
    for (const auto& moof : top) if (moof.type == tag('m','o','o','f')) {
        std::vector<Box> moofChildren; if (!children(data, moof, moofChildren, error)) return false;
        bool firstTraf = true;
        for (const auto& traf : moofChildren) if (traf.type == tag('t','r','a','f')) {
            bool isFirstTraf = firstTraf; firstTraf = false;
            std::vector<Box> fields; if (!children(data, traf, fields, error)) return false;
            const Box* tfhd; if (!unique_child(fields, tag('t','f','h','d'), tfhd, error) || !tfhd) return fail(error, "CENC_TFHD_MISSING");
            Reader th{data, tfhd->body(), tfhd->end()}; uint32_t tf, trackId;
            if (!th.u32(tf) || (tf >> 24) || !th.u32(trackId)) return fail(error, "CENC_TFHD_HEADER");
            if (trackId != init.trackId) continue;
            if (tf & ~(0x020000u | 0x010000u | 0x3bu)) return fail(error, "CENC_TFHD_FLAGS");
            if (!(tf & (1u | 0x020000u)) && !isFirstTraf) return fail(error, "CENC_IMPLICIT_BASE_UNSUPPORTED");
            uint64_t base = moof.offset; uint32_t defaultSize = 0, value;
            if ((tf & 1) && !th.u64(base)) return fail(error, "CENC_TFHD_TRUNCATED");
            if ((tf & 2) && (!th.u32(value) || value != 1)) return fail(error, "CENC_SAMPLE_DESCRIPTION_UNSUPPORTED");
            if ((tf & 8) && !th.u32(value)) return fail(error, "CENC_TFHD_TRUNCATED");
            if ((tf & 0x10) && !th.u32(defaultSize)) return fail(error, "CENC_TFHD_TRUNCATED");
            if ((tf & 0x20) && !th.u32(value)) return fail(error, "CENC_TFHD_TRUNCATED");
            if (th.pos != th.end) return fail(error, "CENC_TFHD_LENGTH");
            const Box *trun, *senc, *saiz, *saio;
            if (!unique_child(fields, tag('t','r','u','n'), trun, error) || !unique_child(fields, tag('s','e','n','c'), senc, error) || !unique_child(fields, tag('s','a','i','z'), saiz, error) || !unique_child(fields, tag('s','a','i','o'), saio, error)) return false;
            if (!trun) return fail(error, "CENC_TRUN_MISSING");
            Reader run{data, trun->body(), trun->end()}; uint32_t rf, count, rawOffset;
            if (!run.u32(rf) || (rf >> 24) > 1 || (rf & 0x00fff0fau) || !run.u32(count) || count > MAX_SAMPLES || count > MAX_SAMPLES - result.size()) return fail(error, "CENC_TRUN_HEADER");
            if (!(rf & 1) || !run.u32(rawOffset)) return fail(error, "CENC_IMPLICIT_DATA_OFFSET_UNSUPPORTED");
            if ((rf & 4) && !run.u32(value)) return fail(error, "CENC_TRUN_TRUNCATED");
            int64_t delta = rawOffset < 0x80000000u ? int64_t(rawOffset) : int64_t(rawOffset) - 0x100000000ll;
            if (base > data.size() || (delta < 0 && uint64_t(-delta) > base) || (delta >= 0 && uint64_t(delta) > data.size() - base)) return fail(error, "CENC_DATA_OFFSET");
            size_t offset = size_t(int64_t(base) + delta); std::vector<Sample> samples(count);
            Groups fragment; std::vector<uint32_t> indexes;
            if (!groups_in(data, fields, fragment, &clear, error) || !sample_groups(data, fields, count, indexes, clear, error)) return false;
            for (uint32_t i = 0; i < count; ++i) {
                auto& s = samples[i]; s.size = defaultSize;
                if ((rf & 0x100) && !run.u32(value)) return fail(error, "CENC_TRUN_TRUNCATED");
                if ((rf & 0x200) && !run.u32(s.size)) return fail(error, "CENC_TRUN_TRUNCATED");
                if ((rf & 0x400) && !run.u32(value)) return fail(error, "CENC_TRUN_TRUNCATED");
                if ((rf & 0x800) && !run.u32(value)) return fail(error, "CENC_TRUN_TRUNCATED");
                if (!s.size || s.size > data.size() - offset) return fail(error, "CENC_SAMPLE_BOUNDS"); s.offset = offset; offset += s.size;
                auto m = std::lower_bound(mediaBoxes.begin(), mediaBoxes.end(), s.offset,
                                         [](const Box& b, size_t at) { return b.end() <= at; });
                if (m == mediaBoxes.end() || s.offset < m->body() || s.size > m->end() - s.offset) return fail(error, "CENC_SAMPLE_NOT_MDAT");
                if (!effective(init.defaults, init.groups, fragment, indexes[i], s.encryption, error)) return false;
                if (init.scheme == tag('c','e','n','c') && (s.encryption.crypt || s.encryption.skip)) return fail(error, "CENC_PATTERN_SCHEME_UNSUPPORTED");
            }
            if (run.pos != run.end) return fail(error, "CENC_TRUN_LENGTH");
            if (senc) {
                Reader aux{data, senc->body(), senc->end()}; uint32_t flags, n;
                if (!aux.u32(flags) || (flags & ~2u) || !aux.u32(n) || n != count) return fail(error, "CENC_SENC_HEADER");
                for (auto& s : samples) if (!sample_aux(aux, s.encryption, flags & 2, s.size, s, error)) return false;
                if (aux.pos != aux.end) return fail(error, "CENC_SENC_LENGTH"); clear.push_back(senc->offset + 4);
            }
            if (saiz || saio) {
                if (!saiz || !saio) return fail(error, "CENC_AUX_PAIR");
                std::vector<Sample> auxSamples = samples;
                for (auto& s : auxSamples) { s.iv.clear(); s.subsamples.clear(); }
                if (!auxiliary_table(data, *saiz, *saio, base, init.scheme, auxSamples, error)) return false;
                if (senc) {
                    for (size_t i = 0; i < samples.size(); ++i) {
                        if (samples[i].iv != auxSamples[i].iv || samples[i].subsamples.size() != auxSamples[i].subsamples.size()) return fail(error, "CENC_AUX_CONFLICT");
                        for (size_t j = 0; j < samples[i].subsamples.size(); ++j) {
                            if (samples[i].subsamples[j].clear != auxSamples[i].subsamples[j].clear || samples[i].subsamples[j].cipher != auxSamples[i].subsamples[j].cipher) return fail(error, "CENC_AUX_CONFLICT");
                        }
                    }
                } else samples = std::move(auxSamples);
                clear.push_back(saiz->offset + 4); clear.push_back(saio->offset + 4);
            } else if (!senc) {
                for (auto& s : samples) {
                    if (s.encryption.isProtected && s.encryption.ivSize) return fail(error, "CENC_AUX_MISSING");
                    if (s.encryption.isProtected) s.iv = s.encryption.constantIv;
                }
            }
            result.insert(result.end(), samples.begin(), samples.end());
        }
    }
    return true;
}
} // namespace ntv_cenc
#endif
