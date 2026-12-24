package app.gugu.chat;

import android.content.Context;
import android.content.SharedPreferences;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * The self-hosted server the person typed on the sign-in screen, for the native code that calls the backend itself:
 * it replaces the backend this build was compiled with, so nothing of theirs reaches the official one.
 */
@CapacitorPlugin(name = "GuguOwnServer")
public class GuguOwnServerPlugin extends Plugin {
    static SharedPreferences saved(Context context) {
        return context.getSharedPreferences("gugu.own-server", Context.MODE_PRIVATE);
    }

    @PluginMethod
    public void set(PluginCall call) {
        String url = call.getString("url");
        String key = call.getString("anonKey");
        if (url == null || !url.startsWith("https://") || key == null || key.isEmpty()) {
            call.reject("invalid_server");
            return;
        }
        if (saved(getContext()).edit().putString("url", url).putString("anonKey", key).commit()) call.resolve();
        else call.reject("save_failed");
    }

    @PluginMethod
    public void clear(PluginCall call) {
        if (saved(getContext()).edit().clear().commit()) call.resolve();
        else call.reject("save_failed");
    }
}
