package app.gugu.chat;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Collections;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;

/**
 * @@@chat-inbox - what one account's single message card counts: every conversation with messages it announced that are
 * not read yet, newest last. A message adds to its conversation; reading a conversation takes all of it away. Dismissing
 * the card changes nothing here: the messages are still unread, so the next card counts them too. Pure: the presenter
 * (ChatConversationNotifications) stores it and draws it.
 */
final class ChatInbox {
    /** Kept per conversation for the conversation's own card; the count goes on past it. */
    static final int MAX_MESSAGES = 5;
    /** Past this many conversations the oldest one is no longer counted. */
    static final int MAX_CONVERSATIONS = 100;

    static final class Message {
        final String id;
        final String personKey;
        final String authorName;
        final String body;
        final long sentAt;

        Message(String id, String personKey, String authorName, String body, long sentAt) {
            this.id = id;
            this.personKey = personKey;
            this.authorName = authorName;
            this.body = body;
            this.sentAt = sentAt;
        }
    }

    static final class Conversation {
        final String chatId;
        final String title;
        final boolean group;
        final String shortcutId;
        final int count;
        /** Oldest first, at most MAX_MESSAGES. */
        final List<Message> latest;

        Conversation(String chatId, String title, boolean group, String shortcutId, int count, List<Message> latest) {
            this.chatId = chatId;
            this.title = title;
            this.group = group;
            this.shortcutId = shortcutId;
            this.count = count;
            this.latest = Collections.unmodifiableList(new ArrayList<>(latest));
        }

        Message last() { return latest.get(latest.size() - 1); }
    }

    /**
     * The card's words in the app's language, as the renderer gives them: templates with {count}, singular and plural,
     * and how a group's line says who wrote its latest message ({author}, {body}).
     */
    static final class Labels {
        static final int MAX_CHARS = 120;
        final String messagesOne;
        final String messagesOther;
        final String conversationsOne;
        final String conversationsOther;
        final String authorSaid;

        private Labels(String messagesOne, String messagesOther, String conversationsOne, String conversationsOther, String authorSaid) {
            this.messagesOne = messagesOne;
            this.messagesOther = messagesOther;
            this.conversationsOne = conversationsOne;
            this.conversationsOther = conversationsOther;
            this.authorSaid = authorSaid;
        }

        static Labels parse(String messagesOne, String messagesOther, String conversationsOne, String conversationsOther, String authorSaid) {
            return new Labels(template(messagesOne, "{count}"), template(messagesOther, "{count}"), template(conversationsOne, "{count}"),
                template(conversationsOther, "{count}"), template(template(authorSaid, "{author}"), "{body}"));
        }

        private static String template(String value, String slot) {
            if (value == null || !value.contains(slot) || value.length() > MAX_CHARS) throw new IllegalArgumentException("Invalid label");
            return value;
        }

        String said(String author, String body) { return authorSaid.replace("{author}", author).replace("{body}", body); }

        String messages(int count) { return (count == 1 ? messagesOne : messagesOther).replace("{count}", Integer.toString(count)); }

        String conversations(int count) { return (count == 1 ? conversationsOne : conversationsOther).replace("{count}", Integer.toString(count)); }
    }

    private final LinkedHashMap<String, Conversation> conversations = new LinkedHashMap<>();

    /** A conversation as stored, in order (oldest first); see ChatConversationNotifications for the storage. */
    void restore(Conversation conversation) {
        if (conversation.count > 0 && !conversation.latest.isEmpty()) put(conversation);
    }

    /** A new message: its conversation moves to the top with one more. False when this message was counted already. */
    boolean add(ChatConversationNotification n) {
        Conversation held = conversations.get(n.chatId);
        ArrayDeque<Message> latest = new ArrayDeque<>();
        int count = 1;
        if (held != null) {
            for (Message message : held.latest) {
                if (message.id.equals(n.messageId)) return false;
                latest.add(message);
            }
            count = held.count + 1;
        }
        latest.add(new Message(n.messageId, n.personKey(), n.authorName, n.body, n.sentAt));
        while (latest.size() > MAX_MESSAGES) latest.removeFirst();
        conversations.remove(n.chatId);
        put(new Conversation(n.chatId, n.title, n.group, n.shortcutId(), count, new ArrayList<>(latest)));
        return true;
    }

    /** A late name for a message already counted (its pictures come the same way): counts stay, order stays. */
    boolean refresh(ChatConversationNotification n) {
        Conversation held = conversations.get(n.chatId);
        if (held == null) return false;
        List<Message> latest = new ArrayList<>();
        boolean found = false;
        for (Message message : held.latest) {
            if (message.id.equals(n.messageId)) {
                latest.add(new Message(message.id, n.personKey(), n.authorName, message.body, message.sentAt));
                found = true;
            } else {
                latest.add(message);
            }
        }
        if (!found) return false;
        conversations.put(n.chatId, new Conversation(held.chatId, held.title, held.group, held.shortcutId, held.count, latest));
        return true;
    }

    /** These conversations were read: their messages leave the count. True when any was counted. */
    boolean read(Collection<String> chatIds) {
        boolean changed = false;
        for (String chatId : chatIds) changed |= conversations.remove(chatId) != null;
        return changed;
    }

    int total() {
        int total = 0;
        for (Conversation conversation : conversations.values()) total += conversation.count;
        return total;
    }

    boolean isEmpty() { return conversations.isEmpty(); }

    /** Newest first: the first one holds the latest message. */
    List<Conversation> newestFirst() {
        List<Conversation> out = new ArrayList<>(conversations.values());
        Collections.reverse(out);
        return out;
    }

    /** Oldest first, as restore() takes them back. */
    Collection<Conversation> inOrder() { return Collections.unmodifiableCollection(conversations.values()); }

    private void put(Conversation conversation) {
        conversations.put(conversation.chatId, conversation);
        Iterator<String> oldest = conversations.keySet().iterator();
        while (conversations.size() > MAX_CONVERSATIONS) {
            oldest.next();
            oldest.remove();
        }
    }
}
