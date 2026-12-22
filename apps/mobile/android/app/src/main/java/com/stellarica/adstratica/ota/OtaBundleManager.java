package com.stellarica.adstratica.ota;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebView;
import androidx.core.content.FileProvider;
import com.getcapacitor.Bridge;
import com.getcapacitor.JSObject;
import com.getcapacitor.ServerPath;
import com.getcapacitor.WebViewListener;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.UUID;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

/**
 * Two-tier self-hosted Android OTA manager for Adstratica:
 * 1) Live Web Bundle OTA: signed `web-dist.zip` download, Ed25519 + SHA-256 verification,
 *    zip-slip-safe atomic extraction, and watchdog-protected boot with automatic rollback.
 * 2) Native APK OTA: `versionCode` bump detection, signed `.apk` download, SHA-256 + Ed25519
 *    verification, and `FileProvider` package installer invocation.
 */
public final class OtaBundleManager {

    public static final String PREFS_NAME = "adstratica_ota_state";
    public static final String DEFAULT_PUBLIC_KEY_BASE64 =
        "hICogPKBvmgFcIBNjNoQaJcFzwHsNnsRK28NgoCVCmc=";

    private static final String KEY_ACTIVE_VERSION = "active_version";
    private static final String KEY_ACTIVE_PATH = "active_path";
    private static final String KEY_PENDING_VERSION = "pending_version";
    private static final String KEY_PENDING_PATH = "pending_path";
    private static final String KEY_PENDING_ATTEMPTS = "pending_attempts";
    private static final String KEY_PUBLIC_KEY_B64 = "public_key_b64";
    private static final String KEY_LAST_NATIVE_CODE = "last_native_version_code";
    private static final String KEY_ROLLBACK_VERSION = "last_rollback_version";
    private static final String KEY_ROLLBACK_REASON = "last_rollback_reason";
    private static final String KEY_ROLLBACK_AT_MS = "last_rollback_at_ms";

    private static final long BOOT_WATCHDOG_TIMEOUT_MS = 12_000L;
    private static final int MAX_ZIP_ENTRIES = 5_000;
    private static final long MAX_BUNDLE_UNCOMPRESSED_BYTES = 128L * 1024L * 1024L;
    private static final long MAX_DOWNLOAD_BYTES = 256L * 1024L * 1024L;

    private static final Handler MAIN_HANDLER = new Handler(Looper.getMainLooper());
    private static Runnable activeWatchdogTask = null;
    private static WebViewListener activeWatchdogListener = null;

    private OtaBundleManager() {}

    public static final class NativeVersionInfo {
        public final String versionName;
        public final long versionCode;

        NativeVersionInfo(String versionName, long versionCode) {
            this.versionName = versionName;
            this.versionCode = versionCode;
        }
    }

    public static NativeVersionInfo getNativeVersionInfo(Context context) {
        try {
            PackageManager pm = context.getPackageManager();
            PackageInfo info = pm.getPackageInfo(context.getPackageName(), 0);
            long code = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                ? info.getLongVersionCode()
                : info.versionCode;
            String name = info.versionName != null ? info.versionName : "0.1.0";
            return new NativeVersionInfo(name, code);
        } catch (Exception ex) {
            return new NativeVersionInfo("0.1.0", 1L);
        }
    }

