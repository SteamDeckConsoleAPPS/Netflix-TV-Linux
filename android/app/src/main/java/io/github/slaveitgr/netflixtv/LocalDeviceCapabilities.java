package io.github.slaveitgr.netflixtv;

import android.media.MediaCodecInfo;
import android.media.MediaCodecList;
import android.media.MediaDrm;
import android.os.Build;
import java.util.UUID;

/** Local public capability queries only: no sessions, provisioning, licenses or unique identifiers. */
final class LocalDeviceCapabilities {
    private static final UUID WIDEVINE = new UUID(0xedef8ba979d64aceL, 0xa3c827dcd51d21edL);
    private LocalDeviceCapabilities() { }

    static String query() {
        return device() + "\n\n" + widevine() + "\n\n" + decoder("H.264", "video/avc") + "\n\n"
                + decoder("HEVC", "video/hevc")
                + "\n\nThese are device-reported capabilities, not a playback test. Size support may come from different decoders; secure playback has not been exercised. These results do not establish Netflix compatibility, certification, HD, HDR or 4K permission. HDCP is informational; DRM enforces output policy.";
    }

    private static String device() {
        StringBuilder abis = new StringBuilder();
        for (String abi : Build.SUPPORTED_ABIS) {
            if (abis.length() > 0) abis.append(", ");
            abis.append(label(abi));
            if (abis.length() >= 160) break;
        }
        return "Manufacturer: " + label(Build.MANUFACTURER) + "\nModel: " + label(Build.MODEL)
                + "\nAndroid: " + label(Build.VERSION.RELEASE) + " (API " + Build.VERSION.SDK_INT + ")"
                + "\nSupported ABIs: " + (abis.length() == 0 ? "unknown" : abis)
                + "\nApp process: " + (android.os.Process.is64Bit() ? "64-bit" : "32-bit");
    }

    private static String label(String value) {
        if (value == null) return "unknown";
        String cleaned = value.replaceAll("[\\p{Cntrl}]", "").trim();
        return cleaned.isEmpty() ? "unknown" : cleaned.substring(0, Math.min(80, cleaned.length()));
    }

    private static String widevine() {
        MediaDrm drm = null;
        try {
            if (!MediaDrm.isCryptoSchemeSupported(WIDEVINE)) return "Widevine: unavailable";
            drm = new MediaDrm(WIDEVINE);
            String level = "unknown";
            try {
                String reported = drm.getPropertyString("securityLevel");
                if ("L1".equals(reported) || "L2".equals(reported) || "L3".equals(reported)) level = reported;
            } catch (RuntimeException ignored) { }
            String hdcp = "not queried on Android API below 28";
            if (Build.VERSION.SDK_INT >= 28) {
                try { hdcp = hdcpName(drm.getConnectedHdcpLevel()); }
                catch (RuntimeException ignored) { hdcp = "unknown"; }
            }
            return "Widevine: available\nReported security level: " + level + "\nConnected HDCP: " + hdcp;
        } catch (Exception ignored) {
            return "Widevine: query unavailable";
        } finally {
            if (drm != null) try { drm.release(); } catch (RuntimeException ignored) { }
        }
    }

    private static String hdcpName(int level) {
        return switch (level) {
            case MediaDrm.HDCP_NONE -> "none";
            case MediaDrm.HDCP_V1 -> "1.0";
            case MediaDrm.HDCP_V2 -> "2.0 Type 1";
            case MediaDrm.HDCP_V2_1 -> "2.1 Type 1";
            case MediaDrm.HDCP_V2_2 -> "2.2 Type 1";
            case MediaDrm.HDCP_V2_3 -> "2.3 Type 1";
            case MediaDrm.HDCP_NO_DIGITAL_OUTPUT -> "no digital output reported";
            default -> "unknown";
        };
    }

    private static String decoder(String label, String mime) {
        boolean available = false, secure = false, hd = false, fullHd = false, uhd = false;
        try {
            for (MediaCodecInfo info : new MediaCodecList(MediaCodecList.ALL_CODECS).getCodecInfos()) {
                if (info.isEncoder()) continue;
                for (String type : info.getSupportedTypes()) {
                    if (!mime.equalsIgnoreCase(type)) continue;
                    try {
                        MediaCodecInfo.CodecCapabilities caps = info.getCapabilitiesForType(type);
                        available = true;
                        secure |= caps.isFeatureSupported(MediaCodecInfo.CodecCapabilities.FEATURE_SecurePlayback);
                        MediaCodecInfo.VideoCapabilities video = caps.getVideoCapabilities();
                        if (video != null) {
                            hd |= video.isSizeSupported(1280, 720);
                            fullHd |= video.isSizeSupported(1920, 1080);
                            uhd |= video.isSizeSupported(3840, 2160);
                        }
                    } catch (RuntimeException ignored) { }
                }
            }
        } catch (RuntimeException ignored) {
            return label + ": query unavailable";
        }
        if (!available) return label + ": no decoder reported";
        return label + ": decoder available\nSecure-playback feature reported: " + yesNo(secure)
                + "\nReported frame sizes: 720p " + yesNo(hd) + ", 1080p " + yesNo(fullHd) + ", 2160p " + yesNo(uhd);
    }

    private static String yesNo(boolean value) { return value ? "yes" : "no"; }
}
