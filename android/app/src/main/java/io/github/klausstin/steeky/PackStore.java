package io.github.klausstin.steeky;

import android.content.Context;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.regex.Pattern;

/**
 * Los paquetes guardados en el celu. Cada uno es una carpeta files/packs/&lt;id&gt;/ con
 * pack.json, tray.png (el ícono) y 01.webp, 02.webp… (los stickers).
 */
final class PackStore {
    static final String TRAY = "tray.png";
    private static final String INFO = "pack.json";
    // Los identificadores que acepta WhatsApp: letras, números, _ - . (sin "..").
    private static final Pattern ID = Pattern.compile("[A-Za-z0-9_.-]{1,100}");
    private static final Pattern FILE = Pattern.compile("tray\\.png|[0-9]{2}\\.webp");

    private PackStore() {
    }

    static final class Pack {
        final String id;
        final String name;
        final boolean animated;
        final int count;
        final int version;
        final String hash;
        final long updated;

        Pack(String id, String name, boolean animated, int count, int version, String hash, long updated) {
            this.id = id;
            this.name = name;
            this.animated = animated;
            this.count = count;
            this.version = version;
            this.hash = hash;
            this.updated = updated;
        }

        static String stickerFile(int index) {
            return String.format(Locale.ROOT, "%02d.webp", index + 1);
        }

        JSONObject toJson() throws JSONException {
            return new JSONObject()
                    .put("id", id)
                    .put("name", name)
                    .put("animated", animated)
                    .put("count", count)
                    .put("version", version)
                    .put("hash", hash)
                    .put("updated", updated);
        }

        static Pack fromJson(JSONObject o) throws JSONException {
            return new Pack(o.getString("id"), o.getString("name"), o.getBoolean("animated"),
                    o.getInt("count"), o.getInt("version"), o.getString("hash"), o.getLong("updated"));
        }
    }

    static boolean validId(String id) {
        return id != null && ID.matcher(id).matches() && !id.contains("..");
    }

    static File root(Context c) {
        return new File(c.getFilesDir(), "packs");
    }

    private static File dir(Context c, String id) {
        return new File(root(c), id);
    }

    /** Un archivo de un paquete, o null si el nombre no es de un paquete o no existe. */
    static File file(Context c, String id, String name) {
        if (!validId(id) || name == null || !FILE.matcher(name).matches()) return null;
        File f = new File(dir(c, id), name);
        return f.isFile() ? f : null;
    }

    static synchronized List<Pack> list(Context c) {
        List<Pack> out = new ArrayList<>();
        File[] dirs = root(c).listFiles();
        if (dirs == null) return out;
        for (File d : dirs) {
            if (!d.isDirectory() || !validId(d.getName()) || d.getName().startsWith(".")) continue;
            Pack p = read(d);
            if (p != null) out.add(p);
        }
        out.sort((a, b) -> Long.compare(b.updated, a.updated));
        return out;
    }

    static synchronized Pack get(Context c, String id) {
        if (!validId(id)) return null;
        File d = dir(c, id);
        return d.isDirectory() ? read(d) : null;
    }

    private static Pack read(File d) {
        File f = new File(d, INFO);
        if (!f.isFile()) return null;
        try (InputStream in = new FileInputStream(f)) {
            byte[] bytes = new byte[(int) f.length()];
            int off = 0;
            while (off < bytes.length) {
                int n = in.read(bytes, off, bytes.length - off);
                if (n < 0) break;
                off += n;
            }
            return Pack.fromJson(new JSONObject(new String(bytes, 0, off, StandardCharsets.UTF_8)));
        } catch (IOException | JSONException e) {
            return null;
        }
    }

    /** Una carpeta temporal para ir escribiendo un paquete que llega. */
    static File newStaging(Context c) throws IOException {
        File d = new File(root(c), ".nuevo-" + System.nanoTime());
        if (!d.mkdirs()) throw new IOException("No se pudo crear " + d);
        return d;
    }

    /** Pasa un paquete ya escrito en la carpeta temporal a su lugar, reemplazando el anterior. */
    static synchronized void commit(Context c, File staging, Pack pack) throws IOException {
        try (OutputStream out = new FileOutputStream(new File(staging, INFO))) {
            out.write(pack.toJson().toString().getBytes(StandardCharsets.UTF_8));
        } catch (JSONException e) {
            throw new IOException(e);
        }
        File d = dir(c, pack.id);
        deleteTree(d);
        if (!staging.renameTo(d)) throw new IOException("No se pudo guardar el paquete " + pack.id);
    }

    static synchronized void delete(Context c, String id) {
        if (validId(id)) deleteTree(dir(c, id));
    }

    /** Borra carpetas temporales que hayan quedado a medias. */
    static synchronized void cleanStaging(Context c) {
        File[] dirs = root(c).listFiles();
        if (dirs == null) return;
        for (File d : dirs) {
            if (d.getName().startsWith(".nuevo-")) deleteTree(d);
        }
    }

    static void deleteTree(File f) {
        if (f == null || !f.exists()) return;
        File[] kids = f.listFiles();
        if (kids != null) {
            for (File k : kids) deleteTree(k);
        }
        //noinspection ResultOfMethodCallIgnored
        f.delete();
    }
}
