package com.stellarica.adstratica;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.ServerPath;
import com.stellarica.adstratica.ota.AdstraticaOtaPlugin;
import com.stellarica.adstratica.ota.OtaBundleManager;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(AdstraticaOtaPlugin.class);
        ServerPath bootServerPath = OtaBundleManager.prepareBootServerPath(this);
        if (bootServerPath != null) {
            this.bridgeBuilder.setServerPath(bootServerPath);
        }
        super.onCreate(savedInstanceState);
        OtaBundleManager.attachBootWatchdogIfNeeded(this, getBridge());
    }
}
