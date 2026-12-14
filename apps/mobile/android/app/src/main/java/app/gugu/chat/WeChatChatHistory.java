package app.gugu.chat;

import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.StringReader;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Enumeration;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;

/**
 * WeChat's "forward to another app" (8.0.78+) packs whatever was selected, even a single file, into
 * `Chat history_<date>_<time>.zip`. At its top is one transcript, `Chat history.txt` (`聊天记录.txt` in Chinese), with
 * one `[File] <name>` line per file. Next to it is one folder holding exactly those files.
 *
 * GuguSharePlugin calls this only for a share that WeChat itself sent. It hands on the files in the pack instead of the
 * pack. The transcript is left out when there are files: it only lists them. When the pack has no files (text messages
 * only), the transcript is handed on. Anything that does not match exactly returns null, and the caller shares the zip
 * as it is.
 */
final class WeChatChatHistory {
    private static final Pattern PACK_NAME = Pattern.compile("^(Chat history|聊天记录)_\\d{8}_\\d{6}\\.zip$");
    private static final List<String> TRANSCRIPTS = java.util.Arrays.asList("Chat history.txt", "聊天记录.txt");
    // One line per file: `·[File]  name`; from a group, with the speaker first: `someone: [File] name`.
    private static final Pattern FILE_LINE = Pattern.compile("\\[(?:File|文件)\\]\\s+(.+?)\\s*$");
    private static final int MAX_TRANSCRIPT_BYTES = 1024 * 1024;
    // WeChat forwards at most 100 messages at once; one share unpacks at most that many files in all.
    static final int MAX_FILES = 100;
    // 100 files, the transcript and the folder's own entry.
    private static final int MAX_ENTRIES = MAX_FILES + 2;

    /** What one share may still unpack, across every pack in it (SEND_MULTIPLE). */
    static final class Budget {
        long bytes;
        int files;

        Budget(long bytes, int files) {
            this.bytes = bytes;
            this.files = files;
        }
    }

    private WeChatChatHistory() {}

    /**
     * The pack's files written next to the zip, in transcript order, or null when `sourceName` (the name the sending
     * app gave) and the contents are not exactly such a pack. Throws when the pack matches but does not fit the budget
     * or cannot be read; what was written is deleted first and the budget is left as it was.
     */
    static List<File> unpack(File zip, String sourceName, Budget budget) throws IOException {
        if (sourceName == null || !PACK_NAME.matcher(sourceName).matches()) return null;
        try (ZipFile pack = new ZipFile(zip)) {
            if (pack.size() > MAX_ENTRIES) return null;
            ZipEntry transcript = null;
            String folder = null;
            List<ZipEntry> attachments = new ArrayList<>();
            Enumeration<? extends ZipEntry> entries = pack.entries();
            while (entries.hasMoreElements()) {
                ZipEntry entry = entries.nextElement();
                String name = entry.getName();
                int slash = name.indexOf('/');
                if (slash < 0) {
                    if (entry.isDirectory() || !TRANSCRIPTS.contains(name) || transcript != null) return null;
                    transcript = entry;
                    continue;
                }
                String dir = name.substring(0, slash), rest = name.substring(slash + 1);
                if (dir.isEmpty() || (folder != null && !folder.equals(dir))) return null;
                folder = dir;
                if (rest.isEmpty()) continue; // the folder's own entry
                if (entry.isDirectory() || rest.contains("/") || rest.contains("\\")) return null;
                attachments.add(entry);
            }
            if (transcript == null) return null;
            List<String> listed = listedFiles(read(pack, transcript));
            // Both ways: every file is listed once, and every listed file is there.
            if (listed.size() != attachments.size() || listed.size() != new java.util.HashSet<>(listed).size()) return null;
            Map<String, Integer> order = new HashMap<>();
            for (int i = 0; i < listed.size(); i++) order.put(listed.get(i), i);
            // ...and no two files share a name, so the two lists pair up one to one.
            java.util.Set<String> seen = new java.util.HashSet<>();
            for (ZipEntry attachment : attachments) {
                if (!order.containsKey(baseName(attachment)) || !seen.add(baseName(attachment))) return null;
            }
            Collections.sort(attachments, (a, b) -> order.get(baseName(a)) - order.get(baseName(b)));
            List<ZipEntry> wanted = attachments.isEmpty() ? Collections.singletonList(transcript) : attachments;
            if (wanted.size() > budget.files) throw new IOException("the share unpacks to more than its file budget");
            return extract(pack, wanted, zip.getParentFile(), budget);
        }
    }

    private static List<File> extract(ZipFile pack, List<ZipEntry> wanted, File dir, Budget budget) throws IOException {
        List<File> out = new ArrayList<>();
        long written = 0;
        try {
            for (ZipEntry entry : wanted) {
                File target = GuguSharePlugin.uniqueFile(dir, GuguSharePlugin.safeName(baseName(entry), "shared"));
                out.add(target);
                try (InputStream in = pack.getInputStream(entry); OutputStream sink = new FileOutputStream(target)) {
                    byte[] buffer = new byte[64 * 1024];
                    int n;
                    while ((n = in.read(buffer)) != -1) {
                        // Counts the bytes actually inflated; the sizes in the zip's headers are not trusted.
                        written += n;
                        if (written > budget.bytes) throw new IOException("the share unpacks to more than its byte budget");
                        sink.write(buffer, 0, n);
                    }
                }
            }
        } catch (IOException | RuntimeException error) {
            // Best effort: a file that will not delete stays in this share's cache folder, which pruning removes later.
            for (File file : out) file.delete();
            throw error;
        }
        budget.bytes -= written;
        budget.files -= out.size();
        return out;
    }

    private static List<String> listedFiles(String transcript) throws IOException {
        List<String> names = new ArrayList<>();
        BufferedReader reader = new BufferedReader(new StringReader(transcript));
        String line;
        while ((line = reader.readLine()) != null) {
            Matcher match = FILE_LINE.matcher(line);
            if (match.find()) names.add(match.group(1));
        }
        return names;
    }

    private static String read(ZipFile pack, ZipEntry entry) throws IOException {
        try (InputStream in = pack.getInputStream(entry)) {
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            byte[] buffer = new byte[8 * 1024];
            int n;
            while ((n = in.read(buffer)) != -1) {
                bytes.write(buffer, 0, n);
                if (bytes.size() > MAX_TRANSCRIPT_BYTES) throw new IOException("chat-history transcript larger than 1 MB");
            }
            return new String(bytes.toByteArray(), StandardCharsets.UTF_8);
        }
    }

    private static String baseName(ZipEntry entry) {
        String name = entry.getName();
        return name.substring(name.lastIndexOf('/') + 1);
    }
}
