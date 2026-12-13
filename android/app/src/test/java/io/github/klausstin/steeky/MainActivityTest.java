package io.github.klausstin.steeky;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.robolectric.Shadows.shadowOf;

import android.content.ClipData;
import android.content.Intent;
import android.net.Uri;
import android.provider.MediaStore;
import android.view.ViewGroup;
import android.webkit.WebView;

import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.android.controller.ActivityController;
import org.robolectric.annotation.Config;

import java.io.File;
import java.util.List;

/** Lo que hace la app alrededor de la página: elegir archivos, qué se abre adentro y qué afuera. */
@RunWith(RobolectricTestRunner.class)
@Config(sdk = 34)
public class MainActivityTest {
    private static final String[] PHOTO_OR_VIDEO = {"image/*,video/*"};
    private static final String[] IMPORT = {"image/*", "video/*", ".webp", ".zip", ".wastickers"};

    @Test
    public void elegirFotoOVideoUsaLaGaleria() {
        Intent i = MainActivity.pickIntent(PHOTO_OR_VIDEO, false, 34);
        assertEquals(MediaStore.ACTION_PICK_IMAGES, i.getAction());
        assertNull("tiene que mostrar fotos y videos", i.getType());
    }

    @Test
    public void enAndroidViejoTambienSeEligenFotosYVideos() {
        Intent i = MainActivity.pickIntent(PHOTO_OR_VIDEO, false, 30);
        assertEquals(Intent.ACTION_GET_CONTENT, i.getAction());
        assertEquals("*/*", i.getType());
        assertArrayEquals(new String[] {"image/*", "video/*"}, i.getStringArrayExtra(Intent.EXTRA_MIME_TYPES));
        assertFalse(i.getBooleanExtra(Intent.EXTRA_ALLOW_MULTIPLE, false));
    }

    @Test
    public void importarDejaElegirVariosDeCualquierTipo() {
        // .wastickers no es un tipo que Android conozca: se deja elegir cualquier archivo.
        Intent i = MainActivity.pickIntent(IMPORT, true, 34);
        assertEquals(Intent.ACTION_GET_CONTENT, i.getAction());
        assertEquals("*/*", i.getType());
        assertNull(i.getStringArrayExtra(Intent.EXTRA_MIME_TYPES));
        assertTrue(i.getBooleanExtra(Intent.EXTRA_ALLOW_MULTIPLE, false));
    }

    @Test
    public void losArchivosElegidos() {
        Uri a = Uri.parse("content://media/1");
        Uri b = Uri.parse("content://media/2");
        assertArrayEquals(new Uri[] {a}, MainActivity.pickedUris(new Intent().setData(a)));
        ClipData clip = ClipData.newRawUri(null, a);
        clip.addItem(new ClipData.Item(b));
        Intent many = new Intent();
        many.setClipData(clip);
        assertArrayEquals(new Uri[] {a, b}, MainActivity.pickedUris(many));
        assertNull(MainActivity.pickedUris(new Intent()));
        assertNull(MainActivity.pickedUris(null));
    }

    @Test
    public void soloSteekySeAbreAdentro() {
        assertTrue(MainActivity.isSteeky(Uri.parse("https://klausstin.github.io/steeky/")));
        assertTrue(MainActivity.isSteeky(Uri.parse("https://klausstin.github.io/steeky/index.html?x=1")));
        assertFalse(MainActivity.isSteeky(Uri.parse("http://klausstin.github.io/steeky/")));
        assertFalse(MainActivity.isSteeky(Uri.parse("https://klausstin.github.io/steekyfalso/")));
        assertFalse(MainActivity.isSteeky(Uri.parse("https://klausstin.github.io.otro.com/steeky/")));
        assertFalse(MainActivity.isSteeky(Uri.parse("https://github.com/Klausstin/steeky/releases")));
    }

    @Test
    public void tipoParaCompartirVarios() {
        assertEquals("image/webp", MainActivity.commonType(List.of(in("image/webp"), in("image/webp"))));
        assertEquals("image/*", MainActivity.commonType(List.of(in("image/webp"), in("image/png"))));
        assertEquals("*/*", MainActivity.commonType(List.of(in("image/webp"), in("video/mp4"))));
    }

    @Test
    public void abreLaPaginaDeSteeky() {
        ActivityController<MainActivity> c = Robolectric.buildActivity(MainActivity.class).setup();
        ViewGroup content = c.get().findViewById(android.R.id.content);
        WebView web = (WebView) ((ViewGroup) content.getChildAt(0)).getChildAt(0);
        assertEquals(MainActivity.HOME, shadowOf(web).getLastLoadedUrl());
        assertTrue(web.getSettings().getJavaScriptEnabled());
        assertTrue(web.getSettings().getDomStorageEnabled());
        c.pause().stop().destroy();
    }

    private static Bridge.Incoming in(String mime) {
        return new Bridge.Incoming(new File("x"), "x", mime);
    }
}
