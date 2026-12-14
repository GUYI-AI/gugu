package app.gugu.chat;

import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.io.StringReader;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Enumeration;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;

/**
 * 微信「多选 → 转到其他应用」不管选了几条,都打成一个包交出来:`Chat history_<日期>_<时间>.zip`,里面根目录一份
 * `Chat history.txt`(中文界面是 聊天记录),外加一个放附件的目录。用户分享的是一个 docx,收到的却是这个包。
 * 这里把这种包换回包里的文件;只认这一种结构,对不上的一律当普通 zip(返回 null),❌ 拆用户自己的压缩包。
 */
final class WeChatChatHistory {
    private static final Pattern PACK_NAME = Pattern.compile("^(Chat history|聊天记录)_\\d{8}_\\d{6}\\.zip$");
    private static final Set<String> TRANSCRIPTS = new HashSet<>(Arrays.asList("Chat history.txt", "聊天记录.txt"));
    // 一行一个附件:`·[File]  名字`,群里转出来的带发言人前缀 `某人: [File] 名字`。
    private static final Pattern FILE_LINE = Pattern.compile("\\[(?:File|文件)\\]\\s+(.+?)\\s*$");
    private static final int MAX_TRANSCRIPT_BYTES = 1024 * 1024;

    private WeChatChatHistory() {}

    /**
     * zip 是 WeChat 聊天记录包时,把附件(没有附件时是那份 txt)拆到 zip 所在目录,按包里的顺序返回;不是这种包返回 null。
     * 每个附件都要在 txt 里有一行 `[File] 它的名字`;拆到一半出错删掉已拆出的,抛给调用方。
     */
    static List<File> unpack(File zip, long maxBytes) throws IOException {
        if (!PACK_NAME.matcher(zip.getName()).matches()) return null;
        try (ZipFile pack = new ZipFile(zip)) {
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
                if (rest.isEmpty()) continue; // 附件目录自己的那一项
                if (entry.isDirectory() || rest.contains("/") || rest.contains("\\")) return null;
                attachments.add(entry);
            }
            if (transcript == null) return null;
            Set<String> listed = listedFiles(read(pack, transcript));
            for (ZipEntry attachment : attachments) {
                if (!listed.contains(baseName(attachment))) return null;
            }
            List<ZipEntry> wanted = attachments.isEmpty() ? Collections.singletonList(transcript) : attachments;
            return extract(pack, wanted, zip.getParentFile(), maxBytes);
        }
    }

    private static List<File> extract(ZipFile pack, List<ZipEntry> wanted, File dir, long maxBytes) throws IOException {
        List<File> out = new ArrayList<>();
        long total = 0;
        try {
            for (ZipEntry entry : wanted) {
                File target = GuguSharePlugin.uniqueFile(dir, GuguSharePlugin.safeName(baseName(entry), "shared"));
                out.add(target);
                try (InputStream in = pack.getInputStream(entry); OutputStream sink = new FileOutputStream(target)) {
                    byte[] buffer = new byte[64 * 1024];
                    int n;
                    while ((n = in.read(buffer)) != -1) {
                        total += n;
                        if (total > maxBytes) throw new IOException("chat-history pack unpacks to more than " + maxBytes + " bytes");
                        sink.write(buffer, 0, n);
                    }
                }
            }
            return out;
        } catch (IOException | RuntimeException error) {
            for (File file : out) file.delete();
            throw error;
        }
    }

    private static Set<String> listedFiles(String transcript) throws IOException {
        Set<String> names = new HashSet<>();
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
