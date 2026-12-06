package io.github.klausstin.steeky;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;

/**
 * Las reglas que revisa WhatsApp al agregar un paquete, copiadas de StickerPackValidator del ejemplo
 * oficial (github.com/WhatsApp/stickers). Se usan en las pruebas sobre lo que devuelve StickerProvider.
 */
final class WhatsAppRules {
    private WhatsAppRules() {
    }

    static void checkPack(String id, String name, String publisher, int count) {
        assertTrue("identificador: " + id, id.matches("[\\w-.,'\\s]+") && !id.contains("..") && id.length() <= 128);
        assertTrue("nombre: " + name, !name.isEmpty() && name.length() <= 128);
        assertTrue("editor: " + publisher, !publisher.isEmpty() && publisher.length() <= 128);
        assertTrue("cantidad: " + count, count >= 3 && count <= 30);
    }

    static void checkEmojis(String emojis) {
        int n = emojis.isEmpty() ? 0 : emojis.split(",").length;
        assertTrue("emojis: " + emojis, n >= 1 && n <= 3);
    }

    static void checkTray(byte[] png) {
        assertTrue("ícono de más de 50 KB", png.length <= 50 * 1024);
        assertEquals("ícono PNG", "PNG", new String(png, 1, 3, StandardCharsets.US_ASCII));
        ByteBuffer b = ByteBuffer.wrap(png).order(ByteOrder.BIG_ENDIAN);
        int w = b.getInt(16);
        int h = b.getInt(20);
        assertTrue("ancho del ícono " + w, w >= 24 && w <= 512);
        assertTrue("alto del ícono " + h, h >= 24 && h <= 512);
    }

    static void checkSticker(byte[] webp, boolean animatedPack) {
        int max = animatedPack ? 500 * 1024 : 100 * 1024;
        assertTrue("sticker de " + webp.length + " bytes", webp.length <= max);
        assertEquals("RIFF", new String(webp, 0, 4, StandardCharsets.US_ASCII));
        assertEquals("WEBP", new String(webp, 8, 4, StandardCharsets.US_ASCII));
        int width = 0;
        int height = 0;
        int frames = 0;
        int duration = 0;
        int p = 12;
        while (p + 8 <= webp.length) {
            String id = new String(webp, p, 4, StandardCharsets.US_ASCII);
            int size = le32(webp, p + 4);
            int d = p + 8;
            switch (id) {
                case "VP8X":
                    width = le24(webp, d + 4) + 1;
                    height = le24(webp, d + 7) + 1;
                    break;
                case "VP8 ":
                    if (width == 0) {
                        width = (le16(webp, d + 6)) & 0x3fff;
                        height = (le16(webp, d + 8)) & 0x3fff;
                    }
                    break;
                case "VP8L":
                    if (width == 0) {
                        int bits = le32(webp, d + 1);
                        width = (bits & 0x3fff) + 1;
                        height = ((bits >> 14) & 0x3fff) + 1;
                    }
                    break;
                case "ANMF": {
                    int ms = le24(webp, d + 12);
                    assertTrue("cuadro de " + ms + " ms", ms >= 8);
                    frames++;
                    duration += ms;
                    break;
                }
                default:
                    break;
            }
            p = d + size + (size & 1);
        }
        assertEquals("ancho", 512, width);
        assertEquals("alto", 512, height);
        if (animatedPack) {
            assertTrue("un animado necesita más de un cuadro", frames > 1);
            assertTrue("dura " + duration + " ms", duration <= 10_000);
        } else {
            assertFalse("un quieto no puede estar animado", frames > 1);
        }
    }

    private static int le16(byte[] a, int at) {
        return (a[at] & 0xff) | (a[at + 1] & 0xff) << 8;
    }

    private static int le24(byte[] a, int at) {
        return le16(a, at) | (a[at + 2] & 0xff) << 16;
    }

    private static int le32(byte[] a, int at) {
        return le24(a, at) | (a[at + 3] & 0xff) << 24;
    }
}
