package app.gugu.chat;

import android.content.Context;
import android.content.SharedPreferences;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.IOException;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.cert.CertificateException;
import java.security.cert.CertificateExpiredException;

import javax.net.ssl.SSLException;
import javax.net.ssl.SSLPeerUnverifiedException;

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

    /** Why the page could not reach an address, when it was the certificate: "cert", "cert-expired" or "". */
    @PluginMethod
    public void certificateFault(PluginCall call) {
        String url = call.getString("url");
        if (url == null || !url.startsWith("https://")) {
            call.reject("invalid_server");
            return;
        }
        new Thread(() -> call.resolve(new JSObject().put("fault", handshakeFault(url)))).start();
    }

    /** A handshake under the system's own trust, nothing relaxed and no request sent. */
    private static String handshakeFault(String url) {
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL(url).openConnection();
            connection.setConnectTimeout(5_000);
            connection.setReadTimeout(5_000);
            connection.connect();
            return "";
        } catch (SSLException error) {
            return certificateFaultOf(error);
        } catch (IOException error) {
            return "";
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    static String certificateFaultOf(Throwable error) {
        boolean certificate = false;
        for (Throwable cause = error; cause != null; cause = cause.getCause()) {
            if (cause instanceof CertificateExpiredException) return "cert-expired";
            if (cause instanceof CertificateException || cause instanceof SSLPeerUnverifiedException) certificate = true;
        }
        return certificate ? "cert" : "";
    }
}
