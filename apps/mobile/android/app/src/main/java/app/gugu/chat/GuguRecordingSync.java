package app.gugu.chat;

import android.app.NotificationManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.database.ContentObserver;
import android.os.Handler;
import android.os.Looper;
import android.os.Build;
import android.provider.DocumentsContract;
import android.util.Base64;
import androidx.core.app.NotificationManagerCompat;
import com.getcapacitor.JSObject;
import android.os.ParcelFileDescriptor;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.util.HashSet;
import java.util.UUID;
import org.json.JSONArray;
import org.json.JSONObject;

final class GuguRecordingSync {
    static final String STORAGE = "gugu-recording-sync";
    private static final String PROVIDER = "com.android.externalstorage.documents";
    private static final int MAX_BYTES = 96 * 1024;

    private GuguRecordingSync() {}

    private static boolean supported() {
        return GuguRecordingSyncApi.supported(Build.VERSION.SDK_INT, BuildConfig.DEBUG,
            BuildConfig.GUGU_BUILD_DISTRIBUTION, BuildConfig.GUGU_UPDATE_CHANNEL);
    }

    // Withdraw the previous opt-in on upgrade, even if the user never opens This phone.
    static void stopIfUnsupported(Context context) {
        if (supported()) return;
        String owner = prefs(context).getString("owner", null);
        if (owner == null) return;
        try { revoke(context, owner); }
        catch (SecurityException failed) { android.util.Log.w("GuguRecordingSync", "Could not clear recording consent"); }
        finally { GuguAgentHostService.refreshRecordingSync(owner); }
    }

    private static SharedPreferences prefs(Context context) { return context.getSharedPreferences(STORAGE, Context.MODE_PRIVATE); }

    private static boolean userMatches(Context context, String owner) {
        try {
            synchronized (GuguAuthStoragePlugin.STORAGE_LOCK) {
                return owner.equals(new AccountClosureAuthSlot(context).owner());
            }
        } catch (Exception unavailable) { return false; }
    }

    static boolean hasLiveGrant(Context context, Uri uri) {
        return uri != null && context.getContentResolver().getPersistedUriPermissions().stream()
            .anyMatch(grant -> grant.isReadPermission() && uri.equals(grant.getUri()));
    }

