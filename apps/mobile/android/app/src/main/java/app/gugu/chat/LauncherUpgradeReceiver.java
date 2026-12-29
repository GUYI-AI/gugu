package app.gugu.chat;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.util.Log;

/** Repair a missing launcher before the next launch, when the web bridge cannot run yet. */
public final class LauncherUpgradeReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context context, Intent intent) {
        if (!Intent.ACTION_MY_PACKAGE_REPLACED.equals(intent.getAction())) return;
        try {
            LauncherIcons.afterUpdate(context);
        } catch (RuntimeException failure) {
            Log.e("GuguLauncher", "Could not restore launcher after package update", failure);
        }
    }
}