    private static SharedPreferences getPrefs(Context context) {
        return context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    private static void syncCapacitorWebViewPref(Context context, String confirmedPath) {
        SharedPreferences capPrefs = context.getSharedPreferences(
            com.getcapacitor.plugin.WebView.WEBVIEW_PREFS_NAME,
            Activity.MODE_PRIVATE
        );
        SharedPreferences.Editor ed = capPrefs.edit();
        if (confirmedPath != null && !confirmedPath.isEmpty()) {
            ed.putString(com.getcapacitor.plugin.WebView.CAP_SERVER_PATH, confirmedPath);
        } else {
            ed.remove(com.getcapacitor.plugin.WebView.CAP_SERVER_PATH);
        }
        ed.commit();
    }

    private static boolean isValidBundleDir(String dirPath) {
        if (dirPath == null || dirPath.isEmpty()) {
            return false;
        }
        File dir = new File(dirPath);
        File indexHtml = new File(dir, "index.html");
        return dir.isDirectory() && indexHtml.isFile() && indexHtml.length() > 0;
    }

    /**
     * Evaluates active/pending live web bundles before Capacitor Bridge creation.
     * Automatically rolls back if a pending bundle crashed or failed to confirm healthy boot
     * on the previous launch.
     */
    public static synchronized ServerPath prepareBootServerPath(Context context) {
        SharedPreferences prefs = getPrefs(context);
        NativeVersionInfo nativeInfo = getNativeVersionInfo(context);
        long prevNativeCode = prefs.getLong(KEY_LAST_NATIVE_CODE, -1L);

        // If native APK was upgraded, reset live bundle overrides so new native assets take effect cleanly
        if (prevNativeCode != -1L && nativeInfo.versionCode > prevNativeCode) {
            prefs
                .edit()
                .remove(KEY_ACTIVE_VERSION)
                .remove(KEY_ACTIVE_PATH)
                .remove(KEY_PENDING_VERSION)
                .remove(KEY_PENDING_PATH)
                .remove(KEY_PENDING_ATTEMPTS)
                .putLong(KEY_LAST_NATIVE_CODE, nativeInfo.versionCode)
                .commit();
            syncCapacitorWebViewPref(context, null);
            return null;
        }

        if (prevNativeCode == -1L) {
            prefs.edit().putLong(KEY_LAST_NATIVE_CODE, nativeInfo.versionCode).commit();
        }

        String pendingPath = prefs.getString(KEY_PENDING_PATH, null);
        String pendingVersion = prefs.getString(KEY_PENDING_VERSION, null);
        int pendingAttempts = prefs.getInt(KEY_PENDING_ATTEMPTS, 0);

        if (pendingPath != null && !pendingPath.isEmpty()) {
            if (pendingAttempts >= 1 || !isValidBundleDir(pendingPath)) {
                // Previous attempt failed to confirm boot health -> auto-rollback!
                recordRollbackAndClearPending(
                    context,
                    pendingVersion != null ? pendingVersion : "unknown",
                    pendingPath,
                    "New web bundle failed to confirm clean boot on previous launch; rolled back automatically."
                );
            } else {
                prefs.edit().putInt(KEY_PENDING_ATTEMPTS, pendingAttempts + 1).commit();
                // Keep CAP_SERVER_PATH un-persisted until confirmBundleHealthy() succeeds
                syncCapacitorWebViewPref(context, null);
                return new ServerPath(ServerPath.PathType.BASE_PATH, pendingPath);
            }
        }

        String activePath = prefs.getString(KEY_ACTIVE_PATH, null);
        if (isValidBundleDir(activePath)) {
            syncCapacitorWebViewPref(context, activePath);
            return new ServerPath(ServerPath.PathType.BASE_PATH, activePath);
        }

        // Fallback to built-in APK assets/public
        if (activePath != null) {
            prefs.edit().remove(KEY_ACTIVE_PATH).remove(KEY_ACTIVE_VERSION).commit();
        }
        syncCapacitorWebViewPref(context, null);
        return null;
    }

    public static synchronized void attachBootWatchdogIfNeeded(Context context, Bridge bridge) {
        if (bridge == null) {
            return;
        }
        SharedPreferences prefs = getPrefs(context);
        String pendingPath = prefs.getString(KEY_PENDING_PATH, null);
        if (pendingPath == null || pendingPath.isEmpty()) {
            return;
        }
        startBootWatchdog(context, bridge);
    }

    public static synchronized void startBootWatchdog(final Context context, final Bridge bridge) {
        cancelBootWatchdog(bridge);
        if (bridge == null) {
            return;
        }

        activeWatchdogListener = new WebViewListener() {
            @Override
            public boolean onRenderProcessGone(WebView webView, RenderProcessGoneDetail detail) {
                triggerLiveRollback(context, bridge, "WebView renderer crashed while booting new bundle");
                return true;
            }
        };
        bridge.addWebViewListener(activeWatchdogListener);

        activeWatchdogTask = () ->
            triggerLiveRollback(
                context,
                bridge,
                "Bundle boot watchdog timed out before React shell reported healthy mount"
            );
        MAIN_HANDLER.postDelayed(activeWatchdogTask, BOOT_WATCHDOG_TIMEOUT_MS);
    }

    private static synchronized void cancelBootWatchdog(Bridge bridge) {
        if (activeWatchdogTask != null) {
            MAIN_HANDLER.removeCallbacks(activeWatchdogTask);
            activeWatchdogTask = null;
        }
        if (activeWatchdogListener != null && bridge != null) {
            bridge.removeWebViewListener(activeWatchdogListener);
            activeWatchdogListener = null;
        }
    }

    private static synchronized void recordRollbackAndClearPending(
        Context context,
        String failedVersion,
        String failedPath,
        String reason
    ) {
        SharedPreferences prefs = getPrefs(context);
        prefs
            .edit()
            .remove(KEY_PENDING_PATH)
            .remove(KEY_PENDING_VERSION)
            .remove(KEY_PENDING_ATTEMPTS)
            .putString(KEY_ROLLBACK_VERSION, failedVersion)
            .putString(KEY_ROLLBACK_REASON, reason)
            .putLong(KEY_ROLLBACK_AT_MS, System.currentTimeMillis())
            .commit();

        String activePath = prefs.getString(KEY_ACTIVE_PATH, null);
        syncCapacitorWebViewPref(context, isValidBundleDir(activePath) ? activePath : null);

        if (failedPath != null && (activePath == null || !failedPath.equals(activePath))) {
            deleteRecursively(new File(failedPath));
        }
    }

    public static synchronized void triggerLiveRollback(
        final Context context,
        final Bridge bridge,
        final String reason
    ) {
        cancelBootWatchdog(bridge);
        SharedPreferences prefs = getPrefs(context);
        String pendingPath = prefs.getString(KEY_PENDING_PATH, null);
        String pendingVersion = prefs.getString(KEY_PENDING_VERSION, null);

        if (pendingPath != null && !pendingPath.isEmpty()) {
            recordRollbackAndClearPending(
                context,
                pendingVersion != null ? pendingVersion : "unknown",
                pendingPath,
                reason
            );
        } else {
            String activePath = prefs.getString(KEY_ACTIVE_PATH, null);
            String activeVer = prefs.getString(KEY_ACTIVE_VERSION, "active");
            prefs
                .edit()
                .remove(KEY_ACTIVE_PATH)
                .remove(KEY_ACTIVE_VERSION)
                .putString(KEY_ROLLBACK_VERSION, activeVer)
                .putString(KEY_ROLLBACK_REASON, reason)
                .putLong(KEY_ROLLBACK_AT_MS, System.currentTimeMillis())
                .commit();
            syncCapacitorWebViewPref(context, null);
            if (activePath != null) {
                deleteRecursively(new File(activePath));
            }
        }

        final String fallbackPath = prefs.getString(KEY_ACTIVE_PATH, null);
        if (bridge != null) {
            MAIN_HANDLER.post(() -> {
                if (isValidBundleDir(fallbackPath)) {
                    bridge.setServerBasePath(fallbackPath);
                } else {
                    bridge.setServerAssetPath(Bridge.DEFAULT_WEB_ASSET_DIR);
                }
            });
        }
    }

    public static synchronized JSObject confirmBundleHealthy(Context context, Bridge bridge) {
        cancelBootWatchdog(bridge);
        SharedPreferences prefs = getPrefs(context);
        String pendingPath = prefs.getString(KEY_PENDING_PATH, null);
        String pendingVer = prefs.getString(KEY_PENDING_VERSION, null);
        String oldActivePath = prefs.getString(KEY_ACTIVE_PATH, null);

        boolean promoted = false;
        if (pendingPath != null && isValidBundleDir(pendingPath)) {
            prefs
                .edit()
                .putString(KEY_ACTIVE_PATH, pendingPath)
                .putString(KEY_ACTIVE_VERSION, pendingVer != null ? pendingVer : "unknown")
                .remove(KEY_PENDING_PATH)
                .remove(KEY_PENDING_VERSION)
                .remove(KEY_PENDING_ATTEMPTS)
                .commit();
            syncCapacitorWebViewPref(context, pendingPath);
            promoted = true;

            if (oldActivePath != null && !oldActivePath.equals(pendingPath)) {
                deleteRecursively(new File(oldActivePath));
            }
        }

        JSObject res = getStatusJson(context);
        res.put("promoted", promoted);
        return res;
    }

    public static synchronized JSObject getStatusJson(Context context) {
        SharedPreferences prefs = getPrefs(context);
        NativeVersionInfo nativeInfo = getNativeVersionInfo(context);
        String activeVer = prefs.getString(KEY_ACTIVE_VERSION, null);
        String activePath = prefs.getString(KEY_ACTIVE_PATH, null);
        String pendingVer = prefs.getString(KEY_PENDING_VERSION, null);
        String rollbackVer = prefs.getString(KEY_ROLLBACK_VERSION, null);
        String rollbackReason = prefs.getString(KEY_ROLLBACK_REASON, null);
        long rollbackAt = prefs.getLong(KEY_ROLLBACK_AT_MS, 0L);

        boolean canInstall = true;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            canInstall = context.getPackageManager().canRequestPackageInstalls();
        }

        JSObject out = new JSObject();
        out.put("nativeVersionName", nativeInfo.versionName);
        out.put("nativeVersionCode", nativeInfo.versionCode);
        out.put("activeBundleVersion", isValidBundleDir(activePath) ? activeVer : null);
        out.put("pendingBundleVersion", pendingVer);
        out.put("usingLiveBundle", isValidBundleDir(activePath) || pendingVer != null);
        out.put("canInstallPackages", canInstall);
        out.put(
            "publicKeyBase64",
            prefs.getString(KEY_PUBLIC_KEY_B64, DEFAULT_PUBLIC_KEY_BASE64)
        );

        if (rollbackVer != null && rollbackAt > 0L) {
            JSObject rb = new JSObject();
            rb.put("version", rollbackVer);
            rb.put("reason", rollbackReason != null ? rollbackReason : "");
            rb.put("timestampMs", rollbackAt);
            out.put("lastRollback", rb);
        } else {
            out.put("lastRollback", JSObject.NULL);
        }
        return out;
    }

