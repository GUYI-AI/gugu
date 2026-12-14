package app.gugu.chat;

import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;

import static org.junit.Assert.*;

public class WeChatChatHistoryTest {
    private static final String PACK = "Chat history_20261214_152340.zip";
    private static final String FOLDER = "Images, videos, and files in chat history/";
    private static final byte[] DOCX = "PK docx bytes".getBytes(StandardCharsets.UTF_8);

    @Rule public TemporaryFolder tmp = new TemporaryFolder();

    private static WeChatChatHistory.Budget roomy() {
        return new WeChatChatHistory.Budget(1 << 20, WeChatChatHistory.MAX_FILES);
    }

    /** The pack WeChat 8.0.78 made for one shared docx, entry for entry. */
    @Test public void oneSharedFileComesBackAsThatFile() throws IOException {
        File zip = zip(PACK, "Chat history.txt", "·[File]  导师确认-2024表.docx", FOLDER + "导师确认-2024表.docx", DOCX);
        List<File> files = WeChatChatHistory.unpack(zip, PACK, roomy());
        assertEquals(1, files.size());
        assertEquals("导师确认-2024表.docx", files.get(0).getName());
        assertArrayEquals(DOCX, Files.readAllBytes(files.get(0).toPath()));
    }

    /** Transcript order, not zip order. */
    @Test public void everyListedFileComesBackInTranscriptOrder() throws IOException {
        String pack = "聊天记录_20261208_125200.zip";
        File zip = zip(pack, "聊天记录.txt", "F2J: [文件] 委托书.doc\nF2J: [文件] 登记册.xls",
                "聊天记录中的文件/登记册.xls", DOCX, "聊天记录中的文件/委托书.doc", DOCX);
        List<File> files = WeChatChatHistory.unpack(zip, pack, roomy());
        assertEquals(Arrays.asList("委托书.doc", "登记册.xls"), names(files));
    }

    @Test public void aPackOfTextMessagesComesBackAsTheTranscript() throws IOException {
        File zip = zip(PACK, "Chat history.txt", "F2J: see you at nine");
        assertEquals(Arrays.asList("Chat history.txt"), names(WeChatChatHistory.unpack(zip, PACK, roomy())));
    }

    /** The cache had to rename the copy; the name the sending app gave decides. */
    @Test public void recognisesThePackByItsSourceNameNotItsStoredName() throws IOException {
        File zip = zip("Chat history_20261214_152340 (2).zip", "Chat history.txt", "·[File]  a.docx", FOLDER + "a.docx", DOCX);
        assertEquals(Arrays.asList("a.docx"), names(WeChatChatHistory.unpack(zip, PACK, roomy())));
        assertNull(WeChatChatHistory.unpack(zip, "project.zip", roomy()));
        assertNull(WeChatChatHistory.unpack(zip, null, roomy()));
    }

    @Test public void anyOtherZipIsLeftAlone() throws IOException {
        // An attachment the transcript does not list, and a listed file that is missing.
        assertNull(unpack(zip(PACK, "Chat history.txt", "·[File]  a.docx", FOLDER + "b.docx", DOCX)));
        assertNull(unpack(zip(PACK, "Chat history.txt", "·[File]  a.docx\n·[File]  b.docx", FOLDER + "a.docx", DOCX)));
        // Two files under one name against two listed names: equal counts, but not one to one.
        assertNull(unpack(renameEntry(zip(PACK, "Chat history.txt", "·[File]  a.docx\n·[File]  b.docx",
                FOLDER + "a.docx", DOCX, FOLDER + "c.docx", DOCX), FOLDER + "c.docx", FOLDER + "a.docx")));
        // Files but no [File] lines.
        assertNull(unpack(zip(PACK, "Chat history.txt", "hello", FOLDER + "a.docx", DOCX)));
        // An extra file at the top.
        assertNull(unpack(zip(PACK, "Chat history.txt", "·[File]  a.docx", FOLDER + "a.docx", DOCX, "notes.md", DOCX)));
        // Two attachment folders, or one nested deeper.
        assertNull(unpack(zip(PACK, "Chat history.txt", "·[File]  a.docx\n·[File]  b.docx", FOLDER + "a.docx", DOCX, "other/b.docx", DOCX)));
        assertNull(unpack(zip(PACK, "Chat history.txt", "·[File]  a.docx", FOLDER + "x/a.docx", DOCX)));
        // No transcript.
        assertNull(unpack(zip(PACK, FOLDER + "a.docx", DOCX)));
    }

