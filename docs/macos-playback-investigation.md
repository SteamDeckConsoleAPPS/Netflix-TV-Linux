# macOS protected-playback investigation — 2026-12-02

Status: **preview; protected playback not demonstrated**. Login and Home prove
neither content entitlement nor successful DRM playback. Host verification is an
unresolved integration question, **not an established cause of E100**.

## Runtime corrections after the branch review

The native IPC writer now suppresses `SIGPIPE` per socket on Darwin with
`SO_NOSIGPIPE`, and per send on Linux with `MSG_NOSIGNAL`. A client closing its
connection during a response must fail that response without terminating the
CDM host. Interrupted sends retry and partial sends retain their remaining bytes.
This follows Apple's [socket guidance](https://developer.apple.com/library/archive/documentation/NetworkingInternetWeb/Conceptual/NetworkingOverview/CommonPitfalls/CommonPitfalls.html).

Playback-stage counters remain exact in memory, but their private file is now
updated at most once per 250 ms during normal operation and flushed on normal
process exit. Previously every decode call and completion synchronously rewrote
the file. A forced kill can still lose the last unflushed observations. No
request, license, identifier or media payload is added to the report.

Cross-platform validation on Linux: 197 JavaScript tests passed, 5 optional tests
skipped; 11 native runtime tests and 8 mock-CDM policy tests passed. The native
tests execute the actual writer with a closed peer and the default `SIGPIPE`
handler. A separate syscall fixture exercises the Darwin option branch,
interrupted sends and partial writes. Native test linker flags now select
Darwin's built-in dynamic loader and `.dylib` fixtures where applicable.

These are runtime correctness changes, **not a demonstrated PBCS-445 fix**.
They have not been executed on macOS in this review, and do not establish
protected playback, host verification or video quality. Rebuild and repeat the
controlled Mac attempt before making a new playback claim.

## Reproducibility

The two reported E100 attempts ran an uncommitted `macos-arm64` working tree
based on tag `v0.1.0-preview.1`, commit
`f5271f2b188d57d83e07240b80364ae1d5156d61`. It would be inaccurate to describe
those executions as a clean build of that commit. There was no unique commit for
the exact historical JavaScript working tree. Subsequent instrumented attempts
must name their checkpoint commit and dirty status separately.

Actual system: macOS 27.0 (26A5368g), Apple M1, ARM64. Native Node v24.23.0
reports `darwin/arm64`. Both the C++ host executable and CDM are Mach-O ARM64.
The custom host has no independent semantic version; its identity is its source
revision plus build hash. CDM GetCdmVersion reports **4.10.3112.0**.

SHA-256 identities measured before the instrumented baseline:

| Artifact | SHA-256 |
| --- | --- |
| Development cdmhost executable | `393e72707181581d3acb161c0d6ef1be4fea6c5e7addb418cd5f015237e70080` |
| Loaded libwidevinecdm.dylib | `e1e9f6b0c77f4251542a2f49dda419c85eda88c5d9ef2721d5d594dc195a6e5f` |
| cdmhost.cpp source | `5cabb6208877f0c34793918a6e26e5a9580d7d839aebf3032bb264bc3d1f5d82` |
| CDM API header | `2499b13ed9c7c7195e3046ec48c09871b9521c61f5435e74d664c79556b54731` |

Bundling relocates and ad-hoc signs the host, so the packaged host has a different
binary hash. The CDM remains in private application data and is not modified or
included in the package. Its manifest supports module 4, interface 10, host 10/11;
our host requests interface 10 and supplies Host_10 only.

## Evidence from the repeated E100 attempt

| Stage | Observed evidence | Conclusion |
| --- | --- | --- |
| CDM loading and initialization | CDM version, Initialize callback success | Completed |
| Generate license challenge | SESSION_MESSAGE type 0, followed by session close | Completed; not a license grant |
| Manifest transaction | Service error manifest/playapi-445, reporting PBCS-445, display E100 | Request reached service and was rejected; no usable manifest observed |
| Separate license request | Not independently counted in historical logs | Unknown; do not infer zero from manifest rejection |
| CDM session update | No SESSION_UPDATE log, no KEY_STATUS_CHANGED | Not observed; no evidence of license installation |
| Protected decode | No track/video-decoder initialization or protected frame report | Not observed; protected codec and decoded resolution unknown |

The UI displayed `tvq-pb-101 (E100)`. The service error establishes a policy refusal
at the manifest transaction, not its underlying policy criterion. The welcome
preview previously decoded H.264 1920×1080; it is a separate, unprotected result.

## Platform and capability audit

The baseline preserves inherited behavior for comparison. These discrepancies
are explicitly **not corrected simultaneously with diagnostic instrumentation**:

| Declaration | Baseline value | Assessment |
| --- | --- | --- |
| Manifest/license osName | linux | Inconsistent with macOS |
| Manifest/license osVersion | 0.0.0 | Does not represent installed 27.0 |
| Manifest/license platform | 108.0.0.0 | Static inherited client metadata; not measured runtime version |
| clientVersion / UI identity overrides | 6.0065.004.911 / SHAKTI | Inherited override, not a measured native host version |
| NRDP platformSystem | Linux | Inconsistent with macOS |
| NRDP platformName / platformType | Darwin / gibbon | UI/runtime naming; Darwin here alone is not OS proof |
| friendlyName / model | GibbonLinux | Inherited software label |
| Architecture declaration | No explicit architecture field found in local adapter | Native ARM64 is proven by binaries, not a request assertion; encrypted service payload not captured |
| getDrmVersion | 18.0.0 | Hard-coded adapter value; not GetCdmVersion. Its protocol meaning needs verification before replacement |
| Video profiles | H.264 baseline/main/high, up to level 4.0 | Matches requested H.264 scope; profile names retain service's playready-h264 vocabulary while drmType is WidevineCEF |
| HEVC / Main10 | Not advertised in this run | No NVDEC probe on Mac; no HEVC playback claim |
| HDCP/output protection | hdcpVersion 0; protectedOutputVerified false | Does not claim verified protected output |
| Other capability getters | Unknown booleans default true | Overbroad inherited behavior; unsupported capabilities need explicit review |