    private static byte[] downloadBytesWithLimit(String urlString, String authHeader)
        throws IOException {
        URL url = new URL(urlString);
        String proto = url.getProtocol().toLowerCase();
        if (!"https".equals(proto) && !"http".equals(proto)) {
            throw new IOException("Unsupported OTA download protocol: " + proto);
        }

        HttpURLConnection conn = (HttpURLConnection) url.openConnection();
        conn.setConnectTimeout(15_000);
        conn.setReadTimeout(60_000);
        conn.setInstanceFollowRedirects(true);
        conn.setRequestMethod("GET");
        if (authHeader != null && !authHeader.trim().isEmpty()) {
            conn.setRequestProperty("Authorization", authHeader.trim());
        }

        try {
            int code = conn.getResponseCode();
            if (code < 200 || code >= 300) {
                throw new IOException("OTA download failed with HTTP " + code);
            }
            try (
                InputStream in = conn.getInputStream();
                ByteArrayOutputStream out = new ByteArrayOutputStream()
            ) {
                byte[] buf = new byte[32 * 1024];
                long total = 0;
                int read;
                while ((read = in.read(buf)) != -1) {
                    total += read;
                    if (total > MAX_DOWNLOAD_BYTES) {
                        throw new IOException("OTA artifact exceeds safety size cap");
                    }
                    out.write(buf, 0, read);
                }
                return out.toByteArray();
            }
        } finally {
            conn.disconnect();
        }
    }

