package com.goodfile.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.nio.charset.StandardCharsets;
import org.junit.Test;

public class FileTypesTest {
    private static String sniff(String s) {
        byte[] b = s.getBytes(StandardCharsets.ISO_8859_1);
        return FileTypes.sniff(b, b.length);
    }

    @Test
    public void namesThatUsedToFail() {
        assertEquals("application/pdf", FileTypes.fromTable("ใบเสร็จ เดือน 12 #3 100%.PDF"));
        assertEquals("application/vnd.oasis.opendocument.text", FileTypes.fromTable("a.odt"));
        assertEquals("image/heic", FileTypes.fromTable("IMG_1.HEIC"));
        assertEquals("text/plain", FileTypes.fromTable("notes.md"));
        assertEquals(FileTypes.APK, FileTypes.fromTable("my.app.v1.2.apk"));
    }

    @Test
    public void extensionEdges() {
        assertEquals("", FileTypes.extension("README"));
        assertEquals("", FileTypes.extension("dot."));
        assertEquals("", FileTypes.extension("/some.dir/README"));
        assertEquals("", FileTypes.extension(null));
        assertNull(FileTypes.fromTable("file.zzz"));
    }

    @Test
    public void contentDecidesWhenTheNameDoesNot() {
        assertEquals("application/pdf", sniff("%PDF-1.7"));
        assertEquals("image/jpeg", sniff("ÿØÿà"));
        assertEquals("image/heic", sniff("\0\0\0\u0018ftypheic"));
        assertEquals("video/mp4", sniff("\0\0\0\u0018ftypisom"));
        assertEquals("application/zip", sniff("PK\u0003\u0004"));
        assertEquals("text/plain", sniff("hi"));
        assertNull(sniff("\0\1\2\3\4"));
        assertNull(FileTypes.sniff(new byte[0], 0));
        byte[] thai = "สวัสดี".getBytes(StandardCharsets.UTF_8);
        assertEquals("text/plain", FileTypes.sniff(thai, thai.length));
    }

    @Test
    public void textFormatsFallBackToATextViewer() {
        assertTrue(FileTypes.isTextLike("application/json"));
        assertTrue(FileTypes.isTextLike("text/csv"));
    }
}