The CDM manifest advertises AVC, VP8, VP9 and AV1, not HEVC. Advertising a CDM
codec does not establish the entire player's decode/render capability. The local
software client identifier was generated for this fresh profile; no identifier
was copied from Apple TV, a browser or another device. Its value is never logged
or changed in this investigation.

Initialize used distinctive identifier false, persistent state true, hardware
secure codecs false. Persistent state is not the same as a persistent license;
the component manifest declares persistent-license support false.

## Official host-verification contract versus hypotheses

Chromium's [Mac host-file implementation](https://chromium.googlesource.com/chromium/src/+/refs/tags/140.0.7339.83/chrome/common/media/cdm_host_file_path.cc)
supplies the Chrome framework and its accompanying Widevine `.sig`.
The [verification implementation](https://chromium.googlesource.com/chromium/src/+/HEAD/media/cdm/cdm_host_files.cc)
also supplies the CDM and its `.sig`, then calls the exported VerifyCdmHost_0.
The [API contract](https://chromium.googlesource.com/chromium/cdm/+/de15835e4369e8915bfb86744e158c847c96d936/content_decryption_module_ext.h)
uses read-only file descriptors on macOS and transfers them to the CDM. A false
return means immediate failure; true can precede asynchronous processing and
does not itself prove a playback entitlement.

Observed locally: the export exists; our host does not invoke it; the fresh
bootstrap preserves the CDM signature; no applicable custom-host Widevine
signature is supplied. Apple's ad-hoc codesign is a separate mechanism.

Not established: whether this Netflix policy refusal was caused by absent host
verification, inconsistent metadata, another client capability or an account/
content policy. Public Chromium code does not document Netflix's PBCS-445 policy
decision, nor does it provide a certified custom-host integration. Do not copy
Chrome host signatures or pass unrelated host binaries to claim verification.

## Completed controlled experiment: instrumentation-only baseline

Executed from clean commit `1ce419eb3f60d86b17efe404e4c7ae56dcb580fa`.
User confirmed E100 after one episode attempt. Host/CDM binary hashes matched
the identities above. All three source hooks were installed. Observed counters:

| Event | Count |
| --- | --- |
| MANIFEST_REQUEST_BUILT | 1 |
| MANIFEST_ACCEPTED | 0 |
| LICENSE_REQUEST_CALL | 0 |
| CDM_CREATE_CALL / CDM_CREATE_OK | 1 / 1 |
| CDM_UPDATE_CALL | 0 |
| CDM_DECRYPT_CALL | 0 |
| CDM_DECODE_CALL | 0 |
| POLICY_445 | 7 |

The seven policy observations are repeated error propagation, **not seven
manifest requests**. In this controlled attempt, the audited separate license
API was not invoked, no license was passed to UpdateSession and no native
decrypt/decode was requested. This establishes the failing stage before that
license API, while leaving the underlying service-policy criterion unknown.

The baseline procedure and prediction were:

Keep the same local profile/identifier, CDM, H.264 settings and all request
metadata. Change only diagnostics: fixed event counters for manifest construction,
manifest acceptance, license API invocation, CDM challenge/update/decrypt/decode
calls and outcomes. Hook installation is recorded explicitly; a missing hook
must not be interpreted as a zero count. No payload, identifier, URL, cookie,
token, request body, challenge or license is persisted. The supervisor discards
child stdout and stderr rather than saving potentially sensitive debug output.

Perform one episode attempt, then stop at E100. Expected result, to test rather
than assume: manifest-request count greater than zero, POLICY_445 greater than
zero, MANIFEST_ACCEPTED zero, CDM_UPDATE_CALL zero, and no decode. The decisive
unknown is LICENSE_REQUEST_CALL: zero with an installed hook establishes no
invocation of that audited license API; a positive count disproves the hypothesis
that the attempt stopped before license invocation. An API invocation alone does
not establish successful network delivery or a license grant.

## Next proposed experiment: OS metadata only

Change only the OS-description factor: replace inherited Linux OS declarations
in the adapter with the real Darwin/macOS identity and installed OS version.
First verify the service field's accepted spelling from its documented contract;
do not guess a supported-device identity. Keep clientVersion, DRM version, local
identifier, CDM, H.264 profiles, output-protection settings and host verification
identical. Use a separate commit and one attempt at the same episode.

Concrete hypothesis/prediction: PBCS-445 remains at manifest, with
MANIFEST_ACCEPTED=0 and LICENSE_REQUEST_CALL=0. If confirmed, correcting OS
description alone was insufficient. If manifest acceptance or license invocation
becomes positive, the failure moved beyond the old stage and this hypothesis is
rejected; playback is still unproven until an episode produces decoded frames
and audible playback. Neither outcome proves host verification caused E100.
This next metadata experiment has **not** been run.