    private static void extractZipSafely(byte[] zipBytes, File destDir) throws IOException {
        if (!destDir.mkdirs() && !destDir.isDirectory()) {
            throw new IOException("Failed to create staging directory");
        }
        String canonicalDest = destDir.getCanonicalPath() + File.separator;
        int entriesCount = 0;
        long totalBytes = 0L;

        try (
            ZipInputStream zis = new ZipInputStream(new java.io.ByteArrayInputStream(zipBytes))
        ) {
            ZipEntry entry;
            byte[] buffer = new byte[16 * 1024];
            while ((entry = zis.getNextEntry()) != null) {
                entriesCount++;
                if (entriesCount > MAX_ZIP_ENTRIES) {
                    throw new IOException("Web bundle ZIP exceeds maximum allowed entry count");
                }
                String rawName = entry.getName().replace('\\', '/');
                while (rawName.startsWith("/")) {
                    rawName = rawName.substring(1);
                }
                if (rawName.isEmpty() || rawName.contains("..")) {
                    throw new IOException("Blocked unsafe path in web bundle ZIP: " + entry.getName());
                }

                File outFile = new File(destDir, rawName);
                String canonicalOut = outFile.getCanonicalPath();
                if (!canonicalOut.startsWith(canonicalDest)) {
                    throw new IOException("Blocked Zip-Slip traversal entry: " + entry.getName());
                }

                if (entry.isDirectory()) {
                    if (!outFile.mkdirs() && !outFile.isDirectory()) {
                        throw new IOException("Failed creating bundle directory: " + rawName);
                    }
                    continue;
                }

                File parent = outFile.getParentFile();
                if (parent != null && !parent.exists() && !parent.mkdirs()) {
                    throw new IOException("Failed creating parent directory for: " + rawName);
                }

                try (FileOutputStream fos = new FileOutputStream(outFile)) {
                    int len;
                    while ((len = zis.read(buffer)) != -1) {
                        totalBytes += len;
                        if (totalBytes > MAX_BUNDLE_UNCOMPRESSED_BYTES) {
                            throw new IOException("Web bundle uncompressed size exceeds 128 MiB limit");
                        }
                        fos.write(buffer, 0, len);
                    }
                }
                zis.closeEntry();
            }
        }
    }

