package app.gugu.chat;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class AlbumMediaTest {
    @Test
    public void picturesAndVideosGoToTheAlbum() {
        for (String type : new String[] { "image/jpeg", "image/png", "image/gif", "image/webp", "image/heic", "video/mp4", "video/webm" }) {
            assertTrue(type, AlbumMedia.accepts(type));
        }
    }

    @Test
    public void otherFilesKeepTheSavePicker() {
        for (String type : new String[] { "application/pdf", "audio/mpeg", "text/plain", "image/svg+xml", "image/tiff", "image/vnd.adobe.photoshop" }) {
            assertFalse(type, AlbumMedia.accepts(type));
        }
    }
}
