package app.gugu.chat;

import android.content.Context;
import android.content.Intent;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.ArrayList;
import java.util.List;
import org.json.JSONException;

/**
 * #3416 The bridge for the message card (see ChatConversationNotifications). The renderer sends one message with its
 * conversation and author already resolved from the identity directory, and says which conversations were read; names
 * and faces are never part of what a push provider is sent.
 */
@CapacitorPlugin(name = "GuguChatNotifications")
public final class GuguChatNotificationsPlugin extends Plugin {
    @Override public void load() { opened(getActivity().getIntent()); }

    @PluginMethod public void plain(PluginCall call) {
        String account = call.getString("accountId", "");
        String channel = call.getString("channelId", "");
        if (account.isEmpty() || channel.isEmpty()) {
            call.reject("Missing notification account or channel");
            return;
        }
        String title = call.getString("title", "");
        String body = call.getString("body", "");
        String tag = ChatConversationNotification.cardTag(account);
        try {
            android.app.Notification card = new androidx.core.app.NotificationCompat.Builder(getContext(), channel)
                .setSmallIcon(R.drawable.ic_stat_gugu).setContentTitle(title).setContentText(body).build();
            List<CharSequence> lines = new ArrayList<>();
            lines.add(title + " · " + body);
            GuguOngoingNotification.messages(getContext(), tag, card, title, lines, true, true);
            androidx.core.app.NotificationManagerCompat.from(getContext()).cancel(tag, 0);
            call.resolve(new JSObject().put("displayed", true));
        } catch (SecurityException denied) {
            call.resolve(new JSObject().put("displayed", false));
        }
    }

    @PluginMethod public void waitOwner(PluginCall call) {
        String account = call.getString("accountId", "");
        String scope = call.getString("scope", "");
        if (account.isEmpty() || scope.isEmpty()) {
            call.reject("Missing wait owner");
            return;
        }
        GuguOngoingNotification.waitOwner(getContext(), ChatConversationNotification.cardTag(account),
            scope, call.getBoolean("active", false));
        call.resolve();
    }

    @PluginMethod public void waits(PluginCall call) {
        String account = call.getString("accountId", "");
        String channel = call.getString("channelId", "");
        JSArray rows = call.getArray("lines", new JSArray());
        List<String> lines = new ArrayList<>();
        for (int i = 0; i < rows.length(); i++) {
            String line = rows.optString(i, "");
            if (!line.isEmpty()) lines.add(line);
        }
        if (account.isEmpty() || (!lines.isEmpty() && channel.isEmpty())) {
            call.reject("Missing notification account or channel");
            return;
        }
        try {
            GuguOngoingNotification.waiting(getContext(), ChatConversationNotification.cardTag(account),
                call.getString("scope", ""), lines, channel, call.getBoolean("alert", false));
            call.resolve();
        } catch (SecurityException denied) {
            call.reject("Notifications unavailable", denied);
        }
    }

    @PluginMethod public void show(PluginCall call) {
        ChatConversationNotification notification;
        ChatInbox.Labels labels;
        try {
            JSObject conversation = call.getObject("conversation", new JSObject());
            JSObject author = call.getObject("author", new JSObject());
            String noticeId = call.getString("noticeId");
            notification = ChatConversationNotification.parse(
                call.getString("accountId"), conversation.getString("id"),
                noticeId == null ? call.getString("messageId") : ChatInbox.NOTICE_ID_PREFIX + noticeId,
                call.getData().optLong("sentAt", 0L), conversation.getString("kind"), conversation.getString("name"),
                call.getString("body", ""), author.getString("id"), author.getString("name", ""),
                conversation.getString("avatar"), author.getString("avatar"),
                Boolean.TRUE.equals(call.getBoolean("update", false)), Boolean.TRUE.equals(call.getBoolean("silent", false)));
            labels = labels(call);
        } catch (IllegalArgumentException invalid) {
            call.reject("Invalid chat notification");
            return;
        }
        String channelId = call.getString("channelId");
        if (channelId == null || channelId.isEmpty()) {
            call.reject("Notification channel is required");
            return;
        }
        boolean displayed = ChatConversationNotifications.show(getContext(), notification, channelId, labels);
        call.resolve(new JSObject().put("displayed", displayed));
    }

