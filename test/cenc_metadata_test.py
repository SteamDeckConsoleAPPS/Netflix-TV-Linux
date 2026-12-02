import json
from pathlib import Path
import shutil
import struct
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]


def u32(value):
    return struct.pack('>I', value)


def box(kind, body=b''):
    return u32(len(body) + 8) + kind.encode('ascii') + body


def full(kind, body=b'', version=0, flags=0):
    return box(kind, u32((version << 24) | flags) + body)


def encryption(marker=65, iv_size=8, protected=True, pattern=0, constant=b''):
    result = bytes([0, pattern, int(protected), iv_size]) + bytes([marker]) * 16
    if protected and not iv_size:
        result += bytes([len(constant)]) + constant
    return result


def sgpd(entries, version=1, variable=False):
    lengths = b'' if version == 0 else u32(0 if variable else len(entries[0]) if entries else 20)
    if version >= 2:
        lengths += u32(0)
    data = b''.join((u32(len(e)) if variable and version else b'') + e for e in entries)
    return full('sgpd', b'seig' + lengths + u32(len(entries)) + data, version)


def sbgp(runs, version=0, parameter=0):
    return full('sbgp', b'seig' + (u32(parameter) if version else b'') + u32(len(runs)) +
                b''.join(u32(count) + u32(index) for count, index in runs), version)


def track(track_id=7, default=None, groups=b'', scheme='cenc'):
    default = encryption() if default is None else default
    protected = box('sinf', box('frma', b'hvc1') + full('schm', scheme.encode() + u32(65536)) +
                    box('schi', full('tenc', default, version=1 if default[1] else 0)))
    entry = box('encv', bytes(78) + protected)
    stbl = box('stbl', full('stsd', u32(1) + entry) + groups)
    return box('trak', full('tkhd', bytes(8) + u32(track_id) + bytes(8)) +
               box('mdia', box('minf', stbl)))


def init(default=None, groups=b'', scheme='cenc', extra_tracks=b''):
    return box('ftyp', b'isom' + u32(0)) + box('moov', track(default=default, groups=groups, scheme=scheme) + extra_tracks)


def traf(track_id, count, offset, groups=b'', aux=b'', external=False, sizes=None,
         base=None, flags=None, extra=b''):
    tf = 0x020000 if base is None else 1
    header = full('tfhd', u32(track_id) + (struct.pack('>Q', base) if base is not None else b''), flags=tf)
    sizes = [4] * count if sizes is None else sizes
    run = full('trun', u32(count) + u32(offset & 0xffffffff) + b''.join(u32(v) for v in sizes), flags=0x201)
    if external:
        aux = full('saiz', bytes([0]) + u32(count) + bytes(len(v) for v in aux)) + full('saio', u32(1) + u32(0))
    elif aux is not None:
        aux = full('senc', u32(count) + aux, flags=0 if flags is None else flags)
    else:
        aux = b''
    return box('traf', header + run + groups + aux + extra)


def fragment(specs):
    # Each tuple is (track_id, groups, IV/aux bytes or None, sample sizes).
    def build(offsets):
        return box('moof', b''.join(traf(tid, len(sizes), offset, groups, aux, sizes=sizes)
                                   for (tid, groups, aux, sizes), offset in zip(specs, offsets)))
    moof = build([0] * len(specs))
    offsets, cursor = [], len(moof) + 8
    for _, _, _, sizes in specs:
        offsets.append(cursor)
        cursor += sum(sizes)
    return build(offsets) + box('mdat', bytes([0x42]) * (cursor - len(moof) - 8))


