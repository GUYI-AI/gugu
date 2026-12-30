package app.gugu.chat;

/** Which saved files belong in the phone's photo album. The rest (SVG, TIFF, design files) stay ordinary files. */
final class AlbumMedia {
    private AlbumMedia() {}

    static boolean accepts(String mimeType) {
        if (mimeType.startsWith("video/")) return true;
        return mimeType.startsWith("image/") && !mimeType.startsWith("image/svg") && !mimeType.startsWith("image/vnd.")
                && !mimeType.equals("image/tiff");
    }
}
