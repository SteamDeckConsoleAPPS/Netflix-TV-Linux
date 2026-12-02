import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]

# A local interface fixture only. It never loads an external CDM or media.
FAKE_CDM = r'''
#include "include/content_decryption_module.h"
#include <cstdlib>
#include <cstring>
#include <thread>
#include <chrono>
#include <unistd.h>
static cdm::Host_10* host;
static uint32_t pending;
static bool restricted;
static unsigned init_queries_delivered;
static unsigned resolved_queries_delivered;
static bool mode(const char* value) {
    const char* setting = getenv("TEST_POLICY_MODE");
    return setting && !strcmp(setting, value);
}
class Fake : public cdm::ContentDecryptionModule_10 {
public:
    void Initialize(bool distinctive, bool persistent, bool secure) override {
        if (distinctive || persistent || secure || host->CreateFileIO(nullptr)) _exit(91);
        if (mode("init-timeout")) return;
        host->OnInitialized(!mode("init-failed"));
        if (mode("init-output-query") || mode("init-output-query-blocked")) {
            host->EnableOutputProtection(cdm::kProtectionHDCP);
            host->QueryOutputProtectionStatus();
        }
    }
    void GetStatusForPolicy(uint32_t id, const cdm::Policy& policy) override {
        if (policy.min_hdcp_version != cdm::kHdcpVersionNone && policy.min_hdcp_version != cdm::kHdcpVersion2_2) _exit(92);
        if (mode("timeout")) return;
        if (mode("blocked-call")) { for (;;) sleep(1); }
        if (mode("init-output-query") && init_queries_delivered != 1) _exit(97);
        if (mode("resolved-output-query") && policy.min_hdcp_version == cdm::kHdcpVersion2_2 && resolved_queries_delivered != 1) _exit(98);
        if (mode("rejected")) {
            host->OnRejectPromise(id, cdm::kExceptionNotSupportedError, 123456,
                                 "private-untrusted-message", 25); return;
        }
        if (mode("invalid-callback")) { host->OnResolvePromise(id); return; }
        if (mode("output-query")) {
            pending = id; restricted = policy.min_hdcp_version == cdm::kHdcpVersion2_2;
            host->QueryOutputProtectionStatus(); return;
        }
        uint32_t status = policy.min_hdcp_version == cdm::kHdcpVersionNone ? 0 : 3;
        const char* explicit_status = getenv("TEST_KEY_STATUS");
        if (explicit_status) status = (uint32_t)strtoul(explicit_status, nullptr, 10);
        host->OnResolveKeyStatusPromise(id + 100, cdm::kExpired);
        if (mode("delayed")) {
            std::thread([id, status]() {
                std::this_thread::sleep_for(std::chrono::milliseconds(20));
                host->OnResolveKeyStatusPromise(id, (cdm::KeyStatus)status);
            }).detach();
        } else host->OnResolveKeyStatusPromise(id, (cdm::KeyStatus)status);
        if (mode("resolved-output-query")) host->QueryOutputProtectionStatus();
    }
    void OnQueryOutputProtectionStatus(cdm::QueryResult result, uint32_t links, uint32_t protection) override {
        if (result != cdm::kQueryFailed || links || protection) _exit(93);
        if (mode("init-output-query-blocked")) { for (;;) sleep(1); }
        if (mode("init-output-query")) { ++init_queries_delivered; return; }
        if (mode("resolved-output-query")) {
            std::this_thread::sleep_for(std::chrono::milliseconds(20)); ++resolved_queries_delivered; return;
        }
        host->OnResolveKeyStatusPromise(pending, restricted ? cdm::kOutputRestricted : cdm::kUsable);
    }
    void OnStorageId(uint32_t, const uint8_t*, uint32_t) override { _exit(94); }
    void TimerExpired(void*) override { _exit(95); }
    void Destroy() override { delete this; }
    void SetServerCertificate(uint32_t, const uint8_t*, uint32_t) override { _exit(96); }
    void CreateSessionAndGenerateRequest(uint32_t, cdm::SessionType, cdm::InitDataType, const uint8_t*, uint32_t) override { _exit(96); }
    void LoadSession(uint32_t, cdm::SessionType, const char*, uint32_t) override { _exit(96); }
    void UpdateSession(uint32_t, const char*, uint32_t, const uint8_t*, uint32_t) override { _exit(96); }
    void CloseSession(uint32_t, const char*, uint32_t) override { _exit(96); }
    void RemoveSession(uint32_t, const char*, uint32_t) override { _exit(96); }
    cdm::Status Decrypt(const cdm::InputBuffer_2&, cdm::DecryptedBlock*) override { _exit(96); }
    cdm::Status InitializeAudioDecoder(const cdm::AudioDecoderConfig_2&) override { _exit(96); }
    cdm::Status InitializeVideoDecoder(const cdm::VideoDecoderConfig_2&) override { _exit(96); }
    void DeinitializeDecoder(cdm::StreamType) override { _exit(96); }
    void ResetDecoder(cdm::StreamType) override { _exit(96); }
    cdm::Status DecryptAndDecodeFrame(const cdm::InputBuffer_2&, cdm::VideoFrame*) override { _exit(96); }
    cdm::Status DecryptAndDecodeSamples(const cdm::InputBuffer_2&, cdm::AudioFrames*) override { _exit(96); }
    void OnPlatformChallengeResponse(const cdm::PlatformChallengeResponse&) override { _exit(96); }
};
extern "C" void InitializeCdmModule_4() {}
extern "C" void* CreateCdmInstance(int version, const char*, uint32_t, GetCdmHostFunc get_host, void* data) {
    if (version != 10) return nullptr;
    host = (cdm::Host_10*)get_host(10, data);
    return host ? new Fake : nullptr;
}
'''


class PolicyProbeTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if not shutil.which('g++'):
            raise unittest.SkipTest('g++ is unavailable')
        cls.temporary = tempfile.TemporaryDirectory()
        cls.work = Path(cls.temporary.name)
        cls.binary = cls.work / 'cdmhost'
        cls.library = cls.work / 'fake-cdm.so'
        fixture = cls.work / 'fake-cdm.cpp'
        fixture.write_text(FAKE_CDM)
        common = ['g++', '-std=c++17', '-Wno-attributes', '-pthread']
        subprocess.run(common + [str(ROOT / 'src/native/cdmhost.cpp'), '-ldl',
                                '-o', str(cls.binary)], check=True)
        subprocess.run(common + ['-shared', '-fPIC', '-I', str(ROOT / 'src/native'),
                                str(fixture), '-o', str(cls.library)], check=True)

    @classmethod
    def tearDownClass(cls):
        if hasattr(cls, 'temporary'):
            cls.temporary.cleanup()

    def run_probe(self, mode=None, status=None, arguments=None, runtime=True):
        with tempfile.TemporaryDirectory() as name:
            directory = Path(name)
            ignored_store = directory / 'existing-account-store'
            ignored_store.mkdir(mode=0o700)
            marker = ignored_store / 'preserve'
            marker.write_text('unchanged')
            env = dict(os.environ)
            for key in ['NETFLIX_TV_RUNTIME_DIR', 'TEST_POLICY_MODE', 'TEST_KEY_STATUS']:
                env.pop(key, None)
            env.update(NETFLIX_TV_CDM_STORE_DIR=str(ignored_store), CDM_INIT='11')
            if runtime:
                private = directory / 'runtime'
                private.mkdir(mode=0o700)
                env['NETFLIX_TV_RUNTIME_DIR'] = str(private)
            if mode:
                env['TEST_POLICY_MODE'] = mode
            if status is not None:
                env['TEST_KEY_STATUS'] = str(status)
            args = ['--policy-probe', str(self.library)] if arguments is None else arguments
            result = subprocess.run([str(self.binary)] + args, env=env,
                                    capture_output=True, text=True, timeout=18)
            self.assertEqual(marker.read_text(), 'unchanged')
            if runtime and result.returncode != 124:
                self.assertEqual(list(private.iterdir()), [])
            self.assertNotIn('private-untrusted-message', result.stdout + result.stderr)
            self.assertNotIn('123456', result.stdout + result.stderr)
            report = json.loads(result.stdout)
            self.assertEqual(report['schemaVersion'], 1)
            self.assertEqual(report['diagnostic'], 'CDM_POLICY_PROBE')
            return result, report

    def test_exact_policies_actual_callback_status_and_private_nonpersistent_mode(self):
        result, report = self.run_probe()
        self.assertEqual(result.returncode, 0)
        self.assertFalse(report['hardwareSecureCodecs'])
        self.assertFalse(report['persistentState'])
        self.assertFalse(report['outputProtectionVerified'])
        self.assertEqual(report['outputProtectionQueries'], 0)
        self.assertEqual(report['outputProtectionCallbacksDelivered'], 0)
        self.assertEqual(report['outputProtectionEnableRequests'], 0)
        self.assertEqual(report['hostTaskBarriersCompleted'], 3)
        self.assertEqual([(p['minimumHdcpVersion'], p['keyStatus'], p['keyStatusName'])
                          for p in report['policies']],
                         [('none', 0, 'usable'), ('2.2', 3, 'output-restricted')])

    def test_key_status_mapping_preserves_all_enums_and_unknown(self):
        names = ['usable', 'internal-error', 'expired', 'output-restricted',
                 'output-downscaled', 'status-pending', 'released']
        for status, name in list(enumerate(names)) + [(255, 'unknown')]:
            with self.subTest(status=status):
                result, report = self.run_probe(status=status)
                self.assertEqual(result.returncode, 0)
                self.assertEqual(report['policies'][0]['keyStatus'], status)
                self.assertEqual(report['policies'][0]['keyStatusName'], name)

    def test_delayed_callbacks_and_honest_failed_output_query(self):
        for mode in ['delayed', 'output-query']:
            with self.subTest(mode=mode):
                result, report = self.run_probe(mode)
                self.assertEqual(result.returncode, 0)
                self.assertEqual([p['keyStatus'] for p in report['policies']], [0, 3])
                expected = 2 if mode == 'output-query' else 0
                self.assertEqual(report['outputProtectionQueries'], expected)
                self.assertEqual(report['outputProtectionCallbacksDelivered'], expected)

    def test_init_time_output_query_is_delivered_before_policy_requests(self):
        result, report = self.run_probe('init-output-query')
        self.assertEqual(result.returncode, 0)
        self.assertEqual([p['keyStatus'] for p in report['policies']], [0, 3])
        self.assertEqual(report['outputProtectionQueries'], 1)
        self.assertEqual(report['outputProtectionCallbacksDelivered'], 1)
        self.assertEqual(report['outputProtectionEnableRequests'], 1)
        self.assertFalse(report['outputProtectionVerified'])

    def test_query_after_synchronous_policy_result_precedes_next_policy_and_report(self):
        result, report = self.run_probe('resolved-output-query')
        self.assertEqual(result.returncode, 0)
        self.assertEqual(report['outputProtectionQueries'], 2)
        self.assertEqual(report['outputProtectionCallbacksDelivered'], 2)
        self.assertEqual(report['outputProtectionEnableRequests'], 0)
        self.assertEqual(report['hostTaskBarriersCompleted'], 3)

    def test_blocked_initialization_callback_has_bounded_host_barrier(self):
        result, report = self.run_probe('init-output-query-blocked')
        self.assertEqual(result.returncode, 124)
        self.assertEqual(report['error'], 'HOST_TASK_BARRIER_TIMEOUT')

    def test_rejection_omits_raw_messages_and_system_codes(self):
        result, report = self.run_probe('rejected')
        self.assertEqual(result.returncode, 2)
        for policy in report['policies']:
            self.assertEqual(policy['result'], 'rejected')
            self.assertEqual(policy['exceptionCode'], 1)
            self.assertIsNone(policy['keyStatus'])

    def test_wrong_callback_is_not_a_usable_policy(self):
        result, report = self.run_probe('invalid-callback')
        self.assertEqual(result.returncode, 2)
        self.assertTrue(all(p['result'] == 'invalid-callback' for p in report['policies']))

    def test_policy_timeout_is_bounded_and_reported(self):
        result, report = self.run_probe('timeout')
        self.assertEqual(result.returncode, 124)
        self.assertTrue(all(p['result'] == 'timeout' for p in report['policies']))

    def test_library_call_hang_has_process_deadline(self):
        result, report = self.run_probe('blocked-call')
        self.assertEqual(result.returncode, 124)
        self.assertEqual(report['error'], 'DEADLINE_EXCEEDED')

    def test_invalid_initialization_and_argument_errors_are_fixed_codes(self):
        cases = [({'mode': 'init-failed'}, 1, 'INITIALIZATION_FAILED'),
                 ({'runtime': False}, 64, 'PRIVATE_RUNTIME_DIR_REQUIRED'),
                 ({'arguments': ['--policy-probe', 'relative']}, 64, 'ABSOLUTE_CDM_LIBRARY_REQUIRED'),
                 ({'arguments': ['--policy-probe', '/no-such-cdm']}, 1, 'CDM_LIBRARY_LOAD_FAILED')]
        for options, code, error in cases:
            with self.subTest(error=error):
                result, report = self.run_probe(**options)
                self.assertEqual(result.returncode, code)
                self.assertEqual(report['error'], error)


if __name__ == '__main__':
    unittest.main()