    /**
     * Downloads, verifies (SHA-256 + Ed25519), atomically stages, and activates a live web bundle.
     */
    public static JSObject downloadAndApplyWebBundle(
        final Context context,
        final Bridge bridge,
        String downloadUrl,
        String version,
        String expectedSha256,
        String ed25519Signature,
        String publicKeyOverride,
        long minNativeVersionCode,
        String authHeader
    ) throws IOException {
        if (ed25519Signature == null || ed25519Signature.trim().isEmpty()) {
            throw new SecurityException("Unsigned web bundle rejected: Ed25519 signature is mandatory");
        }
        if (expectedSha256 == null || expectedSha256.trim().length() != 64) {
            throw new SecurityException("Web bundle rejected: valid SHA-256 checksum is mandatory");
        }

        NativeVersionInfo nativeInfo = getNativeVersionInfo(context);
        if (minNativeVersionCode > nativeInfo.versionCode) {
            throw new IllegalStateException(
                "Web bundle requires native versionCode >= " +
                minNativeVersionCode +
                " (installed: " +
                nativeInfo.versionCode +
                "). Install the native APK update first."
            );
        }

        SharedPreferences prefs = getPrefs(context);
        String effectivePubKey = (publicKeyOverride != null && !publicKeyOverride.trim().isEmpty())
            ? publicKeyOverride.trim()
            : prefs.getString(KEY_PUBLIC_KEY_B64, DEFAULT_PUBLIC_KEY_BASE64);

        byte[] zipBytes = downloadBytesWithLimit(downloadUrl, authHeader);

        if (!Ed25519Verifier.verifySha256Hex(zipBytes, expectedSha256)) {
            throw new SecurityException("Web bundle SHA-256 checksum verification failed");
        }
        if (!Ed25519Verifier.verifyBase64(effectivePubKey, zipBytes, ed25519Signature)) {
            throw new SecurityException("Web bundle Ed25519 signature verification failed");
        }

        File otaRoot = new File(context.getFilesDir(), "adstratica_ota");
        File stagingRoot = new File(otaRoot, "staging");
        File bundlesRoot = new File(otaRoot, "bundles");
        stagingRoot.mkdirs();
        bundlesRoot.mkdirs();

        String safeVer = version.replaceAll("[^0-9A-Za-z._-]", "_");
        File stageDir = new File(stagingRoot, "stage_" + safeVer + "_" + UUID.randomUUID());
        File targetDir = new File(bundlesRoot, "v_" + safeVer + "_" + System.currentTimeMillis());

        try {
            extractZipSafely(zipBytes, stageDir);

            // Handle optional single top-level directory inside web-dist.zip
            File effectiveStage = stageDir;
            if (!new File(stageDir, "index.html").isFile()) {
                File[] children = stageDir.listFiles();
                if (
                    children != null &&
                    children.length == 1 &&
                    children[0].isDirectory() &&
                    new File(children[0], "index.html").isFile()
                ) {
                    effectiveStage = children[0];
                }
            }

            if (!new File(effectiveStage, "index.html").isFile()) {
                throw new IOException("Extracted web bundle is missing root index.html");
            }

            if (!effectiveStage.renameTo(targetDir)) {
                copyDirectory(effectiveStage, targetDir);
            }
        } finally {
            deleteRecursively(stageDir);
        }

        synchronized (OtaBundleManager.class) {
            if (publicKeyOverride != null && !publicKeyOverride.trim().isEmpty()) {
                prefs.edit().putString(KEY_PUBLIC_KEY_B64, effectivePubKey).commit();
            }
            prefs
                .edit()
                .putString(KEY_PENDING_VERSION, version)
                .putString(KEY_PENDING_PATH, targetDir.getAbsolutePath())
                .putInt(KEY_PENDING_ATTEMPTS, 1)
                .commit();

            // Do not persist CAP_SERVER_PATH until React confirms healthy mount
            syncCapacitorWebViewPref(context, null);
            startBootWatchdog(context, bridge);
        }

        if (bridge != null) {
            final String newPath = targetDir.getAbsolutePath();
            MAIN_HANDLER.post(() -> bridge.setServerBasePath(newPath));
        }

        JSObject out = getStatusJson(context);
        out.put("stagedVersion", version);
        out.put("stagedPath", targetDir.getAbsolutePath());
        return out;
    }

