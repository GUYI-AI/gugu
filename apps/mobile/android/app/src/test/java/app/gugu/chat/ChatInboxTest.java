package app.gugu.chat;

import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import org.junit.Test;
import static org.junit.Assert.*;

public class ChatInboxTest {
    private static int seq = 0;

    private static ChatConversationNotification message(String chatId, String kind, String title, String author, String body) {
        return ChatConversationNotification.parse("account-1", chatId, "m-" + (++seq), 1_767_225_600_000L + seq, kind,
            title, body, author.toLowerCase(), author, null, null, false, false);
    }

    private static ChatConversationNotification refresh(ChatConversationNotification shown, String authorName) {
        return ChatConversationNotification.parse("account-1", shown.chatId, shown.messageId, shown.sentAt, shown.group ? "group" : "dm",
            shown.title, shown.body, shown.authorId, authorName, null, null, true, false);
    }

    /** The acceptance: seven messages across groups and direct chats, then twenty more, are one card's count. */
    @Test public void sevenAcrossGroupsAndDirectChatsThenTwentyMoreAreOneCount() {
        ChatInbox inbox = new ChatInbox();
        String[][] chats = { { "g-1", "group", "刘威与 Codex 交流" }, { "g-2", "group", "项目讨论" }, { "d-1", "dm", "小林" }, { "g-3", "group", "日常分享" } };
        int[] first = { 0, 0, 0, 0, 0, 0, 1 };
        for (int k : first) inbox.add(message(chats[k][0], chats[k][1], chats[k][2], "月魁", "hello"));
        assertEquals(7, inbox.total());
        assertEquals(2, inbox.newestFirst().size());
        for (int i = 0; i < 20; i++) inbox.add(message(chats[i % 4][0], chats[i % 4][1], chats[i % 4][2], "小夏", "more " + i));
        assertEquals(27, inbox.total());
        assertEquals(4, inbox.newestFirst().size());
        assertEquals("more 19", inbox.newestFirst().get(0).last().body);
    }

    @Test public void theNewestConversationComesFirstAndKeepsOnlyItsLatestMessages() {
        ChatInbox inbox = new ChatInbox();
        for (int i = 0; i < ChatInbox.MAX_MESSAGES + 3; i++) inbox.add(message("g-1", "group", "Team", "Ann", "n" + i));
        inbox.add(message("d-1", "dm", "Bob", "Bob", "hi"));
        List<ChatInbox.Conversation> shown = inbox.newestFirst();
        assertEquals("d-1", shown.get(0).chatId);
        ChatInbox.Conversation team = shown.get(1);
        assertEquals(ChatInbox.MAX_MESSAGES + 3, team.count);
        assertEquals(ChatInbox.MAX_MESSAGES, team.latest.size());
        assertEquals("n" + (ChatInbox.MAX_MESSAGES + 2), team.last().body);
        inbox.add(message("g-1", "group", "Team", "Ann", "again"));
        assertEquals("g-1", inbox.newestFirst().get(0).chatId);
    }

    @Test public void readingAConversationTakesAllOfItAwayAndNothingElse() {
        ChatInbox inbox = new ChatInbox();
        inbox.add(message("g-1", "group", "Team", "Ann", "a"));
        inbox.add(message("g-1", "group", "Team", "Ann", "b"));
        inbox.add(message("d-1", "dm", "Bob", "Bob", "c"));
        assertTrue(inbox.read(Collections.singletonList("g-1")));
        assertEquals(1, inbox.total());
        assertFalse("a conversation the card does not count changes nothing", inbox.read(Arrays.asList("g-1", "x")));
        assertTrue(inbox.read(Collections.singletonList("d-1")));
        assertTrue(inbox.isEmpty());
        assertEquals(0, inbox.total());
    }

    @Test public void aMessageIsCountedOnceAndALateNameOnlyRenamesIt() {
        ChatInbox inbox = new ChatInbox();
        ChatConversationNotification shown = message("g-1", "group", "Team", "Unknown member", "a");
        assertTrue(inbox.add(shown));
        assertFalse(inbox.add(shown));
        assertTrue(inbox.refresh(refresh(shown, "Ann")));
        assertEquals(1, inbox.total());
        assertEquals("Ann", inbox.newestFirst().get(0).last().authorName);
        assertFalse("a refresh never counts a message the card does not hold", inbox.refresh(message("g-2", "group", "Other", "Bob", "b")));
        assertEquals(1, inbox.total());
    }

    @Test public void restoredConversationsKeepTheirOrderAndCounts() {
        ChatInbox inbox = new ChatInbox();
        inbox.add(message("g-1", "group", "Team", "Ann", "a"));
        inbox.add(message("d-1", "dm", "Bob", "Bob", "b"));
        inbox.add(message("d-1", "dm", "Bob", "Bob", "c"));
        ChatInbox again = new ChatInbox();
        for (ChatInbox.Conversation c : inbox.inOrder()) again.restore(c);
        assertEquals(3, again.total());
        assertEquals("d-1", again.newestFirst().get(0).chatId);
    }

    @Test public void pastTheBoundTheOldestConversationStopsCounting() {
        ChatInbox inbox = new ChatInbox();
        for (int i = 0; i <= ChatInbox.MAX_CONVERSATIONS; i++) inbox.add(message("c-" + i, "dm", "P" + i, "P", "x"));
        assertEquals(ChatInbox.MAX_CONVERSATIONS, inbox.newestFirst().size());
        assertFalse(inbox.read(Collections.singletonList("c-0")));
    }

    @Test public void labelsSayOneAndManyInTheAppsLanguage() {
        ChatInbox.Labels en = ChatInbox.Labels.parse("{count} new message", "{count} new messages", "From {count} conversation", "From {count} conversations", "{author}: {body}");
        assertEquals("1 new message", en.messages(1));
        assertEquals("27 new messages", en.messages(27));
        assertEquals("From 4 conversations", en.conversations(4));
        assertEquals("Ann: hi", en.said("Ann", "hi"));
        ChatInbox.Labels zh = ChatInbox.Labels.parse("{count} 条新消息", "{count} 条新消息", "来自 {count} 个会话", "来自 {count} 个会话", "{author}：{body}");
        assertEquals("27 条新消息", zh.messages(27));
        assertEquals("月魁：好", zh.said("月魁", "好"));
        assertThrows(IllegalArgumentException.class, () -> ChatInbox.Labels.parse("new messages", "{count}", "{count}", "{count}", "{author}{body}"));
        assertThrows(IllegalArgumentException.class, () -> ChatInbox.Labels.parse(null, "{count}", "{count}", "{count}", "{author}{body}"));
        assertThrows(IllegalArgumentException.class, () -> ChatInbox.Labels.parse("{count}", "{count}", "{count}", "{count}", "{author}"));
    }
}
