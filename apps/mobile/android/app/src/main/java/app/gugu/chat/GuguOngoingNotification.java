package app.gugu.chat;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.res.Configuration;
import android.content.res.Resources;
import android.os.Build;
import ar.com.anura.plugins.backgroundmode.BackgroundModeService;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/**
 * Gugu's one ongoing notification. Two foreground services stand behind it, the keep-alive one (background-mode plugin)
 * and the phone agent host; only this class words and posts it.
 *
 * @@@one-id - Both services call startForeground with the same id. Android then shows one notification and keeps it while
 * either service is in the foreground; the one that leaves only has its part of the words removed.
 */
final class GuguOngoingNotification {
    static final int ID = 7562;
    /** The keep-alive service's old category, so what the person chose for it stays. */
    static final String CHANNEL = "anuradev-capacitor-background-mode-id-v3-silent";

    static final String OPEN_INBOX = "app.gugu.chat.OPEN_INBOX";
    // One slot per installation. Updates, both service lifecycles and account revocation
    // are serialized on this class. Never retain a service or activity in the message snapshot.
    private static String ownerTag;
    private static List<String> waits = new ArrayList<>();
    private static String waitChannel;
    private static Notification chat;
    private static boolean plain;
    private static String chatTitle;
    private static List<CharSequence> chatLines = new ArrayList<>();

    private static void selectOwner(String tag) {
        if (tag.equals(ownerTag)) return;
        ownerTag = tag;
        waits.clear();
        chat = null;
        chatLines.clear();
    }

    static synchronized void messages(Context context, String tag, Notification card, String title, List<CharSequence> lines, boolean alert, boolean filtered) {
        selectOwner(tag);
        chat = card;
        plain = filtered;
        chatTitle = title;
        chatLines = lines;
        redraw(context, alert, false);
    }

    private static final WaitOwner waitOwner = new WaitOwner();

    static synchronized void waitOwner(Context context, String tag, String scope, boolean active) {
        if (!waitOwner.change(tag, scope, active)) return;
        if (!active && !tag.equals(ownerTag)) return;
        if (waits.isEmpty()) return;
        waits.clear();
        redraw(context, false, false);
    }

    static synchronized void waiting(Context context, String tag, String scope, List<String> lines, String channel, boolean alert) {
        if (!waitOwner.accepts(tag, scope)) return;
        if (lines.isEmpty() && (!tag.equals(ownerTag) || waits.isEmpty())) return;
        selectOwner(tag);
        waits = lines;
        waitChannel = channel;
        redraw(context, alert, true);
    }

    static synchronized void clearAccount(Context context, String tag, boolean keepWaitOwner) {
        waitOwner.clear(tag, keepWaitOwner);
        remove(context, tag, true);
    }

    static synchronized void remove(Context context, String tag, boolean all) {
        if (!tag.equals(ownerTag)) return;
        if (chat == null && (!all || waits.isEmpty())) return;
        chat = null;
        chatLines.clear();
        if (all) waits.clear();
        redraw(context, false, false);
    }

    static synchronized boolean filtered(String tag) { return hasChat(tag) && plain; }

    static synchronized boolean hasChat(String tag) { return tag.equals(ownerTag) && chat != null; }

    private static void redraw(Context context, boolean alert, boolean fromWait) {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        boolean held = keepAlive != null || agentHost != null;
        if (chat == null && waits.isEmpty() && !held) {
            manager.cancel(ID);
            return;
        }
        Content content = content(context);
        Notification card = chat == null && waits.isEmpty() ? build(context, content)
            : summary(context, content, held, alert, fromWait);
        manager.notify(ID, card);
        posted = held ? content.signature : null;
    }