    /**
     * Downloads signed native APK, verifies SHA-256 + Ed25519 signature, and launches Android's
     * package installer via FileProvider (`REQUEST_INSTALL_PACKAGES`).
     */
    public static JSObject downloadAndTriggerApkInstall(
        Context context,
        String downloadUrl,
        String version,
        long targetVersionCode,
        String expectedSha256,
        String ed25519Signature,
        String publicKeyOverride,
        String authHeader
    ) throws IOException {
        if (expectedSha256 == null || expectedSha256.trim().length() != 64) {
            throw new SecurityException("Native APK rejected: valid SHA-256 checksum is mandatory");
        }
        if (ed25519Signature == null || ed25519Signature.trim().isEmpty()) {
            throw new SecurityException("Unsigned native APK rejected: Ed25519 signature is mandatory");
        }

        NativeVersionInfo currentNative = getNativeVersionInfo(context);
        if (targetVersionCode <= currentNative.versionCode) {
            throw new IllegalArgumentException(
                "Target APK versionCode (" +
                targetVersionCode +
                ") is not newer than installed versionCode (" +
                currentNative.versionCode +
                ")"
            );
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            if (!context.getPackageManager().canRequestPackageInstalls()) {
                openManageUnknownAppSources(context);
                JSObject perm = new JSObject();
                perm.put("status", "permission_required");
                perm.put(
                    "message",
                    "Grant 'Install unknown apps' permission for Adstratica, then tap Install APK again."
                );
                return perm;
            }
        }

        SharedPreferences prefs = getPrefs(context);
        String effectivePubKey = (publicKeyOverride != null && !publicKeyOverride.trim().isEmpty())
            ? publicKeyOverride.trim()
            : prefs.getString(KEY_PUBLIC_KEY_B64, DEFAULT_PUBLIC_KEY_BASE64);

        byte[] apkBytes = downloadBytesWithLimit(downloadUrl, authHeader);

        if (!Ed25519Verifier.verifySha256Hex(apkBytes, expectedSha256)) {
            throw new SecurityException("Native APK SHA-256 checksum verification failed");
        }
        if (!Ed25519Verifier.verifyBase64(effectivePubKey, apkBytes, ed25519Signature)) {
            throw new SecurityException("Native APK Ed25519 signature verification failed");
        }

        File apkDir = new File(context.getCacheDir(), "ota_apks");
        if (!apkDir.exists() && !apkDir.mkdirs()) {
            throw new IOException("Failed to create APK staging cache directory");
        }

        // Purge older staged APKs
        File[] existing = apkDir.listFiles();
        if (existing != null) {
            for (File f : existing) {
                f.delete();
            }
        }

        String safeVer = version.replaceAll("[^0-9A-Za-z._-]", "_");
        File partFile = new File(apkDir, "adstratica-" + safeVer + ".apk.part");
        File finalApk = new File(apkDir, "adstratica-" + safeVer + ".apk");

        try (FileOutputStream fos = new FileOutputStream(partFile)) {
            fos.write(apkBytes);
            fos.getFD().sync();
        }
        if (!partFile.renameTo(finalApk)) {
            throw new IOException("Failed to finalize staged APK file");
        }

        Uri apkUri = FileProvider.getUriForFile(
            context,
            context.getPackageName() + ".fileprovider",
            finalApk
        );

        Intent installIntent = new Intent(Intent.ACTION_VIEW);
        installIntent.setDataAndType(apkUri, "application/vnd.android.package-archive");
        installIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        installIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        context.startActivity(installIntent);

        JSObject out = new JSObject();
        out.put("status", "installer_launched");
        out.put("version", version);
        out.put("versionCode", targetVersionCode);
        out.put("contentUri", apkUri.toString());
        return out;
    }

    public static void openManageUnknownAppSources(Context context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Intent intent = new Intent(
                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:" + context.getPackageName())
            );
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            context.startActivity(intent);
        }
    }

    private static void copyDirectory(File src, File dst) throws IOException {
        if (src.isDirectory()) {
            if (!dst.exists() && !dst.mkdirs()) {
                throw new IOException("Failed creating directory: " + dst);
            }
            File[] children = src.listFiles();
            if (children != null) {
                for (File child : children) {
                    copyDirectory(child, new File(dst, child.getName()));
                }
            }
        } else {
            try (
                FileInputStream in = new FileInputStream(src);
                FileOutputStream out = new FileOutputStream(dst)
            ) {
                byte[] buf = new byte[16 * 1024];
                int r;
                while ((r = in.read(buf)) != -1) {
                    out.write(buf, 0, r);
                }
            }
        }
    }

    private static void deleteRecursively(File target) {
        if (target == null || !target.exists()) {
            return;
        }
        if (target.isDirectory()) {
            File[] children = target.listFiles();
            if (children != null) {
                for (File c : children) {
                    deleteRecursively(c);
                }
            }
        }
        target.delete();
    }
}
