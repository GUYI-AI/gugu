package app.gugu.chat;

import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import org.junit.Test;
import static org.junit.Assert.*;

public class ChatInboxTest {
    private static int seq = 0;

    @Test public void onlyConversationMessagesHaveATapTarget() {
        assertFalse(new ChatInbox.Message(ChatInbox.NOTICE_ID_PREFIX + "a", "agent", "A", "alert", 1).hasMessageId());
        assertFalse(new ChatInbox.Message(ChatInbox.LISTED_ID_PREFIX + "b", "agent", "A", "listed", 2).hasMessageId());
        assertTrue(new ChatInbox.Message("c", "agent", "A", "reply", 3).hasMessageId());
    }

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
        ChatInbox.Labels en = EN;
        assertEquals("1 new message", en.messages(1));
        assertEquals("27 new messages", en.messages(27));
        assertEquals("From 4 conversations", en.conversations(4));
        assertEquals("Ann: hi", en.said("Ann", "hi"));
        assertEquals("New messages in 1 conversation", en.unsure(1));
        ChatInbox.Labels zh = ZH;
        assertEquals("27 条新消息", zh.messages(27));
        assertEquals("月魁：好", zh.said("月魁", "好"));
        assertEquals("3 个会话有新消息", zh.unsure(3));
        assertThrows(IllegalArgumentException.class, () -> ChatInbox.Labels.parse("new messages", "{count}", "{count}", "{count}", "{author}{body}", "{count}", "{count}"));
        assertThrows(IllegalArgumentException.class, () -> ChatInbox.Labels.parse(null, "{count}", "{count}", "{count}", "{author}{body}", "{count}", "{count}"));
        assertThrows(IllegalArgumentException.class, () -> ChatInbox.Labels.parse("{count}", "{count}", "{count}", "{count}", "{author}", "{count}", "{count}"));
        assertThrows(IllegalArgumentException.class, () -> ChatInbox.Labels.parse("{count}", "{count}", "{count}", "{count}", "{author}{body}", "new", "{count}"));
    }

    private static final ChatInbox.Labels EN = ChatInbox.Labels.parse("{count} new message", "{count} new messages", "From {count} conversation",
        "From {count} conversations", "{author}: {body}", "New messages in {count} conversation", "New messages in {count} conversations");
    private static final ChatInbox.Labels ZH = ChatInbox.Labels.parse("{count} 条新消息", "{count} 条新消息", "来自 {count} 个会话", "来自 {count} 个会话",
        "{author}：{body}", "{count} 个会话有新消息", "{count} 个会话有新消息");

    private static ChatInbox.Listed found(String chatId, String title, String body, long at) {
        return new ChatInbox.Listed(chatId, title, true, "gugu-chat-" + chatId, "", body, at);
    }

    /** A room found new at a cold start says who wrote its line when the list knew. */
    @Test public void aListedRoomKeepsItsCallersName() {
        ChatInbox inbox = new ChatInbox();
        inbox.listed(Collections.singletonList(new ChatInbox.Listed("g-1", "Team", true, "s", "Ann", "hi", 1L)));
        assertEquals("Ann", inbox.newestFirst().get(0).last().authorName);
        assertEquals("Ann：hi", ZH.said(inbox.newestFirst().get(0).last().authorName, "hi"));
    }

    // ── @@@unsure-count / @@@cold-start-card ──

    /** Rule 1: one unsure conversation and the card names conversations, not messages; more messages do not change that. */
    @Test public void anUnsureConversationKeepsTheTitleOnConversationsEvenAsMoreMessagesCome() {
        ChatInbox inbox = new ChatInbox();
        inbox.add(message("d-1", "dm", "Bob", "Bob", "a"));
        inbox.add(message("d-1", "dm", "Bob", "Bob", "b"));
        assertEquals("2 条新消息", inbox.title(ZH));
        inbox.listed(Collections.singletonList(found("g-1", "Team", "while away", 1L)));
        assertFalse(inbox.exact());
        assertEquals("2 个会话有新消息", inbox.title(ZH));
        for (int i = 0; i < 3; i++) inbox.add(message("g-1", "group", "Team", "Ann", "live " + i));
        assertEquals("still unsure after more messages", "2 个会话有新消息", inbox.title(ZH));
        inbox.add(message("d-2", "dm", "Cy", "Cy", "c"));
        assertEquals("3 个会话有新消息", inbox.title(ZH));
    }

    /** Rule 1: once every unsure conversation is read, the count is known again and the title says how many messages. */
    @Test public void readingTheUnsureConversationsBringsTheMessageCountBack() {
        ChatInbox inbox = new ChatInbox();
        inbox.add(message("d-1", "dm", "Bob", "Bob", "a"));
        inbox.listed(Arrays.asList(found("g-1", "Team", "x", 1L), found("g-2", "Ops", "y", 2L)));
        inbox.read(Collections.singletonList("g-1"));
        assertEquals("2 个会话有新消息", inbox.title(ZH));
        inbox.read(Collections.singletonList("g-2"));
        assertTrue(inbox.exact());
        assertEquals("1 条新消息", inbox.title(ZH));
    }

    /** Rule 1: a line has its count only when it is known. */
    @Test public void aLineShowsItsCountOnlyWhenKnown() {
        ChatInbox inbox = new ChatInbox();
        inbox.add(message("d-1", "dm", "Bob", "Bob", "a"));
        inbox.add(message("d-1", "dm", "Bob", "Bob", "b"));
        inbox.listed(Collections.singletonList(found("g-1", "Team", "x", 1L)));
        inbox.add(message("g-1", "group", "Team", "Ann", "y"));
        List<ChatInbox.Conversation> shown = inbox.newestFirst();
        assertEquals("Team", shown.get(0).head());
        assertEquals("Bob (2)", shown.get(1).head());
    }

    /** Merge: what the card counted before the push card covered it stays; a conversation in both is one line, now unsure. */
    @Test public void aColdStartKeepsTheCardsConversationsAndListsEachConversationOnce() {
        ChatInbox inbox = new ChatInbox();
        inbox.add(message("d-1", "dm", "Bob", "Bob", "a"));
        inbox.add(message("g-1", "group", "Team", "Ann", "b"));
        inbox.add(message("g-1", "group", "Team", "Ann", "c"));
        inbox.listed(Arrays.asList(found("g-1", "Team", "while away", 5L), found("g-2", "Ops", "new here", 6L)));
        List<ChatInbox.Conversation> shown = inbox.newestFirst();
        assertEquals(3, shown.size());
        assertEquals(Arrays.asList("g-2", "g-1", "d-1"), Arrays.asList(shown.get(0).chatId, shown.get(1).chatId, shown.get(2).chatId));
        ChatInbox.Conversation team = shown.get(1);
        assertFalse("counted 2, then more came while away: unknown", team.exact);
        assertEquals("while away", team.last().body);
        assertTrue("untouched conversations keep their known count", shown.get(2).exact);
        assertFalse("an unsure single conversation is not drawn as that conversation", oneUnsure().oneConversation());
    }

    private static ChatInbox oneUnsure() {
        ChatInbox inbox = new ChatInbox();
        inbox.listed(Collections.singletonList(found("g-1", "Team", "x", 1L)));
        return inbox;
    }

    /** Rule 2 and 4: only the push service's card still up is taken over, silently; with nothing left it goes. */
    @Test public void onlyThePushCardStillUpIsTakenOverAndWithNothingLeftItGoes() {
        assertEquals(ChatConversationNotifications.Listing.KEEP, ChatConversationNotifications.whenListed(false, false));
        assertEquals("a dismissed card is not brought back", ChatConversationNotifications.Listing.KEEP, ChatConversationNotifications.whenListed(false, true));
        assertEquals(ChatConversationNotifications.Listing.REDRAW, ChatConversationNotifications.whenListed(true, false));
        assertEquals(ChatConversationNotifications.Listing.CANCEL, ChatConversationNotifications.whenListed(true, true));
    }
}