    private static Notification summary(Context context, Content content, boolean held, boolean alert, boolean fromWait) {
        Intent target = new Intent(context, MainActivity.class).setAction(OPEN_INBOX)
            .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent open = PendingIntent.getActivity(context, ID, target, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification.Builder builder;
        if (waits.isEmpty()) {
            builder = Notification.Builder.recoverBuilder(context, chat.clone());
        } else {
            String title = content.words.getQuantityString(R.plurals.ongoing_waiting, waits.size(), waits.size());
            if (chat != null) title += " · " + chatTitle;
            Notification.InboxStyle style = new Notification.InboxStyle().setBigContentTitle(title);
            int limit = chat == null ? 6 : 4;
            for (int i = 0; i < Math.min(limit, waits.size()); i++) style.addLine(waits.get(i));
            for (CharSequence row : chatLines) style.addLine(row);
            if (held) style.setSummaryText(content.title);
            builder = Build.VERSION.SDK_INT >= 26
                ? new Notification.Builder(context, fromWait || chat == null ? waitChannel : chat.getChannelId())
                : new Notification.Builder(context);
            builder.setSmallIcon(R.drawable.ic_stat_gugu).setColor(context.getColor(R.color.colorAccent))
                .setContentTitle(title).setContentText(waits.get(0)).setStyle(style);
        }
        builder.setOngoing(held).setAutoCancel(!held).setOnlyAlertOnce(!alert)
            .setVisibility(Notification.VISIBILITY_PRIVATE).setContentIntent(open);
        if (content.stop != null) builder.addAction(new Notification.Action.Builder(android.R.drawable.ic_media_pause,
            content.words.getString(R.string.phone_agent_stop_action), content.stop).build());
        return builder.build();
    }

    private static Service keepAlive;
    private static Service agentHost;
    private static OngoingNotificationPolicy.Watch watch;
    private static OngoingNotificationPolicy.Agent agent;
    private static PendingIntent stop;
    private static String language;
    private static String posted;
    private static String stopIdentity;

    static final BackgroundModeService.SharedNotification KEEP_ALIVE = new BackgroundModeService.SharedNotification() {
        @Override public int id() { return ID; }
        @Override public Notification attach(Service service) { return keepAliveStarted(service); }
        @Override public void detach(Service service) { keepAliveStopped(service); }
    };

    private static synchronized Notification keepAliveStarted(Service service) {
        keepAlive = service;
        Content content = content(service);
        posted = content.signature;
        return build(service, content);
    }

    private static synchronized void keepAliveStopped(Service service) {
        if (keepAlive != service) return;
        keepAlive = null;
        repost();
    }

    static synchronized void describe(OngoingNotificationPolicy.Watch next, String locale) {
        watch = next;
        language = locale;
        repost();
    }

    static synchronized void showAgent(Service service, OngoingNotificationPolicy.Agent next, PendingIntent cancel, String identity) {
        boolean entering = agentHost != service;
        agentHost = service;
        agent = next;
        stop = cancel;
        stopIdentity = identity;
        Content content = content(service);
        if (!entering && content.signature.equals(posted)) return;
        service.startForeground(ID, build(service, content));
        posted = content.signature;
    }

    static synchronized void releaseAgent(Service service) {
        if (agentHost != service) return;
        agentHost = null;
        agent = null;
        stop = null;
        stopIdentity = null;
        repost();
    }

    /** Only while a service holds the notification: posted with none, it would stay with nothing behind it. */
    private static void repost() {
        Service holder = keepAlive != null ? keepAlive : agentHost;
        if (holder == null) { posted = null; return; }
        Content content = content(holder);
        if (content.signature.equals(posted)) return;
        holder.getSystemService(NotificationManager.class).notify(ID, build(holder, content));
        posted = content.signature;
    }

    private static final class Content {
        final Resources words;
        final String title;
        final String text;
        final PendingIntent stop;
        final String signature;

        Content(Resources words, String title, String text, PendingIntent stop, String identity) {
            this.words = words;
            this.title = title;
            this.text = text;
            this.stop = stop;
            this.signature = title + "\n" + text + "\n" + identity + ":" + (stop != null);
        }
    }

    /** The App's chosen language once it has said one, else the phone's. */
    private static Resources words(Context context) {
        if (language == null || language.isEmpty()) return context.getResources();
        Configuration configuration = new Configuration(context.getResources().getConfiguration());
        configuration.setLocale(Locale.forLanguageTag(language));
        return context.createConfigurationContext(configuration).getResources();
    }

    private static Content content(Context context) {
        Resources words = words(context);
        OngoingNotificationPolicy.Watch watched = keepAlive == null ? null : watch;
        String title;
        String text;
        switch (OngoingNotificationPolicy.state(watched, agent)) {
            case PREPARING: title = words.getString(R.string.ongoing_preparing); text = words.getString(R.string.ongoing_open); break;
            case REPLYING: title = words.getString(R.string.ongoing_replying); text = words.getString(R.string.ongoing_open); break;
            case TOOL: title = words.getString(R.string.ongoing_using_tool); text = words.getString(R.string.ongoing_open); break;
            case RUNNING: title = words.getString(R.string.ongoing_running); text = words.getString(R.string.ongoing_open); break;
            case STOPPING: title = words.getString(R.string.ongoing_stopping); text = words.getString(R.string.ongoing_open); break;
            case WAITING:
                title = words.getQuantityString(R.plurals.ongoing_waiting, agent.waiting, agent.waiting);
                text = words.getString(R.string.ongoing_waiting_hint);
                break;
            case ACTION:
                title = words.getString(R.string.ongoing_action);
                text = words.getString(R.string.ongoing_action_hint, watched.action);
                break;
            case FAILED: title = words.getString(R.string.ongoing_failed); text = words.getString(R.string.ongoing_failed_hint); break;
            case STOPPED: title = words.getString(R.string.ongoing_stopped); text = words.getString(R.string.ongoing_stopped_hint); break;
            case CONNECTING: title = words.getString(R.string.ongoing_connecting); text = words.getString(R.string.ongoing_connecting_hint); break;
            default:
                title = words.getString(R.string.ongoing_standby);
                text = standby(words, watched);
        }
        if (agent != null && agent.recording) text = words.getString(R.string.recording_sync_notification_prefix) + text;
        return new Content(words, title, text, stop, stopIdentity);
    }

    private static String standby(Resources words, OngoingNotificationPolicy.Watch watched) {
        List<String> reasons = new ArrayList<>();
        for (OngoingNotificationPolicy.Reason reason : OngoingNotificationPolicy.reasons(watched, agent)) {
            switch (reason) {
                case MESSAGES: reasons.add(words.getString(R.string.ongoing_reason_messages)); break;
                case COMPUTERS: reasons.add(words.getQuantityString(R.plurals.ongoing_reason_computers, watched.computers, watched.computers)); break;
                case PHONE: reasons.add(words.getString(R.string.ongoing_reason_phone)); break;
            }
        }
        if (reasons.isEmpty()) return words.getString(R.string.ongoing_open);
        return words.getString(R.string.ongoing_standby_hint, String.join(words.getString(R.string.ongoing_reason_separator), reasons));
    }

    private static Notification build(Context context, Content content) {
        if (chat != null || !waits.isEmpty()) return summary(context, content, true, false, false);
        if (Build.VERSION.SDK_INT < 26) {
            return new Notification.Builder(context).setSmallIcon(R.drawable.ic_stat_gugu)
                .setContentTitle(content.title).setContentText(content.text).setOngoing(true).build();
        }
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager.getNotificationChannel(CHANNEL) == null) {
            NotificationChannel channel = new NotificationChannel(CHANNEL, content.words.getString(R.string.ongoing_channel), NotificationManager.IMPORTANCE_LOW);
            channel.setDescription(content.words.getString(R.string.ongoing_channel_description));
            channel.setShowBadge(false);
            channel.setSound(null, null);
            channel.enableVibration(false);
            manager.createNotificationChannel(channel);
        }
        PendingIntent open = PendingIntent.getActivity(context, ID, new Intent(context, MainActivity.class).setAction(OPEN_INBOX), PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification.Builder builder = new Notification.Builder(context, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_gugu).setColor(context.getColor(R.color.colorAccent))
            .setContentTitle(content.title).setContentText(content.text).setStyle(new Notification.BigTextStyle().bigText(content.text))
            .setContentIntent(open).setOngoing(true).setOnlyAlertOnce(true)
            .setVisibility(Notification.VISIBILITY_PRIVATE).setShowWhen(false);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE);
        if (content.stop != null) builder.addAction(new Notification.Action.Builder(android.R.drawable.ic_media_pause, content.words.getString(R.string.phone_agent_stop_action), content.stop).build());
        return builder.build();
    }
}
