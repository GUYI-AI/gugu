package app.gugu.chat;

import android.annotation.SuppressLint;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Bundle;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.BitmapShader;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Shader;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Build;
import android.os.PersistableBundle;
import android.service.notification.StatusBarNotification;
import android.text.SpannableStringBuilder;
import android.text.Spanned;
import android.text.style.StyleSpan;
import android.util.Base64;
import android.util.Log;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.app.Person;
import androidx.core.content.LocusIdCompat;
import androidx.core.content.pm.ShortcutInfoCompat;
import androidx.core.content.pm.ShortcutManagerCompat;
import androidx.core.graphics.drawable.IconCompat;
import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * #3416 / notice-fold: one account's new messages, from every conversation, as one card (see ChatInbox). The card shows
 * the total and the latest message; expanded, one line per conversation. With one conversation it is that conversation's
 * own notification: MessagingStyle with the real author as a Person per message, backed by a long-lived conversation
 * shortcut whose icon is the conversation's face (the other person for a direct chat, the group's picture for a group),
 * and a tap opens it. With several it lists them. Either way a tap opens the newest message, the one the closed card
 * shows, in its conversation; a card of several stays for the others, and the one opened leaves it once read. Faces
 * arrive drawn by the renderer from the identity directory; this class only shows them. A face that is missing or
 * unreadable is shown as the unavailable state, never as another identity's picture.
 */
final class ChatConversationNotifications {
    static final String ACTION_OPEN = "app.gugu.chat.OPEN_CHAT_NOTIFICATION";
    static final String EXTRA_CHAT_ID = "chatId";
    static final String EXTRA_ACCOUNT_ID = "accountId";
    /** The message the tap is for; absent when the card only knows the conversation (ChatInbox.listed). */
    static final String EXTRA_MESSAGE_ID = "messageId";
    private static final String EXTRA_OWNER = "gugu_owner";
    /** On the card this class draws: a card under the same tag without it is the push service's. */
    private static final String EXTRA_CARD = "gugu_card";
    private static final String TAG = "GuguChatNotifications";
    /** The id the push service's own cards use with their tag, so this card takes their place. */
    private static final int NOTIFICATION_ID = 0;
    private static final String STORE = "gugu-chat-inbox";
    private static final int UNAVAILABLE_FACE_PX = 192;
    /** A drawn face is at most a few hundred px; larger is not one. */
    private static final int MAX_FACE_PX = 1024;
    private static final int MAX_LINES = 6;

    private ChatConversationNotifications() {}

    /** True when the card is showing with this message (or was refreshed in place). */
    static synchronized boolean show(Context context, ChatConversationNotification n, String channelId, ChatInbox.Labels labels) {
        NotificationManagerCompat manager = NotificationManagerCompat.from(context);
        if (!manager.areNotificationsEnabled()) return false;
        String tag = ChatConversationNotification.cardTag(n.accountId);
        Stored stored = load(context, n.ownerKey());
        if (n.update) {
            // A late picture or name refreshes the card that is still up: it never brings back one the person dismissed.
            if (!isShowing(context, tag) || !stored.inbox.refresh(n)) return false;
        } else if (!stored.inbox.add(n)) {
            return false;
        }
        save(context, n.ownerKey(), stored.inbox, channelId, labels);

        Bitmap conversationFace = decodeFace(n.conversationImage());
        Bitmap authorFace = decodeFace(n.authorImage());
        Intent open = openIntent(context, n.accountId, n.chatId);
        boolean conversation = publishShortcut(context, n,
            IconCompat.createWithBitmap(conversationFace != null ? conversationFace : unavailableFace()), open);
        Face face = new Face(n.chatId, n.messageId, conversationFace, authorFace, conversation);
        return post(context, n.accountId, stored.inbox, channelId, labels, face, !n.update, n.silent);
    }

