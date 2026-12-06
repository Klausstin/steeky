package io.github.klausstin.steeky;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.robolectric.Shadows.shadowOf;

import android.app.Activity;
import android.app.Application;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.os.Looper;
import android.view.View;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.android.controller.ActivityController;
import org.robolectric.annotation.Config;
import org.robolectric.shadows.ShadowActivity;

import java.io.ByteArrayInputStream;

/** Lo que pasa cuando Steeky comparte un paquete con la app. */
@RunWith(RobolectricTestRunner.class)
@Config(sdk = 34)
public class MainActivityTest {
    private Application app;

    @Before
    public void setUp() {
        app = RuntimeEnvironment.getApplication();
        Robolectric.setupContentProvider(StickerProvider.class, StickerProvider.authority(app));
    }

    private void installWhatsApp() {
        PackageInfo info = new PackageInfo();
        info.packageName = WhatsApp.CONSUMER;
        info.applicationInfo = new ApplicationInfo();
        info.applicationInfo.packageName = WhatsApp.CONSUMER;
        info.applicationInfo.enabled = true;
        shadowOf(app.getPackageManager()).installPackage(info);
    }

    private Activity share(String fixture) throws Exception {
        Uri uri = Uri.parse("content://com.android.chrome.FileProvider/images/screenshot/" + fixture);
        byte[] bytes = BundleReaderTest.fixture(fixture);
        shadowOf(app.getContentResolver()).registerInputStreamSupplier(uri, () -> new ByteArrayInputStream(bytes));
        Intent intent = new Intent(Intent.ACTION_SEND)
                .setType("image/png")
                .putExtra(Intent.EXTRA_STREAM, uri)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        ActivityController<MainActivity> c = Robolectric.buildActivity(MainActivity.class, intent).setup();
        return waitUntilReceived(c.get());
    }

    /** La app lee el archivo en segundo plano: esperar a que termine. */
    private Activity waitUntilReceived(Activity a) throws InterruptedException {
        TextView notice = a.findViewById(R.id.notice);
        String receiving = a.getString(R.string.receiving);
        for (int i = 0; i < 500; i++) {
            shadowOf(Looper.getMainLooper()).idle();
            if (!receiving.contentEquals(notice.getText())) break;
            Thread.sleep(10);
        }
        // Una vuelta más para que se dibuje la lista.
        Thread.sleep(50);
        shadowOf(Looper.getMainLooper()).idle();
        return a;
    }

    private static String notice(Activity a) {
        return ((TextView) a.findViewById(R.id.notice)).getText().toString();
    }

    @Test
    public void conUnSoloPaqueteSeAbreWhatsAppDirecto() throws Exception {
        installWhatsApp();
        Activity a = share("steeky-uno.png");
        assertTrue(notice(a), notice(a).contains("Recibiste «Uno solo»"));
        ShadowActivity sa = shadowOf(a);
        ShadowActivity.IntentForResult started = sa.getNextStartedActivityForResult();
        assertNotNull("no abrió WhatsApp", started);
        Intent i = started.intent;
        assertEquals("com.whatsapp.intent.action.ENABLE_STICKER_PACK", i.getAction());
        assertEquals(WhatsApp.CONSUMER, i.getPackage());
        assertEquals("uno-e1", i.getStringExtra("sticker_pack_id"));
        assertEquals("io.github.klausstin.steeky.stickers", i.getStringExtra("sticker_pack_authority"));
        assertEquals("Uno solo", i.getStringExtra("sticker_pack_name"));

        sa.receiveResult(started.intent, Activity.RESULT_OK, null);
        assertEquals("¡Listo! «Uno solo» ya está en WhatsApp.", notice(a));
    }

    @Test
    public void conVariosPaquetesCadaUnoTieneSuBoton() throws Exception {
        installWhatsApp();
        Activity a = share("steeky-paquete.png");
        assertTrue(notice(a), notice(a).contains("Recibiste 2 paquetes"));
        assertNull("no tiene que abrir WhatsApp solo", shadowOf(a).getNextStartedActivityForResult());
        LinearLayout list = a.findViewById(R.id.packs);
        assertEquals(2, list.getChildCount());
        View second = list.getChildAt(1);
        assertEquals(View.VISIBLE, second.findViewById(R.id.add).getVisibility());
        assertEquals("3 stickers animados", ((TextView) second.findViewById(R.id.detail)).getText().toString());
        second.findViewById(R.id.add).performClick();
        ShadowActivity.IntentForResult started = shadowOf(a).getNextStartedActivityForResult();
        assertNotNull(started);
        assertEquals("prueba1-a1", started.intent.getStringExtra("sticker_pack_id"));
        assertEquals("Prueba ñandú animados", started.intent.getStringExtra("sticker_pack_name"));
    }

    @Test
    public void siWhatsAppRechazaElPaqueteSeMuestraPorQue() throws Exception {
        installWhatsApp();
        Activity a = share("steeky-uno.png");
        ShadowActivity.IntentForResult started = shadowOf(a).getNextStartedActivityForResult();
        Intent error = new Intent().putExtra("validation_error", "sticker pack name is empty");
        shadowOf(a).receiveResult(started.intent, Activity.RESULT_CANCELED, error);
        assertTrue(notice(a), notice(a).contains("sticker pack name is empty"));
    }

    @Test
    public void sinWhatsAppAvisa() throws Exception {
        Activity a = share("steeky-uno.png");
        assertTrue(notice(a), notice(a).contains("No encontré WhatsApp"));
        assertNull(shadowOf(a).getNextStartedActivityForResult());
        assertEquals(1, ((LinearLayout) a.findViewById(R.id.packs)).getChildCount());
    }

    @Test
    public void sinPaquetesMuestraLosPasos() {
        Activity a = Robolectric.buildActivity(MainActivity.class).setup().get();
        for (int i = 0; i < 50; i++) {
            shadowOf(Looper.getMainLooper()).idle();
            if (a.findViewById(R.id.empty).getVisibility() == View.VISIBLE) break;
            try {
                Thread.sleep(10);
            } catch (InterruptedException e) {
                break;
            }
        }
        assertEquals(View.VISIBLE, a.findViewById(R.id.empty).getVisibility());
        assertEquals(View.GONE, a.findViewById(R.id.notice).getVisibility());
    }
}
