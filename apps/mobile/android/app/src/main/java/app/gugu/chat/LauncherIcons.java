package app.gugu.chat;

import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.os.Build;

import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

import static android.content.pm.PackageManager.COMPONENT_ENABLED_STATE_DEFAULT;
import static android.content.pm.PackageManager.COMPONENT_ENABLED_STATE_DISABLED;
import static android.content.pm.PackageManager.COMPONENT_ENABLED_STATE_ENABLED;
import static android.content.pm.PackageManager.DONT_KILL_APP;

/** The installed launcher declarations are the allowlist. Only the last successfully applied channel id is retained. */
final class LauncherIcons {
    private static final String PREFIX = "app.gugu.chat.launcher.Icon_";
    private static final String DEFAULT = "default";
    private static final String LAST_ICON = "id";
    private final SharedPreferences last;
    private final PackageManager packages;
    private final Intent launcher;
    private final ComponentName main;

    private LauncherIcons(Context context) {
        last = context.getSharedPreferences("gugu.launcher", Context.MODE_PRIVATE);
        packages = context.getPackageManager();
        main = new ComponentName(context, MainActivity.class);
        launcher = new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
                .setPackage(context.getPackageName());
    }

    static synchronized boolean apply(Context context, String id) {
        LauncherIcons icons = new LauncherIcons(context);
        Map<String, ComponentName> installed = icons.entries(PackageManager.MATCH_DISABLED_COMPONENTS);
        if (!installed.containsKey(id)) throw new IllegalArgumentException("Unknown application icon");
        return icons.select(installed, id);
    }

    // A new alias set starts on the stock icon. Only restore a previously applied id still in this build.
    static synchronized void afterUpdate(Context context) {
        LauncherIcons icons = new LauncherIcons(context);
        Map<String, ComponentName> installed = icons.entries(PackageManager.MATCH_DISABLED_COMPONENTS);
        String id = icons.last.getString(LAST_ICON, DEFAULT);
        icons.select(installed, installed.containsKey(id) ? id : DEFAULT);
    }

    private Map<String, ComponentName> entries(int flags) {
        Map<String, ComponentName> result = new LinkedHashMap<>();
        for (ResolveInfo match : packages.queryIntentActivities(launcher, flags)) {
            ActivityInfo info = match.activityInfo;
            ComponentName name = new ComponentName(info.packageName, info.name);
            if (name.equals(main)) {
                result.put(DEFAULT, main);
            } else if (info.name.startsWith(PREFIX) && LauncherActivity.class.getName().equals(info.targetActivity)) {
                result.put(info.name.substring(PREFIX.length(), info.name.lastIndexOf('_')), name);
            } else {
                throw new IllegalStateException("Unexpected launcher activity");
            }
        }
        return result;
    }

    private boolean select(Map<String, ComponentName> installed, String id) {
        Set<String> before = entries(0).keySet();
        if (before.equals(Collections.singleton(id))) {
            remember(id);
            return false;
        }
        try {
            change(installed, id, before);
        } catch (RuntimeException failure) {
            // Also handles a failed readback. Never remove the new entry until the old one works again.
            if (before.size() == 1) {
                try {
                    change(installed, before.iterator().next(), entries(0).keySet());
                } catch (RuntimeException rollback) {
                    failure.addSuppressed(rollback);
                }
            }
            throw failure;
        }
        remember(id);
        return true;
    }

    private void remember(String id) {
        if (id.equals(last.getString(LAST_ICON, DEFAULT))) return;
        last.edit().putString(LAST_ICON, DEFAULT.equals(id) ? null : id).apply();
    }

    private void change(Map<String, ComponentName> installed, String id, Set<String> before) {
        Map<ComponentName, Integer> changes = new LinkedHashMap<>();
        if (!before.contains(id)) changes.put(installed.get(id),
                DEFAULT.equals(id) ? COMPONENT_ENABLED_STATE_DEFAULT : COMPONENT_ENABLED_STATE_ENABLED);
        for (String old : before) {
            if (!old.equals(id)) changes.put(installed.get(old),
                    DEFAULT.equals(old) ? COMPONENT_ENABLED_STATE_DISABLED : COMPONENT_ENABLED_STATE_DEFAULT);
        }
        if (changes.isEmpty()) return;
        if (changes.containsKey(null) || changes.containsKey(main)) throw new IllegalStateException("Invalid launcher configuration");

        if (Build.VERSION.SDK_INT >= 33) {
            List<PackageManager.ComponentEnabledSetting> batch = new ArrayList<>();
            for (Map.Entry<ComponentName, Integer> change : changes.entrySet()) {
                batch.add(new PackageManager.ComponentEnabledSetting(change.getKey(), change.getValue(), DONT_KILL_APP));
            }
            packages.setComponentEnabledSettings(batch);
        } else {
            // @@@launcher-handoff - Write the destination first. A launcher may see both aliases, never zero.
            for (Map.Entry<ComponentName, Integer> change : changes.entrySet()) {
                packages.setComponentEnabledSetting(change.getKey(), change.getValue(), DONT_KILL_APP);
                if (!entries(0).containsKey(id)) throw new IllegalStateException("Launcher activation failed");
            }
        }
        if (!entries(0).keySet().equals(Collections.singleton(id))) {
            throw new IllegalStateException("Launcher change did not take effect");
        }
    }
}
