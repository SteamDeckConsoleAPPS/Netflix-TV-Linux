# UHD investigation

Status: December 2, 2026. **Protected 1080p H.264 playback has been observed; Netflix 2160p playback has not.** Picture freezes remain under investigation. The detailed playback baseline and synthetic decoder tests are recorded in [Video quality](video-quality.md).

## What is established

The test PC can decode locally generated 3840 × 2160 HEVC Main and Main10 samples through NVDEC without software fallback. Those short, clear-media tests establish decoder availability through level 5.0. They do not establish protected HEVC decoding, sustained 4K performance, HDR, HDCP engagement or service authorization.

The experimental profile list therefore stops at SDR HEVC level 5.0. The output descriptor remains `videoOutput: 1, hdcpVersion: 0`. The two active displays were each 1920 × 1080 during inspection; their combined desktop is not a 3840 × 2160 output.

Windows 11 and Edge playing UHD on the same hardware is useful comparison evidence. It does not establish that the Linux application has an equivalent protected-media implementation.

## Supported browser platforms for comparison

Netflix documents UHD support for qualifying Windows systems, Safari on compatible Macs, and Chrome on qualifying Chromebook Plus devices. The Chromebook requirements include a 4K/60 Hz display path with HDCP 2.2; every active display must qualify. Its browser support table lists Linux browsers at up to 1080p. See the [browser requirements](https://help.netflix.com/en/node/30081), [Windows requirements](https://help.netflix.com/en/node/23931) and [Chromebook requirements](https://help.netflix.com/en/node/296).

These are useful reference implementations for future platform work. A browser name, CPU architecture or a Linux-based operating system does not establish that this runtime has access to the same protected-media services. This project has not reproduced either the Safari or ChromeOS protected playback path.

## Independent check in the normal Chrome browser

A local secure-context capability page was opened in the installed Chrome, separately from this application. It requested temporary, nonpersistent Widevine access and queried hypothetical policies without creating media sessions, loading Netflix, requesting licenses or playing media.

| Browser query | Observed result |
| --- | --- |
| H.264 with unspecified, software-secure crypto or software-secure decode robustness | Supported |
| H.264 with hardware-secure crypto, decode or all robustness | `NotSupportedError` |
| HEVC Main10 `hvc1.2.4.L153.B0` with software-secure decode | `NotSupportedError` |
| The tested VP9 and AV1 configurations with software-secure decode | Supported |
| Policy with no minimum HDCP | `usable` |
| Policy requiring HDCP 2.2 | `output-restricted` |

This independently reproduces the policy restriction through Chrome's own host, rather than only through our compatibility host. The queries establish support for those requested configurations, not actual codec decoding, a numeric DRM security level or Netflix UHD authorization. The [Chromium desktop output-protection proxy](https://chromium.googlesource.com/chromium/src/+/main/chrome/browser/media/output_protection_proxy.cc) itself supplies no non-ChromeOS protection-enabling backend.

The connected Linux DRM outputs also advertised no UHD mode: both connector mode lists topped out at 1920 × 1080. A final protected-UHD presentation test therefore needs an appropriate display path as well as a working protected-media implementation.

## Two independent gates in the original client

Focused static analysis of the original member client `20261127_54832` identified the following conditions. No original bundles or extracted application code are included in this repository.

| Original component | Observed condition | Consequence for this implementation |
| --- | --- | --- |
| TV UI bootstrap, factory `781973`, `getDeviceFormatCapabilities` | UHD requires an available UHD profile, the output-protection check, no applicable 4K30 restriction and the native badge predicate when supplied. | Adding codec profiles alone cannot establish UHD capability. |
| Factory `781973`, output-protection helper; enum factory `443136` | The current helper preserves a defined HDCP value of zero. It accepts version 2.2 or higher, or the distinct “not applicable” enum. | Our truthful zero fails this check. Zero must not be changed to “not applicable” or 2.2 to obtain a badge. |
| NRDJS factory `54318`, mismatch and badge helpers | Main10 level 5.0 without level 5.1 is one mismatch condition. The configured mismatch rule can suppress the badge and remove level-5 profiles for a non-panel output. | The verified level-5.0-only list can encounter a second restriction. Advertising untested level 5.1 or pretending the output is an internal panel would not implement the missing capability. |
| TV UI factories `562897` and `189584` | UHD capability feeds request classification and the resolution key. | HD-only title information is consistent with the original capability path; changing its presentation would not authorize a higher-quality stream. |

The older NRDJS `is4K` helper uses different fallback semantics for zero. It must not be substituted for the newer TV UI's explicit output-protection check.

These are source-level preconditions, not a complete explanation of the service's manifest or license decisions. No captured result establishes which additional service-side requirement currently excludes UHD.

## The current protected-media gap

In [the native host](../src/native/cdmhost.cpp):

- `EnableOutputProtection` is a no-op.
- `QueryOutputProtectionStatus` returns `kQueryFailed` with empty link/protection masks. This represents unavailable verification, not a measurement that every physical link is incapable of protection.
- `Initialize` passes `false` for `use_hw_secure_codecs`. The current pipeline has not requested or demonstrated that hardware-secure mode.
- Normal session startup remains unchanged. The separate `--policy-probe` path now retains the actual `OnResolveKeyStatusPromise` enum instead of discarding it. It does not expose a session/socket operation or alter playback capabilities.

The [public Chromium CDM contract](https://chromium.googlesource.com/chromium/cdm/+/refs/heads/main/content_decryption_module.h) defines `GetStatusForPolicy` for a hypothetical key policy and returns a key status or rejection. Its hardware-secure initialization option requires protection of keys and video buffers. Neither option is a service entitlement test. A numeric Widevine security level has not been measured here; assigning an L1/L3 label from the operating system alone would overstate the evidence.

The shipped CDM header also lacks an HEVC codec enum in its protected-video decoder interface. Clear HEVC support in FFmpeg does not supply that missing supported interface. Inventing an enum value or forwarding ciphertext after a denied CDM operation is not a decoder implementation.

## Physical output protection on the test PC

A completed read-only inspection used the DRM connector API on NVIDIA 580.178.04. DP-1 and HDMI-A-1 were connected at 1920 × 1080. Neither exposed `Content Protection`, `HDCP Content Type` or another HDCP property, including with atomic properties visible to the querying client. The inspected NVIDIA settings attribute inventory likewise exposed no matching HDCP status attribute.

This establishes **no verified physical HDCP status through the inspected interfaces**. It does not establish that the GPU, cables or displays lack HDCP support. No output mode, protection property, driver or display configuration was changed.

A further bounded review of the exact NVIDIA 580.178.04 sources, all twelve published `ctrl0073` headers, NV-CONTROL and NVML found no supported authenticated-link status/version query for this setup. Capability bits and cache-update commands do not measure an engaged link. In contrast, the [615.71.10 connector implementation](https://github.com/NVIDIA/open-gpu-kernel-modules/blob/615.71.10/kernel-open/nvidia-drm/nvidia-drm-connector.c) has actual driver-backed content-protection events and properties. NVIDIA identifies 580 as the final Linux branch for Pascal, so that newer implementation is not a supported upgrade path for the GTX 1080. See the [580 headers](https://github.com/NVIDIA/open-gpu-kernel-modules/tree/580.178.04/src/common/sdk/nvidia/inc/ctrl/ctrl0073) and [NVIDIA support policy](https://nvidia.custhelp.com/app/answers/detail/a_id/3142).

ChromeOS provides a useful architectural reference, with a separate hardware-secure CDM factory, protected decode/scanout and a device provider. Its [factory](https://chromium.googlesource.com/chromium/src/+/main/chromeos/components/cdm_factory_daemon/chromeos_cdm_factory.cc) checks Verified Access, while its [VA-API wrapper](https://chromium.googlesource.com/chromium/src/+/main/media/gpu/vaapi/vaapi_wrapper.cc) implements protected sessions only for its supported platform integration. Copying these interfaces does not supply the required provider, driver or device provisioning. No equivalent working backend has been established here.

For a driver that implements them, the [kernel connector properties](https://kernel.org/doc/html/v6.7/gpu/drm-kms.html#standard-connector-properties) distinguish requested protection from driver-confirmed `ENABLED`. Type 1 with enabled protection requires the newer HDCP path; Type 0 alone does not distinguish 1.4 from 2.2. These semantics do not demonstrate that the current NVIDIA driver exposes such a backend.

## Isolated policy diagnostic

The opt-in helper mode is `cdmhost --policy-probe /absolute/path/to/cdm.so`. It requires an existing owner-only runtime directory in `NETFLIX_TV_RUNTIME_DIR` and creates a fresh temporary subdirectory. Persistent-store and initialization overrides are ignored. It disables persistent state, distinctive identifiers and hardware-secure codecs, denies file-storage access and supplies no storage identifier. It never creates sessions, requests licenses or opens its playback socket.

The mode compares the two supported policies sequentially, with three seconds per policy, five seconds for initialization and a fifteen-second hard process deadline. Output contains fixed-schema JSON with the actual numeric status and a fixed status name; rejection messages, system codes, session data and library paths are omitted. The normal playback startup path is unchanged.

A single real diagnostic ran on December 2 in a separate user/network namespace with an empty environment and fresh private HOME/XDG directories. Core dumps were disabled. It used a separately built candidate; no binary used by the active app was replaced.

| Hypothetical minimum HDCP policy | Actual CDM result |
| --- | --- |
| None | `0`, `usable` |
| 2.2 | `3`, `output-restricted` |

The process exited successfully, produced no stderr and left no runtime files. This is a successful diagnostic of a restriction, **not successful UHD playback**. It confirms the current CDM/host combination rejects the hypothetical 2.2 policy. Because the host cannot verify the physical links and did not request hardware-secure codecs, this result does not isolate a monitor limitation, assign a security level or reveal the service's complete authorization policy.

Candidate SHA-256: `9179777481724c0082258cff51a068a85a7d7a9ca4b247c301f0412173fcf3a4`. Eight synthetic interface tests passed, including every current key-status enum, an unknown enum, delayed callbacks, rejected promises, incorrect callbacks, bounded timeouts and a blocked library call. Nine existing native runtime tests also passed. Synthetic fixtures did not load a real CDM or media; the single isolated result above is recorded separately.

## Follow-up: callback delivery, full policy matrix and software identity

A separate offline experiment exposed a measurement race: initialization can queue an output-protection callback, and a policy-only process can finish before that callback runs. The diagnostic now waits for bounded host-task barriers after initialization and after each policy, and records requested queries, delivered callbacks and protection-enable requests. These are callback counts, not physical-link verification.

The follow-up used a separate test-only copy, fresh private directories and network namespaces. No playback binary, account configuration, Netflix session or license was changed.

| Isolated test | Observed result |
| --- | --- |
| Existing software initialization; output query reports failure | No-minimum policy usable; every minimum from HDCP 1.0 through 2.3 output-restricted |
| Same initialization; simulated successful HDMI plus generic HDCP callback | Same results; one host query and one delivered callback |
| Hardware-secure codecs requested in a fresh nonpersistent instance | Initialization failed; no policy or media test followed |

The generic [Host_10 protection bit](https://chromium.googlesource.com/chromium/cdm/+/main/content_decryption_module.h) carries no HDCP version. The experiment therefore cannot describe its simulated input as verified 2.2. It shows that this input did not change the CDM's result, including for lower requested versions. The single query may be initialization/cached status; callback counts do not disclose the proprietary CDM's internal decision. Failed hardware-secure initialization in this instance does not identify a security level or establish a universal platform limit.

The application asset and installed Chrome library are byte-identical Widevine **4.10.3112.0**, SHA-256 `cd250e8177183add7029ccc3057217b978779f9c7af800c45083f3cc0139020e`. Eight copies found within the inspected software locations had that same identity. The matching manifest advertises module 4, interface 10, host versions 10/11, and VP8/VP9/H.264/AV1 codecs. HEVC is absent from that decoder advertisement; this alone does not determine authorization of the separate generic-decrypt operation.

A credential-free metadata-only check against Google's official component-update service returned `noupdate` for 4.10.3112.0. A separate zero-version query offered the same version for the selected stable Linux x86_64 profile. No component was downloaded or installed. This scopes the finding to that public update profile and time; staged/private cohorts remain unknown. The request protocol is documented in [Chromium's Omaha 3.1 specification](https://chromium.googlesource.com/chromium/src/+/main/docs/updater/protocol_3_1.md).

The diagnostic synchronization change passed **11 synthetic policy tests and 9 native-runtime tests**. The regressions cover initialization-time queries, callbacks queued after synchronous policy resolution, and a blocked callback deadline. Barriers cover previously queued work, not future timer activity.

The updated tracked-source diagnostic was then checked with the real CDM in a separate network-isolated process. It reported one output query, one delivered callback and three completed barriers; None remained usable and 2.2 remained output-restricted. It exited with code 0, no stderr and an empty private runtime directory. Candidate SHA-256: `3a4bd2bf43eaf80db944ffacd1b86e0bf078381b69a5f53bcbd1ee576a21839a`. Evidence: `ev_2b1d1ed5f2ef5286ef733642c8e7024d5acfc04514a7f5f35d5e88b11f8445c6`. One transient process lacked readable environment metadata during capture; its exact PID was absent in the subsequent cleanup check.

No title entitlement, protected HEVC decoding or UHD playback was established by these offline checks. The production 1080p path remains unchanged.

## Next steps and acceptance criteria

1. Keep failed/unknown output-protection reporting and the measured restricted result visible. No further profile or UI flag changes are justified by this diagnostic.
2. Investigate a supported driver/compositor protection backend. It must verify the complete active output path and handle protection loss. The inspected NVIDIA interfaces currently provide no verified status; if no backend is available, that limitation remains explicit.
3. Treat protected HEVC support as a separate supported-interface requirement. A working clear NVDEC decoder and a hypothetical policy query do not implement protected codec integration or hardware-secure video buffers.
4. Only after a supported protected-media path exists, compare the offer, selected representation and actual decoded dimensions in one controlled playback run. Require actual 3840 × 2160 decoded frames; badges, a 4K window, codec advertisements and upscaling are insufficient.

The production playback path does not change HDCP values, panel classification, decoder levels, license/LDL limits or service feature flags. The separate offline callback simulation above was confined to a test-only executable. It adds no claim that an unauthorized representation can be made available by changing those values.

## Static evidence anchors

The focused factory extracts were parsed as inert source for analysis. No application code was executed for these conclusions. The analysis retains semantic unknowns and is not a complete reverse engineering of either client.

| Artifact | SHA-256 | Relevant factory offsets, zero-based |
| --- | --- | --- |
| Member UI bootstrap | `1dc2eec1a85846bb4462f39dc486dae258126144ebea3a80ad116da4533ca1d1` | `443136`: 794700; `781973`: 1543143; `562897`: 1545089 |
| Member UI main | `c02d3eb8e19722356286dae9c896b1aa46ba5fe2d88582a026fc04881d6d4b98` | `189584`: 177570 |
| NRDJS source | `771380635aad435385804fa361e49a2606b9c37c6b57702351881f6737a8cdff` | `14481`: 168148; `74674`: 281737; `54318`: 1442259 |

Retained analysis records: `ev_36002f76778ad7ee22b86b651801c98b8b7d084f11896cdc168924d9a65cae2a` and `ev_c8fdc3cf105ea0bee481b590e015e0b5790b449f17890cebb293703846f8c9c1`. Raw source artifacts, account state, media, licenses and private runtime reports remain outside Git.
