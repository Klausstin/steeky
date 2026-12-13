package io.github.klausstin.steeky;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;

import java.io.File;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Base64;
import java.util.List;

/** El puente entre la página de Steeky y la app: los archivos llegan en pedazos y después se usan. */
@RunWith(RobolectricTestRunner.class)
@Config(sdk = 34)
public class BridgeTest {
    @Rule
    public TemporaryFolder tmp = new TemporaryFolder();

    private final List<String> calls = new ArrayList<>();
    private final List<byte[]> contents = new ArrayList<>();
    private final List<String> names = new ArrayList<>();
    private Bridge bridge;
    private File dir;
    private int id;

    @Before
    public void setUp() {
        dir = new File(tmp.getRoot(), "bridge");
        bridge = new Bridge(dir, new Bridge.Actions() {
            @Override
            public String save(List<Bridge.Incoming> files) throws java.io.IOException {
                calls.add("save");
                keep(files);
                return "images";
            }

            @Override
            public void share(List<Bridge.Incoming> files) throws java.io.IOException {
                calls.add("share");
                keep(files);
            }

            @Override
            public void packs(Bridge.Incoming bundle) throws java.io.IOException {
                calls.add("packs");
                keep(List.of(bundle));
            }

            @Override
            public void showPacks() {
                calls.add("packs-list");
            }
        });
    }

    private void keep(List<Bridge.Incoming> files) throws java.io.IOException {
        for (Bridge.Incoming f : files) {
            contents.add(Files.readAllBytes(f.file.toPath()));
            names.add(f.name + " " + f.mime + " " + f.size);
        }
    }

    private JSONObject send(JSONObject msg) throws Exception {
        msg.put("id", ++id);
        JSONObject reply = new JSONObject(bridge.handle(msg.toString()));
        assertEquals(id, reply.getInt("id"));
        return reply;
    }

    /** Manda un archivo como lo hace js/native.js: begin y después los pedazos. */
    private String upload(String name, String mime, byte[]... parts) throws Exception {
        JSONObject r = send(new JSONObject().put("op", "begin").put("name", name).put("mime", mime));
        assertTrue(r.toString(), r.getBoolean("ok"));
        String file = r.getString("file");
        for (byte[] p : parts) {
            JSONObject c = send(new JSONObject().put("op", "chunk").put("file", file)
                    .put("data", Base64.getEncoder().encodeToString(p)));
            assertTrue(c.toString(), c.getBoolean("ok"));
        }
        return file;
    }

    private JSONObject run(String action, String... files) throws Exception {
        return send(new JSONObject().put("op", "run").put("action", action).put("files", new JSONArray(Arrays.asList(files))));
    }

    @Test
    public void guardarJuntaLosPedazosYDespuesBorra() throws Exception {
        String f = upload("sticker.webp", "image/webp", new byte[] {1, 2, 3}, new byte[] {4, 5});
        JSONObject r = run("save", f);
        assertTrue(r.toString(), r.getBoolean("ok"));
        assertEquals("images", r.getString("where"));
        assertEquals(List.of("save"), calls);
        assertArrayEquals(new byte[] {1, 2, 3, 4, 5}, contents.get(0));
        assertEquals("sticker.webp image/webp 5", names.get(0));
        File[] left = dir.listFiles();
        assertTrue("quedaron archivos guardados", left == null || left.length == 0);
    }

    @Test
    public void losPaquetesVanEnUnSoloArchivo() throws Exception {
        String a = upload("steeky-paquete.png", "image/png", new byte[] {9});
        assertTrue(run("packs", a).getBoolean("ok"));
        assertEquals(List.of("packs"), calls);

        String b = upload("uno.png", "image/png", new byte[] {1});
        String c = upload("dos.png", "image/png", new byte[] {2});
        JSONObject r = run("packs", b, c);
        assertFalse(r.getBoolean("ok"));
        assertEquals(1, calls.size());
    }

    @Test
    public void compartirVariosArchivos() throws Exception {
        String a = upload("a.webp", "image/webp", new byte[] {1});
        String b = upload("b.webp", "image/webp", new byte[] {2});
        assertTrue(run("share", a, b).getBoolean("ok"));
        assertEquals(List.of("share"), calls);
        assertEquals(2, contents.size());
    }

    @Test
    public void unArchivoUsadoNoSePuedeVolverAUsar() throws Exception {
        String a = upload("a.webp", "image/webp", new byte[] {1});
        assertTrue(run("save", a).getBoolean("ok"));
        JSONObject again = run("save", a);
        assertFalse(again.getBoolean("ok"));
        assertNotNull(again.optString("error", null));
        JSONObject chunk = send(new JSONObject().put("op", "chunk").put("file", a).put("data", "AQ=="));
        assertFalse(chunk.getBoolean("ok"));
    }

    @Test
    public void abrirLaListaDePaquetes() throws Exception {
        assertTrue(send(new JSONObject().put("op", "packs-list")).getBoolean("ok"));
        assertEquals(List.of("packs-list"), calls);
    }

    @Test
    public void mensajesRarosNoRompenNada() throws Exception {
        assertFalse(send(new JSONObject().put("op", "formatear")).getBoolean("ok"));
        assertFalse(new JSONObject(bridge.handle("no es json")).getBoolean("ok"));
        assertFalse(run("borrar-todo", upload("a", "x", new byte[] {1})).getBoolean("ok"));
        assertTrue(calls.isEmpty());
    }

    @Test
    public void nombresYTiposSeguros() {
        String name = Bridge.safeName("../../secreto/x.webp");
        assertFalse(name, name.contains("/"));
        assertFalse(name, name.startsWith("."));
        assertTrue(name, name.endsWith("x.webp"));
        assertEquals("steeky", Bridge.safeName(""));
        assertEquals("steeky", Bridge.safeName(null));
        assertEquals("image/webp", Bridge.safeMime("image/webp"));
        assertEquals("application/octet-stream", Bridge.safeMime("text/html; charset=utf-8"));
        assertEquals("application/octet-stream", Bridge.safeMime(null));
    }

    @Test
    public void elNombreDelArchivoSeConserva() throws Exception {
        String a = upload("steeky-20261210-ab12.webp", "image/webp", new byte[] {1});
        run("share", a);
        assertEquals("steeky-20261210-ab12.webp image/webp 1", names.get(0));
        assertNull(new JSONObject(bridge.handle("{\"id\":1,\"op\":\"run\",\"action\":\"save\",\"files\":[]}")).optString("where", null));
    }
}
