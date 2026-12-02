# Android TV port

This branch starts a native Android TV port of the project. The first APK contains a fullscreen TV launcher Activity, remote/gamepad input mapping and a local device check. **The Netflix TV runtime, sign-in and playback are not connected yet.** It does not open a WebView, a browser or another Netflix application.

## First milestone

- Android TV launcher entry, landscape fullscreen host and D-pad/button/left-stick navigation.
- Input uses the existing renderer's `KEY name down repeat` contract. Android lifecycle events stop stick repeat and release held input.
- `NativeRuntimeBridge` defines lifecycle, input and Surface ownership for the next native integration. Its current implementation explicitly remains disconnected.
- Device check queries Android `MediaDrm` Widevine availability, the reported security level and connected HDCP level when supported. It queries H.264/HEVC decoder capability tables with `MediaCodecList`.
- Device check also displays the manufacturer/model, Android/API version, supported application ABIs and actual app process bitness. It does not read serial numbers, MAC addresses, Android IDs, Netflix ESNs or build fingerprints.

The device check does not create DRM sessions, fetch provisioning or licenses, read unique device identifiers, copy account data, or infer Netflix certification or playback permission. Reported decoder sizes are not decoded-frame tests. Android documents HDCP information as informational; DRM must enforce output policy. This initial APK has no Internet permission.

## First physical test target

The selected target is an EON **SDSTB02**, reported running **Android TV 11 / API 30**, firmware **11.6.93**, security patch **2025-11-05**. These values identify the planned test environment; installation and Netflix playback have not been tested there.

The [producer's manual](https://united.cloud/EAA/SDSTB02.html) documents this model and its D-pad/OK/Back remote controls, but does not establish its Android ABI or Netflix support. The device check reads actual supported ABIs rather than inferring them from a processor model. The current Java/resource-only APK has no ABI-specific native libraries; ABI selection is needed for the subsequent renderer/runtime port.

Install the diagnostic preview normally, open **Check this device**, and record the displayed Android/API, ABIs, Widevine level and H.264/HEVC capability results. The screen does not sign in or start Netflix. A later real title playback test must establish whether the Android runtime receives a usable license on this device.

## Build

Use JDK 21, Gradle 8.14.3, Android platform 35 and Build Tools 35.0.0. The Android Gradle plugin is pinned to 8.13.0; Java source/bytecode targets 17. No NDK or external UI library is required for this milestone.

```sh
(cd android && ./gradlew :app:assembleDebug)
sh android/test/run-key-contract.sh
```

Set `ANDROID_HOME` to an installed SDK, or create an untracked `android/local.properties` containing `sdk.dir=/absolute/path/to/sdk`. The APK is generated under `android/app/build/outputs/apk/debug/`.

The pure input test runs with `javac` and `java` without an Android SDK. APK build success does not establish device, controller or playback compatibility; those require an Android TV test device or emulator.

Initial build validation on the Linux development host: `assembleDebug` and `lintDebug` completed with Android platform 35, Build Tools 35.0.0, JDK 21 and Gradle 8.14.3. The generated APK contains Java/resources only, with no Linux binaries or account data. No Android device or emulator playback test has run. The Gradle wrapper pins both its version and distribution SHA-256.

## Runtime stages

1. Port the existing SDL2/GLES3 renderer into an Android shared library and connect its Surface and controller lifecycle. Validate with the project's own synthetic scenes and frames.
2. Embed a JavaScript runtime and adapt the existing Node host. Its `vm` execution and scene/layout logic can be reused, but subprocess-based Python/Pillow helpers, Linux FIFO/supervision and desktop paths need Android/JNI replacements. Node.js Mobile is a candidate to evaluate, not an included dependency.
3. Implement Android media bridges: `MediaDrm` session/challenge/update flow, `MediaCrypto`/`MediaCodec` encrypted input, secure output Surface where required, audio clock, pause/seek and cancellation. The desktop Linux CDM `.so` and FFmpeg child-process pipeline are not an Android playback backend.
4. Validate authorized Netflix sign-in, service/client compatibility and playback on real hardware. Android's Widevine support and a device's reported L1 capability do not establish that this separate client will receive Netflix licenses or HD/UHD streams. No transferred device identities or fabricated security capabilities are planned.

## Platform references

- [Android TV application setup](https://developer.android.com/training/tv/get-started/create)
- [SDL2 Android native application integration](https://github.com/libsdl-org/SDL/blob/SDL2/docs/README-android.md)
- [Node.js Mobile API and subprocess limitations](https://github.com/nodejs-mobile/nodejs-mobile/blob/main/doc_mobile/FAQ.md)
- [Android MediaDrm and connected HDCP information](https://developer.android.com/reference/android/media/MediaDrm)
- [Android MediaCodec encrypted buffers](https://developer.android.com/reference/android/media/MediaCodec#queueSecureInputBuffer(int,int,android.media.MediaCodec.CryptoInfo,long,int))
- [Android DRM playback formats](https://developer.android.com/media/media3/exoplayer/drm)
- [Widevine device and license integration](https://developers.google.com/widevine/drm/overview)