    private static boolean notificationsAllowed(Context context) {
        return GuguRecordingSyncApi.ifSupported(Build.VERSION.SDK_INT, () -> {
            if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) return false;
            var channel = context.getSystemService(NotificationManager.class).getNotificationChannel("phone-agent-host");
            return channel == null || channel.getImportance() != NotificationManager.IMPORTANCE_NONE;
        });
    }

    static String folder(String value) {
        if (!"Recordings".equals(value) && !"Call Recordings".equals(value)) throw new IllegalArgumentException("Invalid recording directory");
        return value;
    }

    private static Uri scopedUri(SharedPreferences prefs) {
        String value = prefs.getString("uri", "");
        return value.isEmpty() ? null : Uri.parse(value);
    }

    private static boolean owned(SharedPreferences prefs, String owner) { return owner.equals(prefs.getString("owner", "")); }

    static Intent picker(String folder) {
        if (!supported()) throw new SecurityException("Recording sync is unavailable");
        return new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)
            .putExtra(DocumentsContract.EXTRA_INITIAL_URI, DocumentsContract.buildDocumentUri(PROVIDER, "primary:Music/" + folder(folder)));
    }

    static void grant(Context context, String owner, Uri uri, String folder) {
        if (!supported() || !userMatches(context, owner) || uri == null || !PROVIDER.equals(uri.getAuthority())
            || !DocumentsContract.isTreeUri(uri) || !("primary:Music/" + folder(folder)).equals(DocumentsContract.getTreeDocumentId(uri)))
            throw new SecurityException("Choose the specified recording directory");
        var values = prefs(context);
        if (values.contains("epoch")) throw new SecurityException("Stop the current recording sync before selecting another folder");
        var prior = scopedUri(values);
        context.getContentResolver().takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
        var editor = values.edit().clear().putString("owner", owner).putString("uri", uri.toString()).putString("folder", folder);
        synchronized (GuguAuthStoragePlugin.STORAGE_LOCK) {
            if (!userMatches(context, owner) || !editor.commit()) {
                if (!uri.equals(prior)) release(context, uri);
                throw new SecurityException("Unable to save recording directory permission");
            }
        }
        if (!uri.equals(prior)) release(context, prior);
    }

    static void begin(Context context, String owner, String target) throws Exception {
        if (!supported()) throw new SecurityException("Recording sync is unavailable");
        var values = prefs(context);
        var uri = scopedUri(values);
        if (!userMatches(context, owner) || !owned(values, owner) || !hasLiveGrant(context, uri) || !notificationsAllowed(context)
            || !target.matches("[A-Za-z0-9_-]{1,200}") || values.contains("epoch")) throw new SecurityException("Recording sync is not authorized");
        var baseline = new HashSet<String>();
        var files = list(context, uri);
        for (int index = 0; index < files.length(); index++) baseline.add(files.getJSONObject(index).getString("id"));
        synchronized (GuguAuthStoragePlugin.STORAGE_LOCK) {
            if (!userMatches(context, owner) || !owned(values, owner) || !uri.equals(scopedUri(values))
                || !values.edit().putString("epoch", UUID.randomUUID().toString()).putString("target", target)
                    .putLong("enabledAt", System.currentTimeMillis()).putStringSet("baseline", baseline).remove("failure").remove("directoryUnavailable").remove("incompleteRecordings").commit())
                throw new SecurityException("Recording consent changed while selecting files");
        }
    }

    private static void release(Context context, Uri uri) {
        if (uri == null) return;
        try { context.getContentResolver().releasePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION); }
        catch (SecurityException alreadyRevoked) { /* The OS already withdrew the grant. */ }
    }

    static void revoke(Context context, String owner) {
        var values = prefs(context);
        synchronized (GuguAuthStoragePlugin.STORAGE_LOCK) {
            if (!owned(values, owner)) return;
            var uri = scopedUri(values);
            if (!values.edit().clear().commit()) throw new SecurityException("Unable to withdraw recording consent");
            release(context, uri);
        }
    }

    static void report(Context context, String owner, String epoch, String code, String recordingId, boolean frameComplete, boolean terminal, boolean directory) {
        var values = prefs(context);
        synchronized (GuguAuthStoragePlugin.STORAGE_LOCK) {
            if (!userMatches(context, owner) || !GuguRecordingStatus.matchesScope(values.getString("owner", ""), values.getString("epoch", ""), owner, epoch)) return;
            if (directory) {
                boolean unavailable = "recording_directory_unavailable".equals(code);
                if (unavailable != values.getBoolean("directoryUnavailable", false))
                    values.edit().putBoolean("directoryUnavailable", unavailable).apply();
                return;
            }
            var pending = new HashSet<>(values.getStringSet("incompleteRecordings", java.util.Collections.emptySet()));
            if ("recording_pending_frame".equals(code) && !recordingId.isEmpty()) {
                if (pending.add(recordingId)) values.edit().putStringSet("incompleteRecordings", pending).apply();
            } else {
                var update = values.edit();
                if ((frameComplete || terminal) && pending.remove(recordingId)) update.putStringSet("incompleteRecordings", pending);
                if (!code.isEmpty()) update.putString("failure", code).putString("failureRecording", recordingId);
                else if (frameComplete && !recordingId.isEmpty() && recordingId.equals(values.getString("failureRecording", "")))
                    update.remove("failure").remove("failureRecording");
                update.apply();
            }
        }
    }

    private static String failure(SharedPreferences values) {
        return GuguRecordingStatus.visibleFailure(values.getBoolean("directoryUnavailable", false),
            !values.getStringSet("incompleteRecordings", java.util.Collections.emptySet()).isEmpty(), values.getString("failure", ""));
    }

    static boolean enabled(Context context, String owner) {
        if (!supported()) return false;
        var values = prefs(context);
        if (!owned(values, owner) || !userMatches(context, owner) || !values.contains("epoch")) return false;
        if (!hasLiveGrant(context, scopedUri(values))) { revoke(context, owner); return false; }
        return notificationsAllowed(context);
    }

    static JSObject status(Context context, String owner) throws Exception {
        boolean available = supported();
        var reply = new JSObject().put("supported", available).put("folder", "Recordings");
        if (!available) return reply.put("permission", false).put("notifications", false).put("enabled", false).put("configured", false);
        var values = prefs(context);
        boolean mine = owned(values, owner) && userMatches(context, owner);
        return reply.put("folder", mine ? values.getString("folder", "Recordings") : "Recordings")
            .put("permission", mine && hasLiveGrant(context, scopedUri(values))).put("notifications", notificationsAllowed(context))
            .put("enabled", mine && enabled(context, owner) && GuguAgentHostService.readState(context, owner).optBoolean("ready"))
            .put("configured", mine && values.contains("epoch")).put("target", mine ? values.getString("target", "") : "")
            .put("failure", mine ? failure(values) : "");
    }

    static JSObject configuration(Context context, String owner) {
        if (!enabled(context, owner)) return new JSObject().put("enabled", false);
        var values = prefs(context);
        return new JSObject().put("enabled", true).put("ownerId", owner)
            .put("epoch", values.getString("epoch", "")).put("target", values.getString("target", ""))
            .put("enabledAt", values.getLong("enabledAt", 0));
    }

    private static Uri authorizedUri(Context context, String owner, String epoch) {
        var values = prefs(context);
        if (!enabled(context, owner) || epoch.isEmpty() || !epoch.equals(values.getString("epoch", ""))) throw new SecurityException("Recording consent is no longer active");
        return scopedUri(values);
    }

    private static final String[] FILE_COLUMNS = { DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_MIME_TYPE,
        DocumentsContract.Document.COLUMN_SIZE, DocumentsContract.Document.COLUMN_LAST_MODIFIED };

    private static void requireDirectory(Context context, Uri uri) throws Exception {
        var document = DocumentsContract.buildDocumentUriUsingTree(uri, DocumentsContract.getTreeDocumentId(uri));
        try (var cursor = context.getContentResolver().query(document, new String[] { DocumentsContract.Document.COLUMN_MIME_TYPE }, null, null, null)) {
            if (cursor == null || !cursor.moveToFirst() || !DocumentsContract.Document.MIME_TYPE_DIR.equals(cursor.getString(0)))
                throw new IOException("Recording directory unavailable");
        }
    }

    private static void addFile(Uri uri, android.database.Cursor cursor, JSONArray response) throws Exception {
        String id = cursor.getString(0);
        if (childMP3(uri, id) && !DocumentsContract.Document.MIME_TYPE_DIR.equals(cursor.getString(1)) && !cursor.isNull(2)) response.put(new JSONObject().put("id", id)
            .put("size", cursor.getLong(2)).put("time", cursor.getLong(3)));
    }

    static final class Watch implements AutoCloseable {
        private final Context context;
        private final java.util.concurrent.atomic.AtomicLong generation = new java.util.concurrent.atomic.AtomicLong();
        private final ContentObserver observer = new ContentObserver(new Handler(Looper.getMainLooper())) {
            @Override public void onChange(boolean selfChange) { generation.incrementAndGet(); }
        };
        private Uri watched;
        Watch(Context context) { this.context = context; }
        synchronized long version(String owner, String epoch) {
            Uri uri = authorizedUri(context, owner, epoch);
            if (!uri.equals(watched)) {
                close();
                var changes = DocumentsContract.buildChildDocumentsUriUsingTree(uri, DocumentsContract.getTreeDocumentId(uri));
                try {
                    context.getContentResolver().registerContentObserver(changes, true, observer);
                    watched = uri;
                    generation.incrementAndGet();
                } catch (IllegalArgumentException unsupported) {
                    // The low-frequency directory refresh still discovers changes without notifications.
                }
            }
            return generation.get();
        }
        @Override public synchronized void close() {
            if (watched == null) return;
            context.getContentResolver().unregisterContentObserver(observer);
            watched = null;
        }
    }

    static JSObject activeFiles(Context context, String owner, String epoch, JSONArray ids) throws Exception {
        var uri = authorizedUri(context, owner, epoch);
        requireDirectory(context, uri);
        var response = new JSONArray();
        var baseline = prefs(context).getStringSet("baseline", java.util.Collections.emptySet());
        for (int index = 0; index < ids.length(); index++) {
            String id = ids.getString(index);
            if (!childMP3(uri, id) || baseline.contains(id)) continue;
            var path = DocumentsContract.buildDocumentUriUsingTree(uri, id);
            try (var cursor = context.getContentResolver().query(path, FILE_COLUMNS, null, null, null)) {
                if (cursor != null && cursor.moveToFirst()) addFile(uri, cursor, response);
            } catch (IllegalArgumentException removed) { requireDirectory(context, uri); }
        }
        authorizedUri(context, owner, epoch);
        return new JSObject().put("files", response);
    }

    private static JSONArray list(Context context, Uri uri) throws Exception {
        requireDirectory(context, uri);
        var treeId = DocumentsContract.getTreeDocumentId(uri);
        var children = DocumentsContract.buildChildDocumentsUriUsingTree(uri, treeId);
        var response = new JSONArray();
        try (var cursor = context.getContentResolver().query(children, FILE_COLUMNS, null, null, null)) {
            if (cursor == null) throw new IOException("Recording directory unavailable");
            while (cursor.moveToNext()) addFile(uri, cursor, response);
        }
        return response;
    }

    private static boolean childMP3(Uri uri, String id) {
        String prefix = DocumentsContract.getTreeDocumentId(uri) + "/";
        if (id == null || !id.startsWith(prefix)) return false;
        String name = id.substring(prefix.length());
        return !name.contains("/") && !name.contains("\\") && name.toLowerCase(java.util.Locale.ROOT).endsWith(".mp3");
    }

    static JSObject files(Context context, String owner, String epoch) throws Exception {
        var uri = authorizedUri(context, owner, epoch);
        var entries = list(context, uri);
        authorizedUri(context, owner, epoch);
        var baseline = prefs(context).getStringSet("baseline", java.util.Collections.emptySet());
        var result = new JSONArray();
        for (int index = 0; index < entries.length(); index++) {
            JSONObject entry = entries.getJSONObject(index);
            if (!baseline.contains(entry.getString("id"))) result.put(entry);
        }
        return new JSObject().put("files", result);
    }

    private static String identity(android.system.StructStat stat) {
        return stat.st_dev + ":" + stat.st_ino;
    }

    private static void checkSnapshot(ParcelFileDescriptor fd, String expectedIdentity, long capturedSize) throws Exception {
        var stat = android.system.Os.fstat(fd.getFileDescriptor());
        if (!identity(stat).equals(expectedIdentity) || stat.st_size < capturedSize) throw new IOException("Recording source was replaced or shortened");
    }

    static JSObject fileSnapshot(Context context, String owner, String epoch, String id) throws Exception {
        var uri = authorizedUri(context, owner, epoch);
        if (!childMP3(uri, id) || prefs(context).getStringSet("baseline", java.util.Collections.emptySet()).contains(id))
            throw new SecurityException("Invalid recording measurement");
        var document = DocumentsContract.buildDocumentUriUsingTree(uri, id);
        try (var fd = context.getContentResolver().openFileDescriptor(document, "r")) {
            if (fd == null) throw new IOException("Recording unavailable");
            var stat = android.system.Os.fstat(fd.getFileDescriptor());
            if (!android.system.OsConstants.S_ISREG(stat.st_mode)) throw new IOException("Recording is not a regular file");
            authorizedUri(context, owner, epoch);
            long time = stat.st_mtim.tv_sec * 1000 + stat.st_mtim.tv_nsec / 1000000;
            return new JSObject().put("identity", identity(stat)).put("size", stat.st_size).put("time", time);
        }
    }

    static JSObject read(Context context, String owner, String epoch, JSONObject args) throws Exception {
        var uri = authorizedUri(context, owner, epoch);
        String id = args.getString("id");
        long offset = args.getLong("offset");
        int length = args.getInt("length");
        long capturedSize = args.getLong("capturedSize");
        String expectedIdentity = args.getString("identity");
        if (!childMP3(uri, id) || prefs(context).getStringSet("baseline", java.util.Collections.emptySet()).contains(id)
            || offset < 0 || length < 1 || length > MAX_BYTES || capturedSize < length || offset > capturedSize - length) throw new SecurityException("Invalid recording read");
        var document = DocumentsContract.buildDocumentUriUsingTree(uri, id);
        var chunk = ByteBuffer.allocate(length);
        var fd = context.getContentResolver().openFileDescriptor(document, "r");
        if (fd == null) throw new IOException("Recording unavailable");
        try (var input = new ParcelFileDescriptor.AutoCloseInputStream(fd)) {
            checkSnapshot(fd, expectedIdentity, capturedSize);
            var channel = input.getChannel().position(offset);
            while (chunk.hasRemaining() && channel.read(chunk) > 0) { /* Read only the captured range. */ }
            checkSnapshot(fd, expectedIdentity, capturedSize);
        }
        authorizedUri(context, owner, epoch);
        return new JSObject().put("data", Base64.encodeToString(chunk.array(), 0, chunk.position(), Base64.NO_WRAP));
    }
}
