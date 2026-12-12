package app.gugu.chat;

import android.app.Activity;
import android.app.NotificationManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.Settings;
import androidx.core.app.NotificationManagerCompat;
import com.getcapacitor.JSObject;
import java.io.File;

final class GuguRecordingSync {
    private static final String RECORDINGS = "Recordings";
    private static final String CALL_RECORDINGS = "Call Recordings";

    private GuguRecordingSync() {}

    private static SharedPreferences preferences(Context context) {
        return context.getSharedPreferences("gugu-recording-sync", Context.MODE_PRIVATE);
    }

    private static String key(String owner, String field) {
        return GuguAgentHostPolicy.owner(owner) + ":" + field;
    }

    private static boolean permission() {
        return Build.VERSION.SDK_INT >= 30 && Environment.isExternalStorageManager();
    }

    private static boolean canNotify(Context context) {
        if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) return false;
        var manager = context.getSystemService(NotificationManager.class);
        var channel = manager.getNotificationChannel("phone-agent-host");
        return channel == null || channel.getImportance() != NotificationManager.IMPORTANCE_NONE;
    }

    static void requestPermission(Activity activity) {
        if (Build.VERSION.SDK_INT < 30) throw new IllegalStateException("录音同步需要 Android 11 或更新版本");
        activity.startActivity(new Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION,
            Uri.fromParts("package", activity.getPackageName(), null)));
    }

    static void set(Context context, String owner, String target, String folder) {
        var edit = preferences(context).edit();
        if (target == null) {
            edit.remove(key(owner, "target")).remove(key(owner, "folder")).remove(key(owner, "enabledAt"));
        } else {
            if (!permission() || !canNotify(context))
                throw new SecurityException("请先允许所有文件访问并打开宿主通知");
            if (!target.matches("[A-Za-z0-9_-]{1,200}") || (!RECORDINGS.equals(folder) && !CALL_RECORDINGS.equals(folder)))
                throw new IllegalArgumentException("请选择录音目录和目标电脑");
            edit.putString(key(owner, "target"), target).putString(key(owner, "folder"), folder)
                .putLong(key(owner, "enabledAt"), System.currentTimeMillis());
        }
        if (!edit.commit()) throw new IllegalStateException("录音同步设置未保存");
    }

    static boolean enabled(Context context, String owner) {
        return permission() && canNotify(context) && preferences(context).contains(key(owner, "target"));
    }

    static JSObject configuration(Context context, String owner) {
        var prefs = preferences(context);
        boolean enabled = enabled(context, owner);
        String folder = prefs.getString(key(owner, "folder"), RECORDINGS);
        var reply = new JSObject().put("supported", Build.VERSION.SDK_INT >= 30)
            .put("permission", permission()).put("notifications", canNotify(context))
            .put("enabled", enabled).put("configured", prefs.contains(key(owner, "target"))).put("folder", folder);
        if (prefs.contains(key(owner, "target"))) reply.put("target", prefs.getString(key(owner, "target"), ""));
        if (enabled) {
            var directory = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MUSIC), folder);
            reply.put("directory", directory.getPath())
                .put("enabledAt", prefs.getLong(key(owner, "enabledAt"), 0));
        }
        return reply;
    }
}