    /**
     * These conversations were read (here or on another device): they leave the count. A card still up is redrawn without
     * them, silently; when nothing is left it goes. A dismissed card is not brought back.
     */
    static synchronized void read(Context context, String accountId, Collection<String> chatIds, boolean nothingUnread) {
        String owner = ChatConversationNotification.ownerKey(accountId);
        Stored stored = load(context, owner);
        if (nothingUnread) {
            // Nothing of mine is unread: no card, ours or the push service's, and nothing counted.
            GuguOngoingNotification.remove(context, ChatConversationNotification.cardTag(accountId), false);
            NotificationManagerCompat.from(context).cancel(ChatConversationNotification.cardTag(accountId), NOTIFICATION_ID);
            if (!stored.inbox.isEmpty()) save(context, owner, new ChatInbox(), stored.channelId, stored.labels);
            return;
        }
        if (!stored.inbox.read(chatIds)) return;
        save(context, owner, stored.inbox, stored.channelId, stored.labels);
        String tag = ChatConversationNotification.cardTag(accountId);
        // A filtered preview carries no message history. Do not replace it with older private content on a partial read.
        if (GuguOngoingNotification.filtered(tag)) return;
        if (stored.inbox.isEmpty()) {
            GuguOngoingNotification.remove(context, tag, false);
            NotificationManagerCompat.from(context).cancel(tag, NOTIFICATION_ID);
            return;
        }
        if (!isShowing(context, tag) || stored.channelId == null || stored.labels == null) return;
        post(context, accountId, stored.inbox, stored.channelId, stored.labels, null, false, true);
    }

    /** What a cold start does with the conversations it found new (see whenListed). */
    enum Listing { KEEP, CANCEL, REDRAW }

    /**
     * @@@cold-start-card - only the push service's card, still up, is taken over: a card the person dismissed stays gone,
     * and the app's own card is already right. Taken over, it is the card's conversations with the ones found new; when
     * there are none it goes. Always silent: these messages alerted once already.
     */
    static Listing whenListed(boolean pushCardUp, boolean nothingLeft) {
        if (!pushCardUp) return Listing.KEEP;
        return nothingLeft ? Listing.CANCEL : Listing.REDRAW;
    }

    /** A cold start found these conversations new since the app last ran (oldest first); see whenListed. */
    static synchronized void listed(Context context, String accountId, List<ChatInbox.Listed> found, String channelId, ChatInbox.Labels labels) {
        String tag = ChatConversationNotification.cardTag(accountId);
        String owner = ChatConversationNotification.ownerKey(accountId);
        Stored stored = load(context, owner);
        stored.inbox.listed(found);
        // Whatever the card does now, what was found is still unread: the next card counts it too.
        save(context, owner, stored.inbox, channelId, labels);
        switch (whenListed(isPushCardShowing(context, tag), stored.inbox.isEmpty())) {
            case KEEP: return;
            case CANCEL:
                GuguOngoingNotification.remove(context, tag, false);
                NotificationManagerCompat.from(context).cancel(tag, NOTIFICATION_ID);
                return;
            case REDRAW:
                post(context, accountId, stored.inbox, channelId, labels, null, false, true);
        }
    }

    /** Removes what this device holds for one account: its card, what the card counted, and its conversation shortcuts. */
    static synchronized void clear(Context context, String accountId, boolean keepWaitOwner) {
        GuguOngoingNotification.clearAccount(context, ChatConversationNotification.cardTag(accountId), keepWaitOwner);
        NotificationManagerCompat.from(context).cancel(ChatConversationNotification.cardTag(accountId), NOTIFICATION_ID);
        String owner = ChatConversationNotification.ownerKey(accountId);
        context.getSharedPreferences(STORE, Context.MODE_PRIVATE).edit().remove(owner).apply();
        try {
            List<String> ids = new ArrayList<>();
            for (ShortcutInfoCompat shortcut : ShortcutManagerCompat.getShortcuts(context,
                    ShortcutManagerCompat.FLAG_MATCH_DYNAMIC | ShortcutManagerCompat.FLAG_MATCH_CACHED)) {
                PersistableBundle extras = shortcut.getExtras();
                if (extras != null && owner.equals(extras.getString(EXTRA_OWNER))) ids.add(shortcut.getId());
            }
            if (!ids.isEmpty()) ShortcutManagerCompat.removeLongLivedShortcuts(context, ids);
        } catch (RuntimeException failure) {
            Log.w(TAG, "Cannot remove conversation shortcuts", failure);
        }
    }

    /** The pictures of the message being shown now; a redraw after a read has none and draws only names. */
    private static final class Face {
        final String chatId;
        final String messageId;
        final Bitmap conversation;
        final Bitmap author;
        final boolean shortcut;

        Face(String chatId, String messageId, Bitmap conversation, Bitmap author, boolean shortcut) {
            this.chatId = chatId;
            this.messageId = messageId;
            this.conversation = conversation;
            this.author = author;
            this.shortcut = shortcut;
        }
    }

