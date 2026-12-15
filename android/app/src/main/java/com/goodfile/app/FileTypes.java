package com.goodfile.app;

import android.webkit.MimeTypeMap;

import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

/**
 * Works out what a file is from its name, or from its first bytes when the name says nothing.
 * The table comes first because Android's own list differs between versions and has gaps.
 */
final class FileTypes {
    static final String UNKNOWN = "application/octet-stream";
    static final String APK = "application/vnd.android.package-archive";

    private static final Map<String, String> TABLE = new HashMap<>();

    private static void add(String mime, String... extensions) {
        for (String e : extensions) TABLE.put(e, mime);
    }

    static {
        add("application/pdf", "pdf");
        add("application/msword", "doc", "dot");
        add("application/vnd.openxmlformats-officedocument.wordprocessingml.document", "docx");
        add("application/vnd.ms-excel", "xls");
        add("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "xlsx");
        add("application/vnd.ms-powerpoint", "ppt", "pps");
        add("application/vnd.openxmlformats-officedocument.presentationml.presentation", "pptx");
        add("application/vnd.openxmlformats-officedocument.presentationml.slideshow", "ppsx");
        add("application/vnd.oasis.opendocument.text", "odt");
        add("application/vnd.oasis.opendocument.spreadsheet", "ods");
        add("application/vnd.oasis.opendocument.presentation", "odp");
        add("application/rtf", "rtf");
        add("application/epub+zip", "epub");
        add("application/x-mobipocket-ebook", "mobi");
        add("text/csv", "csv");
        add("text/html", "html", "htm");
        add("text/calendar", "ics");
        add("text/x-vcard", "vcf");
        add("application/json", "json", "geojson");
        add("application/xml", "xml");
        add("text/plain", "txt", "log", "md", "ini", "cfg", "conf", "yml", "yaml", "toml", "tsv",
                "srt", "vtt", "ass", "properties", "gradle", "java", "kt", "js", "mjs", "css", "py", "c",
                "h", "cpp", "cs", "go", "rs", "rb", "php", "sh", "bat", "ps1", "sql", "swift", "dart", "env");
        add("image/jpeg", "jpg", "jpeg", "jfif");
        add("image/png", "png");
        add("image/gif", "gif");
        add("image/webp", "webp");
        add("image/bmp", "bmp");
        add("image/heic", "heic");
        add("image/heif", "heif");
        add("image/avif", "avif");
        add("image/svg+xml", "svg");
        add("image/tiff", "tif", "tiff");
        add("image/x-adobe-dng", "dng");
        add("image/vnd.adobe.photoshop", "psd");
        add("audio/mpeg", "mp3");
        add("audio/mp4", "m4a");
        add("audio/wav", "wav");
        add("audio/aac", "aac");
        add("audio/flac", "flac");
        add("audio/ogg", "ogg", "oga", "opus");
        add("audio/amr", "amr");
        add("audio/midi", "mid", "midi");
        add("audio/x-ms-wma", "wma");
        add("video/mp4", "mp4", "m4v");
        add("video/quicktime", "mov");
        add("video/x-matroska", "mkv");
        add("video/webm", "webm");
        add("video/3gpp", "3gp");
        add("video/x-msvideo", "avi");
        add("video/x-ms-wmv", "wmv");
        add("video/x-flv", "flv");
        add("video/mpeg", "mpg", "mpeg");
        add("video/mp2ts", "mts", "m2ts");
        add("application/zip", "zip");
        add("application/vnd.rar", "rar");
        add("application/x-7z-compressed", "7z");
        add("application/x-tar", "tar");
        add("application/gzip", "gz", "tgz");
        add(APK, "apk");
    }

    private FileTypes() {}

    static String extension(String name) {
        if (name == null) return "";
        String base = name.substring(name.lastIndexOf('/') + 1);
        int dot = base.lastIndexOf('.');
        return dot < 0 || dot == base.length() - 1 ? "" : base.substring(dot + 1).toLowerCase(Locale.US);
    }

    /** Null when the extension is not in our own table. */
    static String fromTable(String name) {
        return TABLE.get(extension(name));
    }

    static String mimeForName(String name) {
        String mime = fromTable(name);
        if (mime == null) mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension(name));
        return mime == null ? UNKNOWN : mime;
    }

    /** Null when the bytes are not recognised. */
    static String sniff(byte[] b, int len) {
        if (len >= 4) {
            if (starts(b, len, 0, "%PDF")) return "application/pdf";
            if ((b[0] & 0xFF) == 0xFF && (b[1] & 0xFF) == 0xD8 && (b[2] & 0xFF) == 0xFF) return "image/jpeg";
            if ((b[0] & 0xFF) == 0x89 && starts(b, len, 1, "PNG")) return "image/png";
            if (starts(b, len, 0, "GIF8")) return "image/gif";
            if (starts(b, len, 0, "RIFF") && starts(b, len, 8, "WEBP")) return "image/webp";
            if (starts(b, len, 0, "RIFF") && starts(b, len, 8, "WAVE")) return "audio/wav";
            if (starts(b, len, 0, "RIFF") && starts(b, len, 8, "AVI ")) return "video/x-msvideo";
            if (starts(b, len, 4, "ftyp")) {
                if (starts(b, len, 8, "hei") || starts(b, len, 8, "mif1")) return "image/heic";
                if (starts(b, len, 8, "avif")) return "image/avif";
                if (starts(b, len, 8, "M4A")) return "audio/mp4";
                if (starts(b, len, 8, "qt")) return "video/quicktime";
                return "video/mp4";
            }
            if (starts(b, len, 0, "ID3")) return "audio/mpeg";
            if (starts(b, len, 0, "fLaC")) return "audio/flac";
            if (starts(b, len, 0, "OggS")) return "audio/ogg";
            if (starts(b, len, 0, "Rar!")) return "application/vnd.rar";
            if (starts(b, len, 0, "7z") && (b[2] & 0xFF) == 0xBC && (b[3] & 0xFF) == 0xAF) return "application/x-7z-compressed";
            if (b[0] == 'P' && b[1] == 'K' && b[2] == 3 && b[3] == 4) return "application/zip";
        }
        return looksLikeText(b, len) ? "text/plain" : null;
    }

    private static boolean starts(byte[] b, int len, int at, String magic) {
        if (len < at + magic.length()) return false;
        for (int i = 0; i < magic.length(); i++) if (b[at + i] != (byte) magic.charAt(i)) return false;
        return true;
    }

    private static boolean looksLikeText(byte[] b, int len) {
        if (len <= 0) return false;
        for (int i = 0; i < len; i++) {
            int c = b[i] & 0xFF;
            if (c < 0x20 && c != '\n' && c != '\r' && c != '\t' && c != '\f' && c != 0x1B) return false;
        }
        return true;
    }

    /** Formats that are plain text inside, so a text viewer can show them when nothing else can. */
    static boolean isTextLike(String mime) {
        return mime.startsWith("text/") || mime.equals("application/json") || mime.equals("application/xml")
                || mime.equals("application/javascript") || mime.equals("application/x-sh");
    }
}