    /** Conversations read up to their end: they leave the message card's count. */
    @PluginMethod public void read(PluginCall call) {
        String accountId = call.getString("accountId");
        JSArray chats = call.getArray("chatIds", new JSArray());
        List<String> chatIds = new ArrayList<>();
        try {
            if (accountId == null || accountId.isEmpty() || accountId.length() > ChatConversationNotification.MAX_ID_CHARS) throw new JSONException("accountId");
            for (int i = 0; i < chats.length(); i++) {
                String chatId = chats.getString(i);
                if (chatId.isEmpty() || chatId.length() > ChatConversationNotification.MAX_ID_CHARS) throw new JSONException("chatId");
                chatIds.add(chatId);
            }
        } catch (JSONException invalid) {
            call.reject("Invalid chat notification read");
            return;
        }
        ChatConversationNotifications.read(getContext(), accountId, chatIds, Boolean.TRUE.equals(call.getBoolean("nothingUnread", false)));
        call.resolve();
    }

    /** A cold start: the conversations found new since the app last ran, oldest first (see ChatConversationNotifications.listed). */
    @PluginMethod public void listed(PluginCall call) {
        String accountId = call.getString("accountId");
        String channelId = call.getString("channelId");
        JSArray chats = call.getArray("conversations", new JSArray());
        List<ChatInbox.Listed> found = new ArrayList<>();
        ChatInbox.Labels labels;
        try {
            if (accountId == null || accountId.isEmpty() || accountId.length() > ChatConversationNotification.MAX_ID_CHARS) throw new JSONException("accountId");
            if (channelId == null || channelId.isEmpty()) throw new JSONException("channelId");
            for (int i = 0; i < chats.length(); i++) {
                org.json.JSONObject c = chats.getJSONObject(i);
                // Bounded and checked as a message's own conversation is: the same parse, without a message.
                ChatConversationNotification n = ChatConversationNotification.parse(accountId, c.getString("id"), "listed",
                    c.optLong("sentAt", 0L), c.getString("kind"), c.getString("name"), c.optString("body", ""), null, c.optString("author", ""), null, null, false, true);
                found.add(new ChatInbox.Listed(n.chatId, n.title, n.group, n.shortcutId(), n.authorName, n.body, n.sentAt));
            }
            labels = labels(call);
        } catch (JSONException | IllegalArgumentException invalid) {
            call.reject("Invalid chat notification listing");
            return;
        }
        ChatConversationNotifications.listed(getContext(), accountId, found, channelId, labels);
        call.resolve();
    }

    private static ChatInbox.Labels labels(PluginCall call) {
        JSObject words = call.getObject("labels", new JSObject());
        return ChatInbox.Labels.parse(words.getString("messagesOne"), words.getString("messagesOther"), words.getString("conversationsOne"),
            words.getString("conversationsOther"), words.getString("authorSaid"), words.getString("unsureOne"), words.getString("unsureOther"));
    }

    /** Sign-out: everything this device holds for the account. Called with the push revocation, in the same order. */
    static void clear(Context context, String accountId, boolean keepWaitOwner) {
        ChatConversationNotifications.clear(context, accountId, keepWaitOwner);
    }

    private void opened(Intent intent) {
        if (intent != null && GuguOngoingNotification.OPEN_INBOX.equals(intent.getAction())) {
            intent.setAction(Intent.ACTION_MAIN);
            notifyListeners("opened", new JSObject().put("inbox", true), true);
            return;
        }
        if (intent == null || !ChatConversationNotifications.ACTION_OPEN.equals(intent.getAction())) return;
        String chatId = intent.getStringExtra(ChatConversationNotifications.EXTRA_CHAT_ID);
        String accountId = intent.getStringExtra(ChatConversationNotifications.EXTRA_ACCOUNT_ID);
        String messageId = intent.getStringExtra(ChatConversationNotifications.EXTRA_MESSAGE_ID);
        intent.removeExtra(ChatConversationNotifications.EXTRA_CHAT_ID);
        intent.removeExtra(ChatConversationNotifications.EXTRA_ACCOUNT_ID);
        intent.removeExtra(ChatConversationNotifications.EXTRA_MESSAGE_ID);
        intent.setAction(Intent.ACTION_MAIN);
        if (chatId == null || chatId.isEmpty() || chatId.length() > ChatConversationNotification.MAX_ID_CHARS) return;
        JSObject data = new JSObject().put("chatId", chatId);
        if (messageId != null && !messageId.isEmpty() && messageId.length() <= ChatConversationNotification.MAX_ID_CHARS) data.put("messageId", messageId);
        if (accountId != null && accountId.length() <= ChatConversationNotification.MAX_ID_CHARS) data.put("accountId", accountId);
        // Kept until the renderer first listens: a tap that cold-starts the app is not lost.
        notifyListeners("opened", data, true);
    }

    @Override protected void handleOnNewIntent(Intent intent) { opened(intent); }
}