DRIVER = r'''
#include "cenc_metadata.h"
#include <fstream>
#include <iostream>
#include <iterator>
static ntv_cenc::Bytes read(const char* path) {
    std::ifstream input(path, std::ios::binary);
    ntv_cenc::Bytes data((std::istreambuf_iterator<char>(input)), {});
    if (data.size() > 1024 * 1024) std::exit(90);
    return data;
}
int main(int argc, char** argv) {
    if (argc != 3) return 90;
    auto a = read(argv[1]); ntv_cenc::Init init; std::string error;
    if (!ntv_cenc::init_metadata(a, init, error)) { std::cout << error; return 2; }
    auto b = read(argv[2]); std::vector<ntv_cenc::Sample> samples; std::vector<size_t> clear;
    if (!ntv_cenc::fragment_metadata(b, init, samples, clear, error)) { std::cout << error; return 2; }
    std::cout << "{\"trackId\":" << init.trackId << ",\"clearCount\":" << clear.size() << ",\"samples\":[";
    for (size_t i = 0; i < samples.size(); ++i) {
        const auto& s = samples[i]; if (i) std::cout << ',';
        std::cout << "{\"marker\":" << int(s.encryption.kid[0]) << ",\"protected\":" << s.encryption.isProtected
                  << ",\"ivSize\":" << int(s.encryption.ivSize) << ",\"ivLength\":" << s.iv.size()
                  << ",\"ivFirst\":" << (s.iv.empty() ? -1 : int(s.iv[0]))
                  << ",\"crypt\":" << int(s.encryption.crypt) << ",\"skip\":" << int(s.encryption.skip)
                  << ",\"subsamples\":" << s.subsamples.size() << ",\"size\":" << s.size << '}';
    }
    std::cout << "]}";
}
'''

