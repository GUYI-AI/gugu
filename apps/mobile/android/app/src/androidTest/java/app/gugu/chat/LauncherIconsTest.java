package app.gugu.chat;

import android.app.Instrumentation;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.net.Uri;

import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;

import org.junit.Assume;
import org.junit.Test;
import org.junit.runner.RunWith;

import java.util.List;

import static org.junit.Assert.*;

@RunWith(AndroidJUnit4.class)
public class LauncherIconsTest {
    private final Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
    private final PackageManager pm = context.getPackageManager();
    private final ComponentName main = new ComponentName(context, MainActivity.class);
    private final Intent launch = new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
            .setPackage(context.getPackageName());

    private ActivityInfo onlyLauncher() {
        List<ResolveInfo> items = pm.queryIntentActivities(launch, 0);
        assertEquals("one enabled launcher", 1, items.size());
        ActivityInfo info = items.get(0).activityInfo;
        if (info.targetActivity == null) assertEquals(main.getClassName(), info.name);
        else assertEquals(LauncherActivity.class.getName(), info.targetActivity);
        assertEquals(new ComponentName(context.getPackageName(), info.name),
                pm.getLaunchIntentForPackage(context.getPackageName()).getComponent());
        return info;
    }

    private void assertRoutes() throws Exception {
        assertTrue(pm.getActivityInfo(main, 0).enabled);
        assertEquals(PackageManager.COMPONENT_ENABLED_STATE_DEFAULT, pm.getComponentEnabledSetting(main));
        assertEquals(ActivityInfo.LAUNCH_SINGLE_TASK, pm.getActivityInfo(main, 0).launchMode);
        String scheme = context.getPackageName().endsWith(".beta") ? "gugu-beta" : "gugu";
        Intent link = new Intent(Intent.ACTION_VIEW, Uri.parse(scheme + "://chat/sample"))
                .addCategory(Intent.CATEGORY_BROWSABLE).setPackage(context.getPackageName());
        assertEquals(main, link.resolveActivity(pm));
        assertEquals(main, new Intent("app.gugu.chat.OPEN_PUSH").setPackage(context.getPackageName()).resolveActivity(pm));
        assertEquals(main, new Intent(Intent.ACTION_SEND).setType("text/plain")
                .setPackage(context.getPackageName()).resolveActivity(pm));
        Intent notification = ChatConversationNotifications.openIntent(context, "synthetic", "chat");
        assertEquals(main, notification.getComponent());
        assertEquals("chat", notification.getStringExtra(ChatConversationNotifications.EXTRA_CHAT_ID));
    }

    @Test public void packagedLaunchersKeepTheOriginalActivityAndRoutes() throws Exception {
        ActivityInfo initial = onlyLauncher();
        List<ResolveInfo> installed = pm.queryIntentActivities(launch, PackageManager.MATCH_DISABLED_COMPONENTS);
        String original = id(initial);
        // Optional cross-APK check: verify the upgrade before any write, then stage the next upgrade.
        String expected = InstrumentationRegistry.getArguments().getString("expectedLauncher");
        String next = InstrumentationRegistry.getArguments().getString("nextLauncherId");
        if (expected != null) assertEquals(expected, initial.name);
        if (next != null) assertEquals("app.gugu.chat.beta", context.getPackageName());
        String missing = "missing";
        while (hasLauncher(installed, missing)) missing += "x";
        try {
            assertRoutes();
            if (installed.size() == 1) assertEquals(main.getClassName(), initial.name);
            for (ResolveInfo candidate : installed) {
                ActivityInfo entry = candidate.activityInfo;
                LauncherIcons.apply(context, id(entry));
                assertEquals(entry.name, onlyLauncher().name);
                assertFalse(LauncherIcons.apply(context, id(entry)));
                LauncherIcons.afterUpdate(context);
                assertEquals(entry.name, onlyLauncher().name);
                assertRoutes();
                for (String unknown : new String[] { null, "", "auto", "../default", "not-an-icon", missing }) {
                    assertThrows(IllegalArgumentException.class, () -> LauncherIcons.apply(context, unknown));
                    assertEquals(entry.name, onlyLauncher().name);
                }
            }
            LauncherIcons.apply(context, "default");
            assertEquals("default", id(onlyLauncher()));
            assertRoutes();
        } finally {
            LauncherIcons.apply(context, original);
        }
        if (next != null) {
            LauncherIcons.apply(context, next);
            assertEquals(next, id(onlyLauncher()));
        }
    }

    private boolean hasLauncher(List<ResolveInfo> installed, String value) {
        return installed.stream().anyMatch(entry -> value.equals(id(entry.activityInfo)));
    }

    @Test public void switchingWhileRunningKeepsTheTaskAndRepairsAnInterruptedHandoff() throws Exception {
        List<ResolveInfo> installed = pm.queryIntentActivities(launch, PackageManager.MATCH_DISABLED_COMPONENTS);
        Assume.assumeTrue("needs a channel fixture", installed.size() > 1);
        ActivityInfo alternative = installed.stream().map(item -> item.activityInfo)
                .filter(info -> !"default".equals(id(info))).findFirst().get();
        String original = id(onlyLauncher());
        Instrumentation instrumentation = InstrumentationRegistry.getInstrumentation();
        MainActivity opened = null;
        try {
            LauncherIcons.apply(context, "default");
            Instrumentation.ActivityMonitor monitor = instrumentation.addMonitor(main.getClassName(), null, false);
            context.startActivity(pm.getLaunchIntentForPackage(context.getPackageName()));
            MainActivity activity = (MainActivity) instrumentation.waitForMonitorWithTimeout(monitor, 15000);
            opened = activity;
            assertNotNull("the default alias should open the app", activity);
            assertEquals("the live task must not be bound to a switchable alias", main, activity.getIntent().getComponent());
            instrumentation.runOnMainSync(() -> {
                assertNotNull(activity.getBridge().getPlugin("GuguApplicationIcon"));
                activity.getBridge().getWebView().stopLoading();
            });
            assertTrue(LauncherIcons.apply(context, id(alternative)));
            instrumentation.waitForIdleSync();
            assertFalse(activity.isFinishing() || activity.isDestroyed());
            assertEquals(alternative.name, onlyLauncher().name);
            assertRoutes();

            // Stop between the enable and disable steps of a pre-33 handoff. One entry always remains.
            LauncherIcons.apply(context, "default");
            pm.setComponentEnabledSetting(new ComponentName(context.getPackageName(), alternative.name),
                    PackageManager.COMPONENT_ENABLED_STATE_ENABLED, PackageManager.DONT_KILL_APP);
            assertEquals(2, pm.queryIntentActivities(launch, 0).size());
            new LauncherUpgradeReceiver().onReceive(context, new Intent(Intent.ACTION_MY_PACKAGE_REPLACED));
            assertEquals("default", id(onlyLauncher()));
        } finally {
            if (opened != null) instrumentation.runOnMainSync(opened::finish);
            LauncherIcons.apply(context, original);
        }
    }

    private String id(ActivityInfo info) {
        if (info.name.equals(main.getClassName())) return "default";
        String prefix = "app.gugu.chat.launcher.Icon_";
        assertTrue(info.name.startsWith(prefix));
        assertTrue(info.name.matches(".*_[a-f0-9]{16}"));
        return info.name.substring(prefix.length(), info.name.lastIndexOf('_'));
    }
}