    @Test public void morePackEntriesThanWeChatCanForwardIsLeftAlone() throws IOException {
        List<Object> entries = new ArrayList<>();
        StringBuilder transcript = new StringBuilder();
        for (int i = 0; i <= WeChatChatHistory.MAX_FILES + 1; i++) {
            transcript.append("·[File]  f").append(i).append(".txt\n");
            entries.add(FOLDER + "f" + i + ".txt");
            entries.add(DOCX);
        }
        entries.add(0, transcript.toString());
        entries.add(0, "Chat history.txt");
        assertNull(unpack(zip(PACK, entries.toArray())));
    }

    /** One share with two packs: the budget is shared, and the pack that does not fit is kept whole. */
    @Test public void theBudgetCoversEveryPackInOneShare() throws IOException {
        WeChatChatHistory.Budget budget = new WeChatChatHistory.Budget(1 << 20, 2);
        File first = zip(PACK, "Chat history.txt", "·[File]  a.docx\n·[File]  b.docx", FOLDER + "a.docx", DOCX, FOLDER + "b.docx", DOCX);
        assertEquals(2, WeChatChatHistory.unpack(first, PACK, budget).size());
        assertEquals(0, budget.files);
        File second = zip(PACK, "Chat history.txt", "·[File]  c.docx", FOLDER + "c.docx", DOCX);
        try {
            WeChatChatHistory.unpack(second, PACK, budget);
            fail("expected the file budget");
        } catch (IOException expected) {
            assertArrayEquals(new String[] { PACK }, second.getParentFile().list());
        }
    }

    @Test public void aPackLargerThanTheByteBudgetLeavesNothingBehindAndSpendsNothing() throws IOException {
        File zip = zip(PACK, "Chat history.txt", "·[File]  a.docx\n·[File]  b.docx", FOLDER + "a.docx", DOCX, FOLDER + "b.docx", DOCX);
        WeChatChatHistory.Budget budget = new WeChatChatHistory.Budget(DOCX.length + 1, 10);
        try {
            WeChatChatHistory.unpack(zip, PACK, budget);
            fail("expected the byte budget");
        } catch (IOException expected) {
            assertArrayEquals(new String[] { PACK }, zip.getParentFile().list());
            assertEquals(DOCX.length + 1, budget.bytes);
            assertEquals(10, budget.files);
        }
    }

    private List<File> unpack(File zip) throws IOException {
        return WeChatChatHistory.unpack(zip, PACK, roomy());
    }

    private static List<String> names(List<File> files) {
        List<String> names = new ArrayList<>();
        for (File file : files) names.add(file.getName());
        return names;
    }

    /** A zip may hold two entries under one name; ZipOutputStream refuses to write that, so rename one in place. */
    private static File renameEntry(File zip, String from, String to) throws IOException {
        byte[] bytes = Files.readAllBytes(zip.toPath());
        byte[] a = from.getBytes(StandardCharsets.UTF_8), b = to.getBytes(StandardCharsets.UTF_8);
        assertEquals(a.length, b.length);
        int renamed = 0;
        for (int i = 0; i + a.length <= bytes.length; i++) {
            if (Arrays.equals(Arrays.copyOfRange(bytes, i, i + a.length), a)) {
                System.arraycopy(b, 0, bytes, i, b.length);
                renamed++;
            }
        }
        assertEquals(2, renamed); // the local header and the central directory
        Files.write(zip.toPath(), bytes);
        return zip;
    }

    /** name, then entry name / content pairs; a String content is UTF-8 text. */
    private File zip(String name, Object... entries) throws IOException {
        File zip = new File(tmp.newFolder(), name);
        try (ZipOutputStream out = new ZipOutputStream(new FileOutputStream(zip))) {
            for (int i = 0; i < entries.length; i += 2) {
                out.putNextEntry(new ZipEntry((String) entries[i]));
                Object body = entries[i + 1];
                out.write(body instanceof String ? ((String) body).getBytes(StandardCharsets.UTF_8) : (byte[]) body);
                out.closeEntry();
            }
        }
        return zip;
    }
}