# This fixture records InputBuffer metadata. It never loads an external CDM,
# performs real decryption, creates a license session, or opens a device.
INTEGRATION_DRIVER = r'''
#define main ntv_cdmhost_program_main
#include "cdmhost.cpp"
#undef main
#include <fstream>
#include <iostream>
#include <iterator>
struct Recorded { uint8_t marker, firstIv; uint32_t ivSize, crypt, skip; bool encrypted; };
struct MetadataCdm final : cdm::ContentDecryptionModule_10 {
    std::vector<Recorded> calls;
    void record(const cdm::InputBuffer_2& in) {
        calls.push_back({uint8_t(in.key_id_size ? in.key_id[0] : 0), uint8_t(in.iv_size ? in.iv[0] : 0),
                         in.iv_size, in.pattern.crypt_byte_block, in.pattern.skip_byte_block,
                         in.encryption_scheme != cdm::EncryptionScheme::kUnencrypted});
    }
    cdm::Status Decrypt(const cdm::InputBuffer_2& in, cdm::DecryptedBlock* out) override {
        record(in); auto* bytes = new HBuffer(in.data_size); bytes->SetSize(in.data_size);
        memset(bytes->Data(), 0x77, in.data_size); out->SetDecryptedBuffer(bytes); return cdm::kSuccess;
    }
    cdm::Status DecryptAndDecodeFrame(const cdm::InputBuffer_2& in, cdm::VideoFrame*) override { record(in); return cdm::kNeedMoreData; }
    void Initialize(bool, bool, bool) override { abort(); }
    void GetStatusForPolicy(uint32_t, const cdm::Policy&) override { abort(); }
    void SetServerCertificate(uint32_t, const uint8_t*, uint32_t) override { abort(); }
    void CreateSessionAndGenerateRequest(uint32_t, cdm::SessionType, cdm::InitDataType, const uint8_t*, uint32_t) override { abort(); }
    void LoadSession(uint32_t, cdm::SessionType, const char*, uint32_t) override { abort(); }
    void UpdateSession(uint32_t, const char*, uint32_t, const uint8_t*, uint32_t) override { abort(); }
    void CloseSession(uint32_t, const char*, uint32_t) override { abort(); }
    void RemoveSession(uint32_t, const char*, uint32_t) override { abort(); }
    void TimerExpired(void*) override { abort(); }
    cdm::Status InitializeAudioDecoder(const cdm::AudioDecoderConfig_2&) override { abort(); }
    cdm::Status InitializeVideoDecoder(const cdm::VideoDecoderConfig_2&) override { abort(); }
    void DeinitializeDecoder(cdm::StreamType) override { abort(); }
    void ResetDecoder(cdm::StreamType) override { abort(); }
    cdm::Status DecryptAndDecodeSamples(const cdm::InputBuffer_2&, cdm::AudioFrames*) override { abort(); }
    void OnPlatformChallengeResponse(const cdm::PlatformChallengeResponse&) override { abort(); }
    void OnQueryOutputProtectionStatus(cdm::QueryResult, uint32_t, uint32_t) override { abort(); }
    void OnStorageId(uint32_t, const uint8_t*, uint32_t) override { abort(); }
    void Destroy() override { abort(); }
};
static Bytes read_fixture(const char* path) {
    std::ifstream input(path, std::ios::binary); Bytes b((std::istreambuf_iterator<char>(input)), {});
    if (b.size() > 1024 * 1024) std::exit(90); return b;
}
int main(int argc, char** argv) {
    if (argc != 3 && argc != 4) return 90;
    MetadataCdm recorder; g_cdm = &recorder; setenv("CDM_NOVDEC", "1", 1);
    const Bytes key{'t','e','s','t'}; std::vector<Bytes> out;
    if (handle(OP_SET_INIT, {key, read_fixture(argv[1])}, out)) return 3;
    Bytes media = read_fixture(argv[2]); std::string error; size_t next = 0;
    if (argc == 4) {
        auto track = g_tracks.at("test"); Bytes frames; VRange range;
        range.from = size_t(strtoul(argv[3], nullptr, 10)); range.maxn = 1;
        if (!decrypt_segment(track, media, error, &frames, &range)) { std::cout << error << " calls=" << recorder.calls.size(); return 4; } next = range.next;
    } else {
        out.clear(); if (handle(OP_DECRYPT_SEG, {key, media}, out)) return 4; media = out[0];
    }
    // Validate the actual clear output only against the synthetic input plan.
    ntv_cenc::Init parsed; std::vector<ntv_cenc::Sample> samples; std::vector<size_t> clear;
    auto original = read_fixture(argv[2]); auto initial = read_fixture(argv[1]);
    if (!ntv_cenc::init_metadata(initial, parsed, error) || !ntv_cenc::fragment_metadata(original, parsed, samples, clear, error)) return 5;
    bool outputCorrect = true;
    if (argc == 3) for (const auto& s : samples) for (size_t j = 0; j < s.size; ++j)
        if (media[s.offset + j] != (s.encryption.isProtected ? 0x77 : original[s.offset + j])) outputCorrect = false;
    bool stripped = true; if (argc == 3) for (size_t at : clear) if (memcmp(media.data() + at, "free", 4)) stripped = false;
    std::cout << "{\"outputCorrect\":" << outputCorrect << ",\"stripped\":" << stripped << ",\"next\":" << next << ",\"calls\":[";
    for (size_t i = 0; i < recorder.calls.size(); ++i) {
        const auto& c = recorder.calls[i]; if (i) std::cout << ',';
        std::cout << "{\"marker\":" << int(c.marker) << ",\"ivFirst\":" << int(c.firstIv)
                  << ",\"ivSize\":" << c.ivSize << ",\"crypt\":" << c.crypt
                  << ",\"skip\":" << c.skip << ",\"encrypted\":" << c.encrypted << '}';
    }
    std::cout << "]}";
}
'''


class CencMetadataTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if not shutil.which('g++'):
            raise unittest.SkipTest('g++ unavailable')
        cls.temporary = tempfile.TemporaryDirectory()
        cls.directory = Path(cls.temporary.name)
        source = cls.directory / 'cenc-fixture.cpp'
        source.write_text(DRIVER)
        cls.binary = cls.directory / 'cenc-fixture'
        subprocess.run(['g++', '-std=c++17', '-O1', '-g', '-fsanitize=undefined',
                        '-fno-sanitize-recover=all', '-D_GLIBCXX_ASSERTIONS',
                        '-I', str(ROOT / 'src/native'), str(source), '-o', str(cls.binary)], check=True)
        integration = cls.directory / 'cenc-integration.cpp'
        integration.write_text(INTEGRATION_DRIVER)
        cls.integration = cls.directory / 'cenc-integration'
        subprocess.run(['g++', '-std=c++17', '-O1', '-g', '-Wno-attributes',
                        '-fsanitize=undefined', '-fno-sanitize-recover=all',
                        '-D_GLIBCXX_ASSERTIONS', '-I', str(ROOT / 'src/native'),
                        str(integration), '-ldl', '-pthread', '-o', str(cls.integration)], check=True)

    @classmethod
    def tearDownClass(cls):
        cls.temporary.cleanup()

    def parse(self, initial, media, expected_error=None):
        a, b = self.directory / 'init.bin', self.directory / 'fragment.bin'
        a.write_bytes(initial)
        b.write_bytes(media)
        result = subprocess.run([str(self.binary), str(a), str(b)], text=True,
                                capture_output=True, timeout=5)
        self.assertEqual(result.stderr, '')
        if expected_error is not None:
            self.assertEqual(result.returncode, 2, result.stdout)
            self.assertIn(expected_error, result.stdout)
            return result.stdout
        self.assertEqual(result.returncode, 0, result.stdout)
        return json.loads(result.stdout)

    def native(self, initial, media, seek=None):
        a, b = self.directory / 'init-native.bin', self.directory / 'fragment-native.bin'
        a.write_bytes(initial)
        b.write_bytes(media)
        command = [str(self.integration), str(a), str(b)]
        if seek is not None:
            command.append(str(seek))
        result = subprocess.run(command, text=True, capture_output=True, timeout=5)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertNotIn('runtime error:', result.stderr)
        report = json.loads(result.stdout)
        self.assertTrue(report['outputCorrect'])
        self.assertTrue(report['stripped'])
        return report

    def test_default_route_preserves_kid_iv_and_samples_without_group_boxes(self):
        media = fragment([(7, b'', bytes([0x11]) * 8 + bytes([0x22]) * 8, [4, 4])])
        result = self.parse(init(), media)
        self.assertEqual([s['marker'] for s in result['samples']], [65, 65])
        self.assertEqual([s['ivFirst'] for s in result['samples']], [0x11, 0x22])
        self.assertEqual([s['ivSize'] for s in result['samples']], [8, 8])

    def test_track_group_override_changes_kid_and_iv_size_before_aux_parsing(self):
        groups = sbgp([(1, 0), (1, 1)])
        media = fragment([(7, groups, bytes([0x11]) * 8 + bytes([0x22]) * 16, [4, 4])])
        result = self.parse(init(groups=sgpd([encryption(66, 16)])), media)
        self.assertEqual([(s['marker'], s['ivLength'], s['ivFirst']) for s in result['samples']],
                         [(65, 8, 0x11), (66, 16, 0x22)])

    def test_fragment_and_track_indices_have_separate_one_based_scopes(self):
        groups = sgpd([encryption(67)], version=0) + sbgp([(1, 1), (1, 0x10001)])
        result = self.parse(init(groups=sgpd([encryption(66)])),
                            fragment([(7, groups, bytes(16), [4, 4])]))
        self.assertEqual([s['marker'] for s in result['samples']], [66, 67])
        for index in [0x10000, 2, 0x10002, 0xffffffff]:
            with self.subTest(index=index):
                self.parse(init(groups=sgpd([encryption(66)])),
                           fragment([(7, sgpd([encryption(67)]) + sbgp([(1, index)]), bytes(8), [4])]),
                           'CENC_GROUP_INDEX')

    def test_constant_iv_and_cbcs_pattern_apply_without_per_sample_aux(self):
        config = encryption(66, 0, pattern=0x19, constant=bytes([0x44]) * 16)
        groups = sgpd([config], variable=True) + sbgp([(2, 0x10001)])
        result = self.parse(init(scheme='cbcs'), fragment([(7, groups, None, [16, 16])]))
        self.assertEqual([(s['marker'], s['ivSize'], s['ivLength'], s['crypt'], s['skip'])
                          for s in result['samples']], [(66, 0, 16, 1, 9)] * 2)
        self.parse(init(), fragment([(7, groups, None, [16, 16])]), 'CENC_PATTERN_SCHEME_UNSUPPORTED')

    def test_clear_group_consumes_no_default_iv_and_tail_falls_back_to_tenc(self):
        groups = sgpd([encryption(66, 0, protected=False)]) + sbgp([(1, 0x10001)])
        result = self.parse(init(), fragment([(7, groups, bytes([0x33]) * 8, [4, 4])]))
        self.assertEqual([(s['protected'], s['ivLength'], s['marker']) for s in result['samples']],
                         [(0, 0, 66), (1, 8, 65)])

    def test_encrypted_group_is_resolved_when_tenc_default_is_clear(self):
        result = self.parse(init(default=encryption(65, 0, protected=False)),
                            fragment([(7, sgpd([encryption(66)]) + sbgp([(1, 0x10001)]), bytes(8), [4])]))
        self.assertEqual([(s['protected'], s['marker']) for s in result['samples']], [(1, 66)])

    def test_multiple_traf_and_moof_do_not_cross_track_or_fragment_scope(self):
        a = sgpd([encryption(66)]) + sbgp([(1, 0x10001)])
        b = sgpd([encryption(67)]) + sbgp([(1, 0x10001)])
        other = sgpd([encryption(68)], version=2)  # unrelated track is untouched
        first = fragment([(8, other, None, [4]), (7, a, bytes(8), [4])])
        second = fragment([(7, b, bytes(8), [4])])
        result = self.parse(init(), first + second)
        self.assertEqual([s['marker'] for s in result['samples']], [66, 67])

    def test_sgpd_versions_lengths_duplicate_and_sbgp_overflow_fail_closed(self):
        cases = [
            (sgpd([encryption(66)], version=2), 'CENC_SGPD_UNSUPPORTED_VERSION'),
            (sgpd([encryption(66)])[:-1], 'CENC_BOX_BOUNDS'),
            (sgpd([encryption(66)]) + sgpd([encryption(67)]), 'CENC_DUPLICATE_SGPD'),
            (sbgp([(2, 0)]), 'CENC_SBGP_COUNT'),
            (sbgp([(0xffffffff, 0)]), 'CENC_SBGP_COUNT'),
            (sbgp([(1, 0)], version=1, parameter=1), 'CENC_SBGP_PARAMETER'),
            (full('sgpd', b'seig' + u32(0) + u32(0xffffffff), version=1), 'CENC_SGPD_COUNT'),
        ]
        for groups, error in cases:
            with self.subTest(error=error):
                self.parse(init(), fragment([(7, groups, bytes(8), [4])]), error)
        self.parse(init(groups=sbgp([(1, 1)])), fragment([(7, b'', bytes(8), [4])]), 'CENC_SBGP_COUNT')

    def test_malformed_aux_counts_subsample_sizes_and_missing_iv_are_rejected(self):
        valid = fragment([(7, b'', bytes(8), [4])])
        self.parse(init(), fragment([(7, b'', bytes(7), [4])]), 'CENC_AUX_TRUNCATED')
        self.parse(init(), fragment([(7, b'', None, [4])]), 'CENC_AUX_MISSING')
        self.assertEqual(self.parse(init(), b'')['samples'], [])  # empty EOS remains harmless
        for prefix in [1, 7, 8, 15, len(valid) - 1]:
            with self.subTest(prefix=prefix):
                self.parse(init(), valid[:prefix], 'CENC_')
        aux = bytes(8) + struct.pack('>H', 1) + struct.pack('>HI', 2, 3)
        raw = traf(7, 1, 0, aux=aux, flags=2)
        moof = box('moof', raw)
        media = box('moof', traf(7, 1, len(moof) + 8, aux=aux, flags=2)) + box('mdat', bytes(4))
        self.parse(init(), media, 'CENC_SUBSAMPLE_SIZE')

    def test_track_init_ambiguity_and_unknown_schemes_fail_closed(self):
        media = fragment([(7, b'', bytes(8), [4])])
        self.parse(init(extra_tracks=track(8)), media, 'CENC_AMBIGUOUS_INIT')
        self.parse(init(scheme='cens'), media, 'CENC_SCHEME_UNSUPPORTED')
        self.parse(init(default=encryption(65, 7)), media, 'CENC_TENC_LENGTH')
        self.parse(init(default=encryption(65, 0, constant=bytes(7))), media, 'CENC_TENC_LENGTH')

    def test_external_aux_tables_resolve_variable_iv_sizes_and_validate_bounds(self):
        groups = sbgp([(1, 0), (1, 1)])
        aux = [bytes([0x11]) * 8, bytes([0x22]) * 16]
        raw = traf(7, 2, 0, groups=groups, aux=aux, external=True)
        moof = box('moof', raw)
        data_start = len(moof) + 8 + sum(map(len, aux))
        raw = traf(7, 2, data_start, groups=groups, aux=aux, external=True)
        marker = raw.index(b'saio') + 12
        raw = raw[:marker] + u32(len(moof) + 8) + raw[marker + 4:]
        media = box('moof', raw) + box('mdat', b''.join(aux) + bytes(8))
        result = self.parse(init(groups=sgpd([encryption(66, 16)])), media)
        self.assertEqual([(s['marker'], s['ivLength']) for s in result['samples']], [(65, 8), (66, 16)])
        bad = media.replace(u32(len(moof) + 8), u32(0xffffffff), 1)
        self.parse(init(groups=sgpd([encryption(66, 16)])), bad, 'CENC_AUX_OFFSET')

    def test_native_inputbuffer_uses_group_kid_iv_pattern_and_strips_encryption_metadata(self):
        pattern = encryption(66, 0, pattern=0x19, constant=bytes([0x44]) * 16)
        groups = sgpd([pattern], variable=True) + sbgp([(1, 0), (1, 0x10001)])
        report = self.native(init(scheme='cbcs'), fragment([(7, groups, bytes([0x11]) * 8, [16, 16])]))
        self.assertEqual(report['calls'], [
            {'marker': 65, 'ivFirst': 0x11, 'ivSize': 16, 'crypt': 0, 'skip': 0, 'encrypted': 1},
            {'marker': 66, 'ivFirst': 0x44, 'ivSize': 16, 'crypt': 1, 'skip': 9, 'encrypted': 1},
        ])

    def test_native_does_not_skip_encrypted_group_when_default_tenc_is_clear(self):
        groups = sgpd([encryption(66)]) + sbgp([(1, 0x10001)])
        report = self.native(init(default=encryption(65, 0, protected=False)),
                             fragment([(7, groups, bytes([0x22]) * 8, [4, 4])]))
        self.assertEqual([(c['marker'], c['ivFirst']) for c in report['calls']], [(66, 0x22)])

    def test_native_preserves_clear_samples_skips_other_track_and_seek_is_sample_accurate(self):
        groups = sgpd([encryption(66, 0, protected=False)]) + sbgp([(1, 0x10001)])
        media = fragment([(8, b'', None, [4]), (7, groups, bytes([0x33]) * 8, [4, 4])])
        report = self.native(init(), media)
        self.assertEqual(len(report['calls']), 1)
        self.assertEqual(report['calls'][0]['marker'], 65)
        # With global flag2, even a clear IV0 sample has its own count/table.
        aux = struct.pack('>HHI', 1, 6, 0) + bytes([0x33]) * 8 + struct.pack('>HHI', 1, 5, 1)
        raw = traf(7, 2, 0, groups, aux, sizes=[6, 6], flags=2)
        moof = box('moof', raw)
        raw = traf(7, 2, len(moof) + 8, groups, aux, sizes=[6, 6], flags=2)
        video = box('moof', raw) + box('mdat', bytes([0, 0, 0, 2, 0x41, 0]) * 2)
        report = self.native(init(), video, seek=1)
        self.assertEqual(len(report['calls']), 1)
        self.assertEqual(report['next'], 2)
        report = self.native(init(), video, seek=0)
        self.assertEqual(report['calls'][0]['encrypted'], 0)
        self.assertEqual(report['calls'][0]['ivSize'], 0)

    def test_native_protected_nal_headers_are_rejected_before_decoder_or_ciphertext_changes(self):
        # A nonempty subsample table does not mean the length/header is clear.
        for clear_bytes in [None, 0, 4]:
            with self.subTest(clear_bytes=clear_bytes):
                aux = bytes(8)
                if clear_bytes is not None:
                    aux += struct.pack('>HHI', 1, clear_bytes, 6 - clear_bytes)
                flags = 0 if clear_bytes is None else 2
                raw = traf(7, 1, 0, aux=aux, sizes=[6], flags=flags)
                moof = box('moof', raw)
                media = box('moof', traf(7, 1, len(moof) + 8, aux=aux, sizes=[6], flags=flags))
                media += box('mdat', bytes([0, 0, 0, 2, 0x41, 0]))
                a, b = self.directory / 'guard-init.bin', self.directory / 'guard-fragment.bin'
                a.write_bytes(init())
                b.write_bytes(media)
                result = subprocess.run([str(self.integration), str(a), str(b), '0'],
                                        text=True, capture_output=True, timeout=5)
                self.assertEqual(result.returncode, 4, result.stderr)
                self.assertEqual(result.stdout, 'CENC_VDEC_PROTECTED_NAL_HEADER_UNSUPPORTED calls=0')

    def test_native_no_group_inputbuffer_preserves_default_and_track_sgpd_is_stripped(self):
        report = self.native(init(), fragment([(7, b'', bytes([0x22]) * 8, [4])]))
        self.assertEqual(report['calls'], [
            {'marker': 65, 'ivFirst': 0x22, 'ivSize': 16, 'crypt': 0, 'skip': 0, 'encrypted': 1}])
        report = self.native(init(groups=sgpd([encryption(66, 16)])),
                             fragment([(7, sbgp([(1, 1)]), bytes([0x33]) * 16, [4])]))
        self.assertEqual(report['calls'][0]['marker'], 66)

    def test_explicit_aux_base_is_used_and_unsupported_multiple_runs_fail(self):
        aux = [bytes([0x11]) * 8]
        prefix = box('free', bytes(8))
        raw = traf(7, 1, 0, aux=aux, external=True, base=0)
        moof = box('moof', raw)
        aux_at = len(prefix) + len(moof) + 8
        raw = traf(7, 1, aux_at + 8, aux=aux, external=True, base=0)
        at = raw.index(b'saio') + 12
        raw = raw[:at] + u32(aux_at) + raw[at + 4:]
        result = self.parse(init(), prefix + box('moof', raw) + box('mdat', aux[0] + bytes(4)))
        self.assertEqual(result['samples'][0]['ivFirst'], 0x11)
        duplicate = full('trun', u32(0) + u32(0), flags=0x201)
        raw = traf(7, 1, 0, aux=bytes(8), extra=duplicate)
        self.parse(init(), box('moof', raw) + box('mdat', bytes(4)), 'CENC_DUPLICATE_BOX')

    def test_many_samples_and_mdat_boxes_finish_with_bounded_aux_overlap_work(self):
        count = 32768
        aux = [bytes(8)] * count
        raw = traf(7, count, 0, aux=aux, external=True)
        moof = box('moof', raw)
        raw = traf(7, count, len(moof) + 8 + count * 8, aux=aux, external=True)
        at = raw.index(b'saio') + 12
        raw = raw[:at] + u32(len(moof) + 8) + raw[at + 4:]
        # Thousands of unrelated empty mdat boxes must not multiply sample work.
        media = box('mdat') * 8192 + box('moof', raw) + box('mdat', bytes(count * 12))
        result = self.parse(init(), media)
        self.assertEqual(len(result['samples']), count)

    def test_zero_length_aux_for_clear_sample_may_point_at_media_boundary(self):
        aux = [b'']
        raw = traf(7, 1, 0, aux=aux, external=True)
        moof = box('moof', raw)
        raw = traf(7, 1, len(moof) + 8, aux=aux, external=True)
        at = raw.index(b'saio') + 12
        raw = raw[:at] + u32(len(moof) + 8) + raw[at + 4:]
        result = self.parse(init(default=encryption(65, 0, protected=False)),
                            box('moof', raw) + box('mdat', bytes(4)))
        self.assertEqual(result['samples'][0]['ivLength'], 0)

    def test_flag2_requires_nonempty_complete_subsample_table_even_for_clear_group(self):
        groups = sgpd([encryption(66, 0, protected=False)]) + sbgp([(1, 0x10001)])
        positive = struct.pack('>HHI', 1, 4, 0)
        raw = traf(7, 1, 0, groups, positive, flags=2)
        moof = box('moof', raw)
        media = box('moof', traf(7, 1, len(moof) + 8, groups, positive, flags=2)) + box('mdat', bytes(4))
        result = self.parse(init(), media)
        self.assertEqual([(s['protected'], s['subsamples']) for s in result['samples']], [(0, 1)])
        for aux, error in [(struct.pack('>H', 0), 'CENC_SUBSAMPLE_COUNT'),
                           (struct.pack('>HHI', 1, 3, 0), 'CENC_SUBSAMPLE_SIZE')]:
            raw = traf(7, 1, 0, groups, aux, flags=2)
            moof = box('moof', raw)
            media = box('moof', traf(7, 1, len(moof) + 8, groups, aux, flags=2)) + box('mdat', bytes(4))
            self.parse(init(), media, error)

    def test_many_nal_headers_use_monotonic_subsample_cursor(self):
        count = 65535
        aux = bytes(8) + struct.pack('>H', count) + struct.pack('>HI', 5, 1) * count
        sizes = [6 * count]
        raw = traf(7, 1, 0, aux=aux, sizes=sizes, flags=2)
        moof = box('moof', raw)
        media = box('moof', traf(7, 1, len(moof) + 8, aux=aux, sizes=sizes, flags=2))
        media += box('mdat', bytes([0, 0, 0, 2, 0x41, 0]) * count)
        report = self.native(init(), media, seek=0)
        self.assertEqual(len(report['calls']), 1)
        self.assertEqual(report['next'], 1)

    def test_implicit_base_is_only_accepted_for_first_traf(self):
        raw = traf(7, 1, 0, aux=bytes(8))
        moof = box('moof', raw)
        raw = traf(7, 1, len(moof) + 8, aux=bytes(8))
        raw = raw.replace(u32(0x020000) + u32(7), u32(0) + u32(7), 1)
        self.assertEqual(len(self.parse(init(), box('moof', raw) + box('mdat', bytes(4)))['samples']), 1)
        # A later traf without explicit/moof base would inherit prior-track data.
        other = traf(8, 1, 0, aux=None)
        self.parse(init(), box('moof', other + raw) + box('mdat', bytes(8)),
                   'CENC_IMPLICIT_BASE_UNSUPPORTED')


if __name__ == '__main__':
    unittest.main()