    @SuppressLint("MissingPermission") // areNotificationsEnabled() is checked first; a denial still surfaces as SecurityException below.
    private static boolean post(Context context, String accountId, ChatInbox inbox, String channelId, ChatInbox.Labels labels, Face face, boolean alert, boolean silent) {
        List<ChatInbox.Conversation> conversations = inbox.newestFirst();
        ChatInbox.Conversation top = conversations.get(0);
        ChatInbox.Message latest = top.last();
        boolean exact = inbox.exact();
        String tag = ChatConversationNotification.cardTag(accountId);
        boolean single = conversations.size() == 1;
        Face shown = face != null && face.chatId.equals(top.chatId) ? face : null;

        Intent open = openIntent(context, accountId, top.chatId);
        if (latest.hasMessageId()) open.putExtra(EXTRA_MESSAGE_ID, latest.id);
        Bundle mark = new Bundle();
        mark.putBoolean(EXTRA_CARD, true);
        NotificationCompat.Builder builder = new NotificationCompat.Builder(context, channelId)
            .setSmallIcon(smallIcon(context))
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .addExtras(mark)
            .setWhen(latest.sentAt)
            .setShowWhen(true)
            // Tapping a card of several opens one of them: the others are still unread and stay on it (see read()).
            .setAutoCancel(single)
            // Every new message alerts as its own did before; a redraw (a read, a late picture) never does.
            .setSilent(!alert)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setContentIntent(PendingIntent.getActivity(context, tag.hashCode(), open,
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT));
        // An unsure count is never shown, not even as the app badge's number (@@@unsure-count).
        if (exact) builder.setNumber(inbox.total());
        if (inbox.oneConversation()) {
            Person self = new Person.Builder()
                .setName(context.getApplicationInfo().loadLabel(context.getPackageManager()))
                .setKey("gugu-self-" + ChatConversationNotification.ownerKey(accountId))
                .build();
            NotificationCompat.MessagingStyle style = new NotificationCompat.MessagingStyle(self);
            // Android 11+ draws a conversation's title from its shortcut, so the total is the card's number (the app badge).
            if (top.group) style.setConversationTitle(top.title).setGroupConversation(true);
            for (ChatInbox.Message message : top.latest) {
                Person.Builder author = new Person.Builder().setName(message.authorName).setKey(message.personKey);
                // Only the message being shown now has its author's face; earlier ones are drawn by name, never by a guess.
                if (shown != null && message.id.equals(shown.messageId)) {
                    author.setIcon(IconCompat.createWithBitmap(shown.author != null ? shown.author : unavailableFace()));
                }
                style.addMessage(new NotificationCompat.MessagingStyle.Message(message.body, message.sentAt, author.build()));
            }
            builder.setStyle(style).setContentText(latest.body);
            // Before Android 9 the conversation's face is the large icon; later versions draw it from the shortcut.
            if (shown != null) builder.setLargeIcon(shown.conversation != null ? shown.conversation : unavailableFace());
            if (shown == null || shown.shortcut) builder.setShortcutId(top.shortcutId).setLocusId(new LocusIdCompat(top.shortcutId));
        } else {
            String title = inbox.title(labels);
            NotificationCompat.InboxStyle style = new NotificationCompat.InboxStyle().setBigContentTitle(title);
            // "From 3 conversations" says nothing a title of conversations has not.
            if (exact) style.setSummaryText(labels.conversations(conversations.size()));
            for (int i = 0; i < Math.min(MAX_LINES, conversations.size()); i++) style.addLine(line(conversations.get(i), labels));
            builder.setStyle(style).setContentTitle(title).setContentText(top.title + " · " + preview(top, latest, labels));
        }
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O && alert) {
            // Before channels existed, sound and vibration are the notification's own.
            builder.setDefaults(silent ? NotificationCompat.DEFAULT_VIBRATE : NotificationCompat.DEFAULT_ALL);
        }
        try {
            List<CharSequence> lines = new ArrayList<>();
            for (int i = 0; i < Math.min(MAX_LINES, conversations.size()); i++) lines.add(line(conversations.get(i), labels));
            GuguOngoingNotification.messages(context, tag, builder.build(), inbox.title(labels), lines, alert, false);
            NotificationManagerCompat.from(context).cancel(tag, NOTIFICATION_ID);
            return true;
        } catch (SecurityException denied) {
            return false;
        }
    }

    /** "项目讨论 (3)  月魁：…" — the conversation in bold, how many, its latest message. */
    private static CharSequence line(ChatInbox.Conversation conversation, ChatInbox.Labels labels) {
        String head = conversation.head();
        SpannableStringBuilder out = new SpannableStringBuilder(head);
        out.setSpan(new StyleSpan(Typeface.BOLD), 0, head.length(), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
        return out.append("  ").append(preview(conversation, conversation.last(), labels));
    }

    /** A group's message says who wrote it; a direct chat's is the other person's. */
    private static String preview(ChatInbox.Conversation conversation, ChatInbox.Message message, ChatInbox.Labels labels) {
        return conversation.group && !message.authorName.isEmpty() ? labels.said(message.authorName, message.body) : message.body;
    }

    static Intent openIntent(Context context, String accountId, String chatId) {
        return new Intent(context, MainActivity.class)
            .setAction(ACTION_OPEN)
            // Unique per conversation: PendingIntents match on action and data, not on extras.
            .setData(Uri.parse("gugu-chat-notification:" + ChatConversationNotification.ownerKey(accountId) + ":" + Integer.toHexString(chatId.hashCode())))
            .putExtra(EXTRA_CHAT_ID, chatId)
            .putExtra(EXTRA_ACCOUNT_ID, accountId)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
    }

    // ── What the card counts, kept across the app being stopped ──────────────

    private static final class Stored {
        final ChatInbox inbox;
        final String channelId;
        final ChatInbox.Labels labels;

        Stored(ChatInbox inbox, String channelId, ChatInbox.Labels labels) {
            this.inbox = inbox;
            this.channelId = channelId;
            this.labels = labels;
        }
    }

    /** Keyed by the account's owner key, never its raw id. Unreadable storage starts empty and says so. */
    private static Stored load(Context context, String owner) {
        ChatInbox inbox = new ChatInbox();
        String raw = context.getSharedPreferences(STORE, Context.MODE_PRIVATE).getString(owner, null);
        if (raw == null) return new Stored(inbox, null, null);
        try {
            JSONObject root = new JSONObject(raw);
            JSONArray conversations = root.getJSONArray("conversations");
            for (int i = 0; i < conversations.length(); i++) {
                JSONObject c = conversations.getJSONObject(i);
                JSONArray messages = c.getJSONArray("latest");
                List<ChatInbox.Message> latest = new ArrayList<>();
                for (int j = 0; j < messages.length(); j++) {
                    JSONObject m = messages.getJSONObject(j);
                    latest.add(new ChatInbox.Message(m.getString("id"), m.getString("person"), m.getString("author"), m.getString("body"), m.getLong("at")));
                }
                inbox.restore(new ChatInbox.Conversation(c.getString("chat"), c.getString("title"), c.getBoolean("group"),
                    c.getString("shortcut"), c.getInt("count"), c.getBoolean("exact"), latest));
            }
            JSONObject l = root.getJSONObject("labels");
            return new Stored(inbox, root.getString("channel"), ChatInbox.Labels.parse(l.getString("messagesOne"), l.getString("messagesOther"),
                l.getString("conversationsOne"), l.getString("conversationsOther"), l.getString("authorSaid"), l.getString("unsureOne"), l.getString("unsureOther")));
        } catch (JSONException | IllegalArgumentException unreadable) {
            Log.e(TAG, "Stored message card is unreadable; counting starts again", unreadable);
            return new Stored(new ChatInbox(), null, null);
        }
    }

    private static void save(Context context, String owner, ChatInbox inbox, String channelId, ChatInbox.Labels labels) {
        try {
            JSONArray conversations = new JSONArray();
            for (ChatInbox.Conversation c : inbox.inOrder()) {
                JSONArray latest = new JSONArray();
                for (ChatInbox.Message m : c.latest) {
                    latest.put(new JSONObject().put("id", m.id).put("person", m.personKey).put("author", m.authorName).put("body", m.body).put("at", m.sentAt));
                }
                conversations.put(new JSONObject().put("chat", c.chatId).put("title", c.title).put("group", c.group)
                    .put("shortcut", c.shortcutId).put("count", c.count).put("exact", c.exact).put("latest", latest));
            }
            JSONObject root = new JSONObject().put("conversations", conversations);
            if (channelId != null && labels != null) {
                root.put("channel", channelId).put("labels", new JSONObject().put("messagesOne", labels.messagesOne)
                    .put("messagesOther", labels.messagesOther).put("conversationsOne", labels.conversationsOne)
                    .put("conversationsOther", labels.conversationsOther).put("authorSaid", labels.authorSaid)
                    .put("unsureOne", labels.unsureOne).put("unsureOther", labels.unsureOther));
            }
            context.getSharedPreferences(STORE, Context.MODE_PRIVATE).edit().putString(owner, root.toString()).apply();
        } catch (JSONException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    private static boolean publishShortcut(Context context, ChatConversationNotification n, IconCompat icon, Intent open) {
        try {
            PersistableBundle extras = new PersistableBundle();
            extras.putString(EXTRA_OWNER, n.ownerKey());
            ShortcutInfoCompat.Builder shortcut = new ShortcutInfoCompat.Builder(context, n.shortcutId())
                .setShortLabel(n.title)
                .setLongLived(true)
                .setIsConversation()
                .setIcon(icon)
                .setIntent(open)
                .setLocusId(new LocusIdCompat(n.shortcutId()))
                .setExtras(extras);
            // A direct conversation is about one person; a group's members are not listed here.
            if (!n.group) shortcut.setPerson(new Person.Builder().setName(n.authorName).setKey(n.personKey()).build());
            return ShortcutManagerCompat.pushDynamicShortcut(context, shortcut.build());
        } catch (RuntimeException failure) {
            // Locked user or a shortcut limit: the message is still shown, as a plain notification.
            Log.w(TAG, "Cannot publish the conversation shortcut", failure);
            return false;
        }
    }

    private static boolean isShowing(Context context, String tag) {
        if (GuguOngoingNotification.filtered(tag)) return false;
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager == null) return false;
        for (StatusBarNotification shown : manager.getActiveNotifications()) {
            if (shown.getTag() == null && shown.getId() == GuguOngoingNotification.ID && GuguOngoingNotification.hasChat(tag)) return true;
            if (tag.equals(shown.getTag()) && shown.getId() == NOTIFICATION_ID) return true;
        }
        return false;
    }

    /** The push service's card for this account is up: same tag and id, and not drawn here. */
    private static boolean isPushCardShowing(Context context, String tag) {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager == null) return false;
        for (StatusBarNotification shown : manager.getActiveNotifications()) {
            if (tag.equals(shown.getTag()) && shown.getId() == NOTIFICATION_ID) return !shown.getNotification().extras.getBoolean(EXTRA_CARD, false);
        }
        return false;
    }

    private static int smallIcon(Context context) {
        int icon = context.getResources().getIdentifier("ic_stat_gugu", "drawable", context.getPackageName());
        return icon != 0 ? icon : context.getApplicationInfo().icon;
    }

    /** A drawn face as a round bitmap; null when it is absent, malformed or not the size of a face. */
    private static Bitmap decodeFace(String base64) {
        if (base64 == null) return null;
        try {
            byte[] bytes = Base64.decode(base64, Base64.DEFAULT);
            BitmapFactory.Options bounds = new BitmapFactory.Options();
            bounds.inJustDecodeBounds = true;
            BitmapFactory.decodeByteArray(bytes, 0, bytes.length, bounds);
            if (bounds.outWidth <= 0 || bounds.outHeight <= 0 || bounds.outWidth > MAX_FACE_PX || bounds.outHeight > MAX_FACE_PX) return null;
            Bitmap decoded = BitmapFactory.decodeByteArray(bytes, 0, bytes.length);
            return decoded == null ? null : round(decoded);
        } catch (IllegalArgumentException | OutOfMemoryError malformed) {
            return null;
        }
    }

    private static Bitmap round(Bitmap square) {
        int side = Math.min(square.getWidth(), square.getHeight());
        Bitmap out = Bitmap.createBitmap(side, side, Bitmap.Config.ARGB_8888);
        Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        paint.setShader(new BitmapShader(Bitmap.createBitmap(square, (square.getWidth() - side) / 2, (square.getHeight() - side) / 2, side, side),
            Shader.TileMode.CLAMP, Shader.TileMode.CLAMP));
        new Canvas(out).drawCircle(side / 2f, side / 2f, side / 2f, paint);
        return out;
    }

    /** The explicit "picture unavailable" face: a neutral disc, never another identity's picture. */
    private static Bitmap unavailableFace() {
        Bitmap out = Bitmap.createBitmap(UNAVAILABLE_FACE_PX, UNAVAILABLE_FACE_PX, Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(out);
        Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        float half = UNAVAILABLE_FACE_PX / 2f;
        paint.setColor(0xFF8E8E93);
        canvas.drawCircle(half, half, half, paint);
        paint.setColor(0xFFC7C7CC);
        paint.setStyle(Paint.Style.STROKE);
        paint.setStrokeWidth(6f);
        canvas.drawCircle(half, half, half - 3f, paint);
        return out;
    }
}
