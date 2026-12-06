package io.github.klausstin.steeky;

import android.content.Context;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.DataInputStream;
import java.io.EOFException;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.zip.CRC32;

/**
 * Lee el archivo que comparte Steeky: una imagen PNG común (una vista previa del paquete) que lleva
 * adentro un bloque privado "stKy" con los paquetes. Chrome deja compartir hasta 10 archivos por vez,
 * así que los stickers viajan todos juntos en uno solo.
 *
 * <p>Contenido del bloque "stKy":
 * <ol>
 *   <li>4 bytes (big endian): largo N del encabezado.</li>
 *   <li>N bytes: JSON en UTF-8, por ejemplo
 *       {"app":"steeky","v":1,"packs":[{"id":"abc-e1","name":"Memes","animated":false,"tray":2345,"stickers":[1234,…]}]}</li>
 *   <li>Por cada paquete, en orden: el ícono PNG (tray bytes) y después cada sticker WebP (los largos de stickers).</li>
 * </ol>
 * El mismo formato se arma en js/whatsapp.js.
 */
final class BundleReader {
    private static final byte[] PNG_SIGNATURE = {(byte) 0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'};
    private static final int MAX_HEADER = 1 << 20;
    private static final int MAX_TRAY = 50 * 1024;
    private static final int MAX_STATIC = 100 * 1024;
    private static final int MAX_ANIMATED = 500 * 1024;
    private static final int MAX_NAME = 128;

    private BundleReader() {
    }

    /** El archivo no es un paquete de Steeky. */
    static final class NotSteekyException extends IOException {
        NotSteekyException() {
            super("No es un paquete de Steeky");
        }
    }

    static final class Received {
        final PackStore.Pack pack;
        final boolean isNew;
        final boolean changed;

        Received(PackStore.Pack pack, boolean isNew, boolean changed) {
            this.pack = pack;
            this.isNew = isNew;
            this.changed = changed;
        }
    }

    static final class Result {
        final List<Received> packs = new ArrayList<>();
        final List<String> problems = new ArrayList<>();
    }

    private static final class Staged {
        final File dir;
        final String id;
        final String name;
        final boolean animated;
        final int count;
        final String hash;

        Staged(File dir, String id, String name, boolean animated, int count, String hash) {
            this.dir = dir;
            this.id = id;
            this.name = name;
            this.animated = animated;
            this.count = count;
            this.hash = hash;
        }
    }

    static Result read(Context c, InputStream raw) throws IOException {
        DataInputStream in = new DataInputStream(new BufferedInputStream(raw, 64 * 1024));
        byte[] sig = new byte[8];
        try {
            in.readFully(sig);
        } catch (EOFException e) {
            throw new NotSteekyException();
        }
        for (int i = 0; i < 8; i++) {
            if (sig[i] != PNG_SIGNATURE[i]) throw new NotSteekyException();
        }
        while (true) {
            int len;
            byte[] type = new byte[4];
            try {
                len = in.readInt();
                in.readFully(type);
            } catch (EOFException e) {
                throw new NotSteekyException();
            }
            if (len < 0) throw new NotSteekyException();
            String name = new String(type, StandardCharsets.US_ASCII);
            if (name.equals("stKy")) return readBundle(c, in, len, type);
            if (name.equals("IEND")) throw new NotSteekyException();
            skipFully(in, (long) len + 4); // datos + CRC
        }
    }

    private static Result readBundle(Context c, DataInputStream in, int len, byte[] type) throws IOException {
        CRC32 crc = new CRC32();
        crc.update(type);
        ChunkStream chunk = new ChunkStream(in, len, crc);
        DataInputStream p = new DataInputStream(chunk);
        Result result = new Result();
        List<Staged> staged = new ArrayList<>();
        PackStore.cleanStaging(c);
        try {
            int headerLen = p.readInt();
            if (headerLen <= 0 || headerLen > MAX_HEADER) throw new NotSteekyException();
            byte[] header = new byte[headerLen];
            p.readFully(header);
            JSONObject root = new JSONObject(new String(header, StandardCharsets.UTF_8));
            if (!"steeky".equals(root.optString("app")) || root.optInt("v") != 1) throw new NotSteekyException();
            JSONArray packs = root.getJSONArray("packs");
            for (int i = 0; i < packs.length(); i++) {
                Staged s = readPack(c, p, packs.getJSONObject(i), result.problems);
                if (s != null) staged.add(s);
            }
            skipFully(p, chunk.left);
            int stored = in.readInt();
            if (stored != (int) crc.getValue()) throw new IOException("El archivo llegó incompleto");
            long now = System.currentTimeMillis();
            for (Staged s : staged) {
                PackStore.Pack old = PackStore.get(c, s.id);
                boolean changed = old == null || !old.hash.equals(s.hash) || !old.name.equals(s.name);
                // WhatsApp vuelve a leer el paquete cuando cambia este número.
                int version = old == null ? 1 : (changed ? old.version + 1 : old.version);
                // La lista va de lo más nuevo a lo más viejo; dentro de un mismo envío, en el orden de Steeky.
                PackStore.Pack pack = new PackStore.Pack(s.id, s.name, s.animated, s.count, version, s.hash,
                        now - result.packs.size());
                PackStore.commit(c, s.dir, pack);
                result.packs.add(new Received(pack, old == null, changed));
            }
            return result;
        } catch (JSONException e) {
            throw new NotSteekyException();
        } finally {
            for (Staged s : staged) PackStore.deleteTree(s.dir);
        }
    }

    private static Staged readPack(Context c, DataInputStream p, JSONObject o, List<String> problems)
            throws IOException, JSONException {
        String id = o.getString("id");
        String name = o.optString("name", "").trim();
        if (name.isEmpty()) name = "Steeky";
        if (name.length() > MAX_NAME) name = name.substring(0, MAX_NAME);
        boolean animated = o.optBoolean("animated", false);
        int trayLen = o.getInt("tray");
        JSONArray lens = o.getJSONArray("stickers");
        int count = lens.length();
        long total = trayLen;
        int maxSticker = animated ? MAX_ANIMATED : MAX_STATIC;
        boolean sizesOk = trayLen > 0 && trayLen <= MAX_TRAY;
        for (int i = 0; i < count; i++) {
            int l = lens.getInt(i);
            if (l <= 0 || l > maxSticker) sizesOk = false;
            total += Math.max(0, l);
        }
        String problem = null;
        if (!PackStore.validId(id)) {
            problem = String.format(Locale.ROOT, "«%s» tiene un nombre interno que WhatsApp no acepta.", name);
        } else if (count < 3 || count > 30) {
            problem = String.format(Locale.ROOT, "«%s» tiene %d stickers y WhatsApp pide entre 3 y 30.", name, count);
        } else if (!sizesOk) {
            problem = String.format(Locale.ROOT, "«%s» tiene stickers más pesados de lo que acepta WhatsApp.", name);
        }
        if (problem != null) {
            problems.add(problem);
            skipFully(p, total);
            return null;
        }

        File dir = PackStore.newStaging(c);
        try {
            CRC32 hash = new CRC32();
            byte[] head = new byte[32];
            copy(p, new File(dir, PackStore.TRAY), trayLen, hash, head);
            if (!startsWith(head, PNG_SIGNATURE)) problem = "el ícono no es un PNG";
            for (int i = 0; i < count && problem == null; i++) {
                copy(p, new File(dir, PackStore.Pack.stickerFile(i)), lens.getInt(i), hash, head);
                if (!isWebp(head)) problem = "hay un sticker que no es WebP";
                else if (isAnimatedWebp(head) != animated) {
                    problem = animated ? "hay un sticker quieto en un paquete animado" : "hay un sticker animado en un paquete de quietos";
                }
            }
            if (problem != null) {
                problems.add(String.format(Locale.ROOT, "«%s» no se pudo guardar: %s.", name, problem));
                // Saltear lo que quede de este paquete para seguir con el siguiente.
                long read = trayLen;
                for (int i = 0; i < count; i++) {
                    if (new File(dir, PackStore.Pack.stickerFile(i)).isFile()) read += lens.getInt(i);
                }
                skipFully(p, total - read);
                PackStore.deleteTree(dir);
                return null;
            }
            String version = Long.toHexString(hash.getValue()) + "-" + Long.toHexString(total);
            return new Staged(dir, id, name, animated, count, version);
        } catch (IOException | JSONException | RuntimeException e) {
            PackStore.deleteTree(dir);
            throw e;
        }
    }

    private static void copy(InputStream in, File f, int len, CRC32 hash, byte[] head) throws IOException {
        java.util.Arrays.fill(head, (byte) 0);
        byte[] buf = new byte[16 * 1024];
        int left = len;
        int headFill = 0;
        try (OutputStream out = new FileOutputStream(f)) {
            while (left > 0) {
                int n = in.read(buf, 0, Math.min(buf.length, left));
                if (n < 0) throw new EOFException();
                out.write(buf, 0, n);
                hash.update(buf, 0, n);
                if (headFill < head.length) {
                    int k = Math.min(n, head.length - headFill);
                    System.arraycopy(buf, 0, head, headFill, k);
                    headFill += k;
                }
                left -= n;
            }
        }
    }

    private static boolean startsWith(byte[] a, byte[] prefix) {
        for (int i = 0; i < prefix.length; i++) {
            if (a[i] != prefix[i]) return false;
        }
        return true;
    }

    private static boolean ascii(byte[] a, int at, String s) {
        for (int i = 0; i < s.length(); i++) {
            if (a[at + i] != (byte) s.charAt(i)) return false;
        }
        return true;
    }

    private static boolean isWebp(byte[] h) {
        return ascii(h, 0, "RIFF") && ascii(h, 8, "WEBP");
    }

    private static boolean isAnimatedWebp(byte[] h) {
        return ascii(h, 12, "VP8X") && (h[20] & 0x02) != 0;
    }

    private static void skipFully(InputStream in, long n) throws IOException {
        byte[] buf = new byte[16 * 1024];
        while (n > 0) {
            int r = in.read(buf, 0, (int) Math.min(buf.length, n));
            if (r < 0) throw new EOFException();
            n -= r;
        }
    }

    /** Lee solo los bytes de un bloque del PNG y va calculando su CRC. */
    private static final class ChunkStream extends InputStream {
        private final InputStream in;
        private final CRC32 crc;
        long left;

        ChunkStream(InputStream in, long len, CRC32 crc) {
            this.in = in;
            this.left = len;
            this.crc = crc;
        }

        @Override
        public int read() throws IOException {
            byte[] one = new byte[1];
            int n = read(one, 0, 1);
            return n < 0 ? -1 : one[0] & 0xff;
        }

        @Override
        public int read(byte[] b, int off, int len) throws IOException {
            if (left <= 0) return -1;
            int n = in.read(b, off, (int) Math.min(len, left));
            if (n > 0) {
                crc.update(b, off, n);
                left -= n;
            }
            return n;
        }
    }
}
