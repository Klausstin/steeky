package io.github.klausstin.steeky;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import android.app.Application;
import android.content.ContentResolver;
import android.content.res.AssetFileDescriptor;
import android.database.Cursor;
import android.net.Uri;

import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.annotation.Config;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.FileNotFoundException;
import java.io.IOException;
import java.io.InputStream;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * Lee los archivos que arma Steeky (js/whatsapp.js) y revisa que StickerProvider le muestre a WhatsApp
 * paquetes que cumplen sus reglas. Los archivos de prueba se armaron con la página real de Steeky.
 */
@RunWith(RobolectricTestRunner.class)
@Config(sdk = 34)
public class BundleReaderTest {
    private Application app;
    private ContentResolver resolver;
    private String authority;

    @Before
    public void setUp() {
        app = RuntimeEnvironment.getApplication();
        resolver = app.getContentResolver();
        authority = StickerProvider.authority(app);
        Robolectric.setupContentProvider(StickerProvider.class, authority);
    }

    static byte[] fixture(String name) throws IOException {
        try (InputStream in = BundleReaderTest.class.getClassLoader().getResourceAsStream(name)) {
            assertNotNull("falta " + name, in);
            return readAll(in);
        }
    }

    static byte[] readAll(InputStream in) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
        return out.toByteArray();
    }

    private BundleReader.Result read(byte[] bytes) throws IOException {
        return BundleReader.read(app, new ByteArrayInputStream(bytes));
    }

    @Test
    public void leeLosDosPaquetesDeSteeky() throws IOException {
        BundleReader.Result r = read(fixture("steeky-paquete.png"));
        assertTrue(r.problems.toString(), r.problems.isEmpty());
        assertEquals(2, r.packs.size());
        PackStore.Pack quietos = r.packs.get(0).pack;
        PackStore.Pack animados = r.packs.get(1).pack;
        assertEquals("prueba1-e1", quietos.id);
        assertEquals("Prueba ñandú", quietos.name);
        assertFalse(quietos.animated);
        assertEquals(3, quietos.count);
        assertEquals("prueba1-a1", animados.id);
        assertEquals("Prueba ñandú animados", animados.name);
        assertTrue(animados.animated);
        assertEquals(3, animados.count);
        assertTrue(r.packs.get(0).isNew);
        assertEquals(1, quietos.version);
        assertEquals(2, PackStore.list(app).size());
    }

    @Test
    public void mandarLoMismoDeNuevoNoCambiaLaVersion() throws IOException {
        byte[] bundle = fixture("steeky-paquete.png");
        read(bundle);
        BundleReader.Result again = read(bundle);
        for (BundleReader.Received rec : again.packs) {
            assertFalse(rec.isNew);
            assertFalse(rec.changed);
            assertEquals(1, rec.pack.version);
        }
        assertEquals(2, PackStore.list(app).size());
    }

    @Test
    public void unPaqueteQueCambiaSubeDeVersion() throws IOException {
        read(fixture("steeky-uno.png"));
        PackStore.Pack before = PackStore.get(app, "uno-e1");
        // El mismo identificador con otros stickers: se simula cambiando el nombre de la carpeta en el archivo.
        byte[] other = fixture("steeky-uno.png");
        replaceAscii(other, "\"Uno solo\"", "\"Uno otro\"");
        BundleReader.Result r = read(fixFirstCustomChunkCrc(other));
        assertTrue(r.packs.get(0).changed);
        assertEquals(before.version + 1, r.packs.get(0).pack.version);
        assertEquals("Uno otro", PackStore.get(app, "uno-e1").name);
    }

    @Test
    public void treintaYUnoSeRepartenEnDosPaquetes() throws IOException {
        BundleReader.Result r = read(fixture("steeky-31.png"));
        assertEquals(2, r.packs.size());
        assertEquals(16, r.packs.get(0).pack.count);
        assertEquals(15, r.packs.get(1).pack.count);
        assertEquals("Grande (1 de 2)", r.packs.get(0).pack.name);
    }

    @Test
    public void loQueVeWhatsAppCumpleSusReglas() throws IOException {
        read(fixture("steeky-paquete.png"));
        read(fixture("steeky-31.png"));
        read(fixture("steeky-uno.png"));
        Uri all = Uri.parse("content://" + authority + "/metadata");
        Map<String, Boolean> packs = new HashMap<>();
        try (Cursor c = resolver.query(all, null, null, null, null)) {
            assertNotNull(c);
            assertEquals(5, c.getCount());
            while (c.moveToNext()) {
                String id = c.getString(c.getColumnIndexOrThrow("sticker_pack_identifier"));
                String name = c.getString(c.getColumnIndexOrThrow("sticker_pack_name"));
                String publisher = c.getString(c.getColumnIndexOrThrow("sticker_pack_publisher"));
                String tray = c.getString(c.getColumnIndexOrThrow("sticker_pack_icon"));
                assertEquals("1", c.getString(c.getColumnIndexOrThrow("image_data_version")));
                assertEquals(0, c.getInt(c.getColumnIndexOrThrow("whatsapp_will_not_cache_stickers")));
                assertTrue(c.getString(c.getColumnIndexOrThrow("sticker_pack_publisher_website")).startsWith("https://"));
                for (String col : new String[]{"android_play_store_link", "ios_app_download_link", "sticker_pack_publisher_email",
                        "sticker_pack_privacy_policy_website", "sticker_pack_license_agreement_website"}) {
                    c.getColumnIndexOrThrow(col);
                }
                boolean animated = c.getInt(c.getColumnIndexOrThrow("animated_sticker_pack")) == 1;
                packs.put(id, animated);
                WhatsAppRules.checkTray(asset(id, tray));
                int count = 0;
                try (Cursor s = resolver.query(Uri.parse("content://" + authority + "/stickers/" + id), null, null, null, null)) {
                    assertNotNull(s);
                    while (s.moveToNext()) {
                        count++;
                        WhatsAppRules.checkEmojis(s.getString(s.getColumnIndexOrThrow("sticker_emoji")));
                        assertNull(s.getString(s.getColumnIndexOrThrow("sticker_accessibility_text")));
                        String file = s.getString(s.getColumnIndexOrThrow("sticker_file_name"));
                        WhatsAppRules.checkSticker(asset(id, file), animated);
                    }
                }
                WhatsAppRules.checkPack(id, name, publisher, count);
            }
        }
        assertEquals(Boolean.TRUE, packs.get("prueba1-a1"));
        assertEquals(Boolean.FALSE, packs.get("prueba1-e1"));

        try (Cursor one = resolver.query(Uri.parse("content://" + authority + "/metadata/uno-e1"), null, null, null, null)) {
            assertNotNull(one);
            assertEquals(1, one.getCount());
        }
        try (Cursor none = resolver.query(Uri.parse("content://" + authority + "/metadata/no-existe"), null, null, null, null)) {
            assertNotNull(none);
            assertEquals(0, none.getCount());
        }
    }

    @Test
    public void noDejaLeerOtrosArchivos() throws IOException {
        read(fixture("steeky-uno.png"));
        for (String bad : new String[]{"pack.json", "..%2Funo-e1%2Fpack.json", "99.webp"}) {
            Uri uri = Uri.parse("content://" + authority + "/stickers_asset/uno-e1/" + bad);
            assertThrows(bad, FileNotFoundException.class, () -> resolver.openAssetFileDescriptor(uri, "r"));
        }
        Uri other = Uri.parse("content://" + authority + "/stickers_asset/..%2F..%2Fshared_prefs/01.webp");
        assertThrows(FileNotFoundException.class, () -> resolver.openAssetFileDescriptor(other, "r"));
    }

    @Test
    public void unPngComunNoEsUnPaquete() throws IOException {
        byte[] plain = stripChunk(fixture("steeky-uno.png"), "stKy");
        assertThrows(BundleReader.NotSteekyException.class, () -> read(plain));
        assertThrows(BundleReader.NotSteekyException.class, () -> read(new byte[]{1, 2, 3}));
        assertTrue(PackStore.list(app).isEmpty());
    }

    @Test
    public void unArchivoRotoNoGuardaNada() throws IOException {
        byte[] broken = fixture("steeky-paquete.png");
        int at = indexOf(broken, "stKy") + 4000;
        broken[at] ^= 0x55;
        try {
            read(broken);
            fail("tendría que fallar");
        } catch (BundleReader.NotSteekyException e) {
            fail("no es que no sea de Steeky: llegó roto");
        } catch (IOException expected) {
            // bien
        }
        assertTrue(PackStore.list(app).isEmpty());
        String[] left = PackStore.root(app).list();
        assertTrue(left == null || left.length == 0);
    }

    @Test
    public void borrarUnPaquete() throws IOException {
        read(fixture("steeky-paquete.png"));
        PackStore.delete(app, "prueba1-e1");
        List<PackStore.Pack> left = PackStore.list(app);
        assertEquals(1, left.size());
        assertEquals("prueba1-a1", left.get(0).id);
    }

    // ---------- Ayudas ----------

    private byte[] asset(String id, String file) throws IOException {
        Uri uri = Uri.parse("content://" + authority + "/stickers_asset/" + id + "/" + file);
        try (AssetFileDescriptor fd = resolver.openAssetFileDescriptor(uri, "r")) {
            assertNotNull(fd);
            try (InputStream in = fd.createInputStream()) {
                return readAll(in);
            }
        }
    }

    private static int indexOf(byte[] a, String ascii) {
        outer:
        for (int i = 0; i + ascii.length() <= a.length; i++) {
            for (int j = 0; j < ascii.length(); j++) {
                if (a[i + j] != (byte) ascii.charAt(j)) continue outer;
            }
            return i;
        }
        return -1;
    }

    private static void replaceAscii(byte[] a, String from, String to) {
        assertEquals(from.length(), to.length());
        int i = indexOf(a, from);
        assertTrue(i >= 0);
        for (int j = 0; j < to.length(); j++) a[i + j] = (byte) to.charAt(j);
    }

    /** Recalcula el CRC del bloque stKy después de tocarlo. */
    private static byte[] fixFirstCustomChunkCrc(byte[] png) {
        int type = indexOf(png, "stKy");
        java.nio.ByteBuffer b = java.nio.ByteBuffer.wrap(png);
        int len = b.getInt(type - 4);
        java.util.zip.CRC32 crc = new java.util.zip.CRC32();
        crc.update(png, type, 4 + len);
        b.putInt(type + 4 + len, (int) crc.getValue());
        return png;
    }

    private static byte[] stripChunk(byte[] png, String name) {
        int type = indexOf(png, name);
        int len = java.nio.ByteBuffer.wrap(png).getInt(type - 4);
        int start = type - 4;
        int end = type + 4 + len + 4;
        byte[] out = new byte[png.length - (end - start)];
        System.arraycopy(png, 0, out, 0, start);
        System.arraycopy(png, end, out, start, png.length - end);
        return out;
    }
}
