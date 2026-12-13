package io.github.klausstin.steeky;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.util.ArrayList;
import java.util.Base64;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Pattern;

/**
 * El puente con la página de Steeky cuando corre adentro de la app (ver js/native.js). La página manda
 * mensajes JSON y cada uno tiene su respuesta, con el mismo id:
 *
 * <pre>
 *   {id, op: "begin", name, mime}          → {id, ok, file}   empieza a recibir un archivo
 *   {id, op: "chunk", file, data}          → {id, ok}         un pedazo del archivo, en base64
 *   {id, op: "run", action, files: [file]} → {id, ok, where}  qué hacer con los archivos
 *   {id, op: "packs-list"}                 → {id, ok}         abre la lista de paquetes
 * </pre>
 *
 * Las acciones son "save" (guardar en el celu), "share" (el menú Compartir de Android) y "packs" (un archivo de
 * paquetes, el mismo PNG que lee BundleReader, para agregar a WhatsApp). Los archivos viajan en pedazos porque
 * un mensaje enorme puede trabar la página. handle() escribe en disco: hay que llamarlo en segundo plano.
 */
final class Bridge {
    interface Actions {
        /** Guarda los archivos en el celu y dice dónde: "images", "videos", "downloads" o "shared". */
        String save(List<Incoming> files) throws IOException;

        /** Abre el menú Compartir de Android con los archivos. */
        void share(List<Incoming> files) throws IOException;

        /** Pasa los paquetes a la pantalla que los agrega a WhatsApp. */
        void packs(Incoming bundle) throws IOException;

        /** Abre la lista de paquetes que ya se mandaron. */
        void showPacks();
    }

    /** Un archivo que mandó la página. */
    static final class Incoming {
        final File file;
        final String name;
        final String mime;
        long size;

        Incoming(File file, String name, String mime) {
            this.file = file;
            this.name = name;
            this.mime = mime;
        }
    }

    static final long MAX_FILE = 120L * 1024 * 1024;
    private static final Pattern MIME = Pattern.compile("[a-z0-9.+-]+/[a-z0-9.+-]+");
    private static final Pattern BAD_NAME = Pattern.compile("[\\\\/:*?\"<>|\\p{Cntrl}]+");

    private final File dir;
    private final Actions actions;
    private final Map<String, Incoming> open = new HashMap<>();
    private int next;

    Bridge(File dir, Actions actions) {
        this.dir = dir;
        this.actions = actions;
    }

    /** Borra lo que haya quedado de otras veces (por ejemplo, lo que se compartió). */
    void reset() {
        open.clear();
        deleteTree(dir);
    }

    String handle(String message) {
        JSONObject reply = new JSONObject();
        try {
            JSONObject m = new JSONObject(message);
            reply.put("id", m.opt("id"));
            String op = m.getString("op");
            switch (op) {
                case "begin":
                    reply.put("file", begin(m.optString("name"), m.optString("mime")));
                    break;
                case "chunk":
                    chunk(m.getString("file"), m.getString("data"));
                    break;
                case "run":
                    String where = run(m.getString("action"), m.getJSONArray("files"));
                    if (where != null) reply.put("where", where);
                    break;
                case "packs-list":
                    actions.showPacks();
                    break;
                default:
                    throw new IllegalArgumentException("No sé hacer «" + op + "»");
            }
            reply.put("ok", true);
        } catch (JSONException | IOException | RuntimeException e) {
            try {
                reply.put("ok", false);
                reply.put("error", String.valueOf(e.getMessage()));
            } catch (JSONException ignored) {
                // put con un String no falla
            }
        }
        return reply.toString();
    }

    static String safeName(String name) {
        String clean = BAD_NAME.matcher(name == null ? "" : name).replaceAll("-").trim();
        while (clean.startsWith(".")) clean = clean.substring(1);
        if (clean.length() > 100) clean = clean.substring(clean.length() - 100);
        return clean.isEmpty() ? "steeky" : clean;
    }

    static String safeMime(String mime) {
        String m = mime == null ? "" : mime.trim().toLowerCase(Locale.ROOT);
        return MIME.matcher(m).matches() ? m : "application/octet-stream";
    }

    private String begin(String name, String mime) throws IOException {
        String token = "f" + (++next);
        // Cada archivo en su carpeta, así conserva su nombre (es el que ve quien lo recibe al compartir).
        File folder = new File(dir, token);
        if (!folder.isDirectory() && !folder.mkdirs()) throw new IOException("No se pudo crear " + folder);
        Incoming in = new Incoming(new File(folder, safeName(name)), safeName(name), safeMime(mime));
        try (FileOutputStream ignored = new FileOutputStream(in.file)) {
            // archivo vacío: los pedazos se agregan al final
        }
        open.put(token, in);
        return token;
    }

    private void chunk(String token, String data) throws IOException {
        Incoming in = open.get(token);
        if (in == null) throw new IOException("Archivo desconocido");
        byte[] bytes = Base64.getDecoder().decode(data);
        if (in.size + bytes.length > MAX_FILE) throw new IOException("Archivo demasiado grande");
        try (FileOutputStream out = new FileOutputStream(in.file, true)) {
            out.write(bytes);
        }
        in.size += bytes.length;
    }

    private String run(String action, JSONArray tokens) throws IOException, JSONException {
        List<Incoming> files = new ArrayList<>();
        for (int i = 0; i < tokens.length(); i++) {
            Incoming in = open.remove(tokens.getString(i));
            if (in == null) throw new IOException("Archivo desconocido");
            files.add(in);
        }
        if (files.isEmpty()) throw new IOException("No llegó ningún archivo");
        switch (action) {
            case "save":
                String where = actions.save(files);
                for (Incoming f : files) deleteTree(f.file.getParentFile());
                return where;
            case "share":
                // Quedan en disco hasta la próxima vez que abra la app: la otra app los lee cuando quiere.
                actions.share(files);
                return null;
            case "packs":
                if (files.size() != 1) throw new IOException("Los paquetes van en un solo archivo");
                actions.packs(files.get(0));
                return null;
            default:
                throw new IllegalArgumentException("No sé hacer «" + action + "»");
        }
    }

    private static void deleteTree(File f) {
        if (f == null || !f.exists()) return;
        File[] kids = f.listFiles();
        if (kids != null) {
            for (File k : kids) deleteTree(k);
        }
        //noinspection ResultOfMethodCallIgnored
        f.delete();
    }
}
