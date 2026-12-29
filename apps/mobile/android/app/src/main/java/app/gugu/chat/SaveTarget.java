package app.gugu.chat;

import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;

/** A staged file written where the person chose. */
interface SaveTarget {
    OutputStream open() throws IOException;

    /** Takes away what is at the chosen place. */
    void discard();

    /** Returns once every byte is written and the target closed; a failure leaves no partial file there. */
    static void write(File source, SaveTarget target) throws IOException {
        try (InputStream in = new FileInputStream(source); OutputStream out = target.open()) {
            if (out == null) throw new IOException("No output stream for the chosen file");
            byte[] buffer = new byte[64 * 1024];
            for (int n; (n = in.read(buffer)) > 0; ) out.write(buffer, 0, n);
        } catch (IOException | RuntimeException error) {
            target.discard();
            throw error;
        }
    }
}
