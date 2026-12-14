package app.gugu.chat;

import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.List;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;

import static org.junit.Assert.*;

public class WeChatChatHistoryTest {
    private static final String PACK = "Chat history_20261214_152340.zip";
    private static final String FOLDER = "Images, videos, and files in chat history/";
    private static final byte[] DOCX = "PK docx bytes".getBytes(StandardCharsets.UTF_8);

    @Rule public TemporaryFolder tmp = new TemporaryFolder();

    /** The pack WeChat 8.0.78 made for one shared docx, entry for entry. */
    @Test public void oneSharedFileComesBackAsThatFile() throws IOException {
        File zip = zip(PACK, "Chat history.txt", "·[File]  导师确认-2024表.docx", FOLDER + "导师确认-2024表.docx", DOCX);
        List<File> files = WeChatChatHistory.unpack(zip, 1 << 20);
        assertEquals(1, files.size());
        assertEquals("导师确认-2024表.docx", files.get(0).getName());
        assertArrayEquals(DOCX, Files.readAllBytes(files.get(0).toPath()));
    }

    @Test public void everyListedFileComesBackInOrder() throws IOException {
        File zip = zip("聊天记录_20261208_125200.zip", "聊天记录.txt", "F2J: [文件] 登记册.xls\nF2J: [文件] 委托书.doc",
                "聊天记录中的文件/登记册.xls", DOCX, "聊天记录中的文件/委托书.doc", DOCX);
        List<File> files = WeChatChatHistory.unpack(zip, 1 << 20);
        assertEquals(2, files.size());
        assertEquals("登记册.xls", files.get(0).getName());
        assertEquals("委托书.doc", files.get(1).getName());
    }

    @Test public void aPackOfTextMessagesComesBackAsTheTranscript() throws IOException {
        File zip = zip(PACK, "Chat history.txt", "F2J: see you at nine");
        List<File> files = WeChatChatHistory.unpack(zip, 1 << 20);
        assertEquals(1, files.size());
        assertEquals("Chat history.txt", files.get(0).getName());
    }

    @Test public void anyOtherZipIsLeftAlone() throws IOException {
        // Named like a pack, but the attachment is not in the transcript.
        assertNull(WeChatChatHistory.unpack(zip(PACK, "Chat history.txt", "·[File]  a.docx", FOLDER + "b.docx", DOCX), 1 << 20));
        // An extra file at the top.
        assertNull(WeChatChatHistory.unpack(zip(PACK, "Chat history.txt", "·[File]  a.docx", FOLDER + "a.docx", DOCX, "notes.md", DOCX), 1 << 20));
        // Two attachment folders, or one nested deeper.
        assertNull(WeChatChatHistory.unpack(zip(PACK, "Chat history.txt", "·[File]  a.docx\n·[File]  b.docx", FOLDER + "a.docx", DOCX, "other/b.docx", DOCX), 1 << 20));
        assertNull(WeChatChatHistory.unpack(zip(PACK, "Chat history.txt", "·[File]  a.docx", FOLDER + "x/a.docx", DOCX), 1 << 20));
        // No transcript.
        assertNull(WeChatChatHistory.unpack(zip(PACK, FOLDER + "a.docx", DOCX), 1 << 20));
        // The right structure under the user's own name.
        assertNull(WeChatChatHistory.unpack(zip("project.zip", "Chat history.txt", "·[File]  a.docx", FOLDER + "a.docx", DOCX), 1 << 20));
    }

    @Test public void aPackLargerThanTheLimitLeavesNothingBehind() throws IOException {
        File zip = zip(PACK, "Chat history.txt", "·[File]  a.docx\n·[File]  b.docx", FOLDER + "a.docx", DOCX, FOLDER + "b.docx", DOCX);
        try {
            WeChatChatHistory.unpack(zip, DOCX.length + 1);
            fail("expected the size limit");
        } catch (IOException expected) {
            assertArrayEquals(new String[] { PACK }, zip.getParentFile().list());
        }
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
