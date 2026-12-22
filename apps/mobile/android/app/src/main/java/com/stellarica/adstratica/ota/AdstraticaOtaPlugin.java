package com.stellarica.adstratica.ota;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

@CapacitorPlugin(name = "AdstraticaOta")
public class AdstraticaOtaPlugin extends Plugin {

    private final ExecutorService executor = Executors.newSingleThreadExecutor();

    @PluginMethod
    public void getStatus(PluginCall call) {
        call.resolve(OtaBundleManager.getStatusJson(getContext()));
    }

    @PluginMethod
    public void confirmBundleHealthy(PluginCall call) {
        JSObject result = OtaBundleManager.confirmBundleHealthy(getContext(), getBridge());
        call.resolve(result);
    }

    @PluginMethod
    public void applyWebBundle(final PluginCall call) {
        final String url = call.getString("url");
        final String version = call.getString("version");
        final String sha256 = call.getString("sha256");
        final String signature = call.getString("ed25519Signature");
        final String publicKeyBase64 = call.getString("publicKeyBase64");
        final String authHeader = call.getString("authHeader");
        final int minNativeCode = call.getInt("minNativeVersionCode", 1);

        if (url == null || url.trim().isEmpty()) {
            call.reject("Missing web bundle download URL", "MISSING_URL");
            return;
        }
        if (version == null || version.trim().isEmpty()) {
            call.reject("Missing web bundle version", "MISSING_VERSION");
            return;
        }

        executor.execute(() -> {
            try {
                JSObject res = OtaBundleManager.downloadAndApplyWebBundle(
                    getContext(),
                    getBridge(),
                    url.trim(),
                    version.trim(),
                    sha256,
                    signature,
                    publicKeyBase64,
                    minNativeCode,
                    authHeader
                );
                call.resolve(res);
            } catch (SecurityException secEx) {
                call.reject(secEx.getMessage(), "VERIFICATION_FAILED", secEx);
            } catch (Exception ex) {
                call.reject(
                    ex.getMessage() != null ? ex.getMessage() : "Failed to apply live web bundle",
                    "APPLY_FAILED",
                    ex
                );
            }
        });
    }

    @PluginMethod
    public void rollbackWebBundle(PluginCall call) {
        String reason = call.getString("reason", "Manual rollback requested by user");
        OtaBundleManager.triggerLiveRollback(getContext(), getBridge(), reason);
        call.resolve(OtaBundleManager.getStatusJson(getContext()));
    }

    @PluginMethod
    public void downloadAndInstallApk(final PluginCall call) {
        final String url = call.getString("url");
        final String version = call.getString("version");
        final Integer versionCodeObj = call.getInt("versionCode");
        final String sha256 = call.getString("sha256");
        final String signature = call.getString("ed25519Signature");
        final String publicKeyBase64 = call.getString("publicKeyBase64");
        final String authHeader = call.getString("authHeader");

        if (url == null || url.trim().isEmpty()) {
            call.reject("Missing APK download URL", "MISSING_URL");
            return;
        }
        if (version == null || version.trim().isEmpty() || versionCodeObj == null) {
            call.reject("Missing APK version or versionCode", "MISSING_VERSION");
            return;
        }

        executor.execute(() -> {
            try {
                JSObject res = OtaBundleManager.downloadAndTriggerApkInstall(
                    getContext(),
                    url.trim(),
                    version.trim(),
                    versionCodeObj.longValue(),
                    sha256,
                    signature,
                    publicKeyBase64,
                    authHeader
                );
                call.resolve(res);
            } catch (SecurityException secEx) {
                call.reject(secEx.getMessage(), "VERIFICATION_FAILED", secEx);
            } catch (Exception ex) {
                call.reject(
                    ex.getMessage() != null ? ex.getMessage() : "Failed to install APK update",
                    "APK_INSTALL_FAILED",
                    ex
                );
            }
        });
    }

    @PluginMethod
    public void openUnknownSourcesSettings(PluginCall call) {
        OtaBundleManager.openManageUnknownAppSources(getContext());
        call.resolve();
    }

    @Override
    protected void handleOnDestroy() {
        executor.shutdownNow();
        super.handleOnDestroy();
    }
}
