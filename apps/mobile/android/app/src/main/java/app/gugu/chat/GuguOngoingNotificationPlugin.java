package app.gugu.chat;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** The page's side of the ongoing notification: it reports facts, GuguOngoingNotification words them. */
@CapacitorPlugin(name = "GuguOngoingNotification")
public class GuguOngoingNotificationPlugin extends Plugin {
    @PluginMethod
    public void describe(PluginCall call) {
        GuguOngoingNotification.describe(new OngoingNotificationPolicy.Watch(call.getInt("computers", 0),
            call.getBoolean("messages", false), call.getBoolean("phone", false), call.getString("action")), call.getString("locale"));
        call.resolve();
    }
}
