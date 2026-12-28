package app.gugu.chat;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertThrows;

import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.file.Files;

public class SaveTargetTest {
    @Rule
    public TemporaryFolder folder = new TemporaryFolder();

    private static final byte[] BYTES = new byte[200_000];

    private static final class Chosen implements SaveTarget {
        final OutputStream out;
        int discarded;

        Chosen(OutputStream out) {
            this.out = out;
        }

        @Override
        public OutputStream open() {
            return out;
        }

        @Override
        public void discard() {
            discarded++;
        }
    }

    private File staged() throws IOException {
        File file = folder.newFile();
        Files.write(file.toPath(), BYTES);
        return file;
    }

    @Test
    public void writesEveryByteAndKeepsIt() throws IOException {
        ByteArrayOutputStream written = new ByteArrayOutputStream();
        Chosen target = new Chosen(written);
        SaveTarget.write(staged(), target);
        assertArrayEquals(BYTES, written.toByteArray());
        assertEquals(0, target.discarded);
    }

    @Test
    public void discardsWhatAFailedWriteLeft() throws IOException {
        Chosen target = new Chosen(new OutputStream() {
            @Override
            public void write(int b) throws IOException {
                throw new IOException("no space left");
            }
        });
        File staged = staged();
        assertThrows(IOException.class, () -> SaveTarget.write(staged, target));
        assertEquals(1, target.discarded);
    }

    @Test
    public void aFailedCloseIsNotASave() throws IOException {
        Chosen target = new Chosen(new ByteArrayOutputStream() {
            @Override
            public void close() throws IOException {
                throw new IOException("the provider refused the file");
            }
        });
        File staged = staged();
        assertThrows(IOException.class, () -> SaveTarget.write(staged, target));
        assertEquals(1, target.discarded);
    }
}
