package io.github.klausstin.steeky;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ComponentName;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.provider.MediaStore;
import android.util.Log;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.webkit.MimeTypeMap;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.window.OnBackInvokedCallback;
import android.window.OnBackInvokedDispatcher;

import androidx.annotation.RequiresApi;
import androidx.core.content.FileProvider;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Steeky adentro de la app: la misma página de siempre, pero con un puente (Bridge) para lo que una página
 * no puede hacer sola, sobre todo agregar paquetes a WhatsApp sin pasar por el menú Compartir.
 */
public class MainActivity extends Activity implements Bridge.Actions {
    private static final String TAG = "Steeky";
    static final String ORIGIN = "https://klausstin.github.io";
    static final String HOME = StickerProvider.WEBSITE;
    /** El nombre con el que la página ve el puente: window.SteekyApp. */
    static final String BRIDGE_NAME = "SteekyApp";
    private static final int PICK = 100;

    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private final Handler main = new Handler(Looper.getMainLooper());

    private WebView web;
    private Bridge bridge;
    private ValueCallback<Uri[]> picking;
    private OnBackInvokedCallback backCallback;

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(getColor(R.color.paper));
        web = new WebView(this);
        web.setBackgroundColor(getColor(R.color.paper));
        root.addView(web, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(root);
        fitInsets(root);

        bridge = new Bridge(new File(getCacheDir(), "bridge"), this);
        io.execute(bridge::reset);
        setUpWebView();
        setUpBack();
        web.loadUrl(HOME);
    }

    @Override
    protected void onDestroy() {
        if (Build.VERSION.SDK_INT >= 33 && backCallback != null) {
            getOnBackInvokedDispatcher().unregisterOnBackInvokedCallback(backCallback);
        }
        if (picking != null) picking.onReceiveValue(null);
        picking = null;
        web.destroy();
        io.shutdown();
        super.onDestroy();
    }

    @Override
    protected void onPause() {
        super.onPause();
        web.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        web.onResume();
    }

    // ---------- La página ----------

    @SuppressLint("SetJavaScriptEnabled")
    private void setUpWebView() {
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);

        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri url = request.getUrl();
                if (isSteeky(url)) return false;
                openOutside(url);
                return true;
            }

            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                // La página se cerró (por ejemplo, el celu se quedó sin memoria): se vuelve a abrir entera.
                Log.w(TAG, "Se cayó la página; se vuelve a abrir");
                recreate();
                return true;
            }
        });

        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (picking != null) picking.onReceiveValue(null);
                picking = callback;
                boolean many = params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE;
                try {
                    startActivityForResult(pickIntent(params.getAcceptTypes(), many, Build.VERSION.SDK_INT), PICK);
                } catch (ActivityNotFoundException e) {
                    picking = null;
                    callback.onReceiveValue(null);
                }
                return true;
            }
        });

        // Links a otros sitios (por ejemplo, la app para bajar desde la ayuda): se abren en el navegador.
        web.setDownloadListener((url, userAgent, disposition, mime, length) -> {
            Uri u = Uri.parse(url);
            if ("http".equals(u.getScheme()) || "https".equals(u.getScheme())) openOutside(u);
        });

        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            // Solo la página de Steeky ve el puente.
            WebViewCompat.addWebMessageListener(web, BRIDGE_NAME, Collections.singleton(ORIGIN),
                    (view, message, sourceOrigin, isMainFrame, reply) -> {
                        String data = message.getData();
                        if (!isMainFrame || data == null) return;
                        io.execute(() -> {
                            String answer = bridge.handle(data);
                            main.post(() -> {
                                if (!isDestroyed()) reply.postMessage(answer);
                            });
                        });
                    });
        } else {
            Log.w(TAG, "WebView viejo: sin puente. Actualizá Android System WebView.");
        }
    }

    static boolean isSteeky(Uri url) {
        String path = url.getPath();
        return "https".equals(url.getScheme()) && "klausstin.github.io".equals(url.getHost())
                && path != null && (path.equals("/steeky") || path.startsWith("/steeky/"));
    }

    private void openOutside(Uri url) {
        String scheme = url.getScheme();
        if (!"https".equals(scheme) && !"http".equals(scheme) && !"mailto".equals(scheme)) return;
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, url).addCategory(Intent.CATEGORY_BROWSABLE));
        } catch (ActivityNotFoundException e) {
            Log.w(TAG, "Nadie abre " + url, e);
        }
    }

    // ---------- Pantalla completa: que nada quede debajo de las barras ni del teclado ----------

    private void fitInsets(View root) {
        if (Build.VERSION.SDK_INT < 30) return; // antes, Android acomoda solo (adjustResize)
        getWindow().setDecorFitsSystemWindows(false);
        root.setOnApplyWindowInsetsListener((v, insets) -> {
            Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
            Insets ime = insets.getInsets(WindowInsets.Type.ime());
            v.setPadding(bars.left, bars.top, bars.right, Math.max(bars.bottom, ime.bottom));
            return WindowInsets.CONSUMED;
        });
    }

    // ---------- Atrás: primero cierra lo que esté abierto en la página ----------

    private void setUpBack() {
        if (Build.VERSION.SDK_INT >= 33) {
            backCallback = this::goBack;
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                    OnBackInvokedDispatcher.PRIORITY_DEFAULT, backCallback);
        }
    }

    @SuppressWarnings("deprecation")
    @SuppressLint("GestureBackNavigation")
    @Override
    public void onBackPressed() {
        goBack(); // solo antes de Android 13; después llega por backCallback
    }

    private void goBack() {
        web.evaluateJavascript("typeof steekyBack === 'function' && steekyBack() === true", handled -> {
            if ("true".equals(handled)) return;
            if (web.canGoBack()) {
                web.goBack();
            } else if (isTaskRoot()) {
                moveTaskToBack(true); // como cualquier app: queda abierta atrás, con lo que estabas haciendo
            } else {
                finish();
            }
        });
    }

    // ---------- Elegir fotos, videos y archivos ----------

    /** Los tipos que acepta el campo de archivo, como tipos MIME. Vacío: cualquier archivo. */
    static String[] mimeTypes(String[] accept) {
        Set<String> out = new LinkedHashSet<>();
        if (accept != null) {
            for (String a : accept) {
                if (a == null) continue;
                for (String part : a.split(",")) {
                    String t = part.trim().toLowerCase(Locale.ROOT);
                    if (t.isEmpty()) continue;
                    if (t.startsWith(".")) {
                        String m = MimeTypeMap.getSingleton().getMimeTypeFromExtension(t.substring(1));
                        // Una extensión que Android no conoce (como .wastickers): mejor dejar elegir cualquiera.
                        if (m == null) return new String[0];
                        t = m;
                    }
                    if (t.equals("*/*")) return new String[0];
                    out.add(t);
                }
            }
        }
        return out.toArray(new String[0]);
    }

    @SuppressLint("InlinedApi") // ACTION_PICK_IMAGES solo se usa con sdk >= 33
    static Intent pickIntent(String[] accept, boolean many, int sdk) {
        String[] types = mimeTypes(accept);
        boolean media = types.length > 0;
        for (String t : types) media &= t.startsWith("image/") || t.startsWith("video/");
        if (media && !many && sdk >= 33) {
            // El selector de fotos de Android: muestra la galería, sin pedir permisos.
            Intent i = new Intent(MediaStore.ACTION_PICK_IMAGES);
            if (types.length == 1) i.setType(types[0]);
            return i;
        }
        Intent i = new Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE);
        if (types.length == 1) {
            i.setType(types[0]);
        } else {
            i.setType("*/*");
            if (types.length > 1) i.putExtra(Intent.EXTRA_MIME_TYPES, types);
        }
        if (many) i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
        return i;
    }

    static Uri[] pickedUris(Intent data) {
        if (data == null) return null;
        ClipData clip = data.getClipData();
        if (clip != null && clip.getItemCount() > 0) {
            List<Uri> uris = new ArrayList<>();
            for (int i = 0; i < clip.getItemCount(); i++) {
                Uri u = clip.getItemAt(i).getUri();
                if (u != null) uris.add(u);
            }
            if (!uris.isEmpty()) return uris.toArray(new Uri[0]);
        }
        return data.getData() == null ? null : new Uri[] {data.getData()};
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != PICK) return;
        ValueCallback<Uri[]> cb = picking;
        picking = null;
        if (cb != null) cb.onReceiveValue(resultCode == RESULT_OK ? pickedUris(data) : null);
    }

    // ---------- Lo que pide la página (Bridge.Actions; llega en segundo plano) ----------

    @Override
    public String save(List<Bridge.Incoming> files) throws IOException {
        if (Build.VERSION.SDK_INT < 29) {
            // En Android 9 o más viejo guardar pide permisos: se ofrece el menú Compartir.
            share(files);
            return "shared";
        }
        String where = null;
        for (Bridge.Incoming f : files) where = saveToPhone(this, f.file, f.name, f.mime);
        return where;
    }

    /** Guarda un archivo donde lo encuentran las otras apps: fotos y videos en la galería, lo demás en Descargas. */
    @RequiresApi(29)
    static String saveToPhone(Context c, File file, String name, String mime) throws IOException {
        Uri collection;
        String dir;
        String where;
        if (mime.startsWith("image/")) {
            collection = MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY);
            dir = Environment.DIRECTORY_PICTURES;
            where = "images";
        } else if (mime.startsWith("video/")) {
            collection = MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY);
            dir = Environment.DIRECTORY_MOVIES;
            where = "videos";
        } else {
            collection = MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY);
            dir = Environment.DIRECTORY_DOWNLOADS;
            where = "downloads";
        }
        ContentValues v = new ContentValues();
        v.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
        v.put(MediaStore.MediaColumns.MIME_TYPE, mime);
        v.put(MediaStore.MediaColumns.RELATIVE_PATH, dir + "/Steeky");
        v.put(MediaStore.MediaColumns.IS_PENDING, 1);
        ContentResolver r = c.getContentResolver();
        Uri uri = r.insert(collection, v);
        if (uri == null) throw new IOException("No se pudo crear " + name);
        try (InputStream in = new FileInputStream(file); OutputStream out = r.openOutputStream(uri)) {
            if (out == null) throw new IOException("No se pudo escribir " + name);
            byte[] buf = new byte[64 * 1024];
            for (int n; (n = in.read(buf)) > 0; ) out.write(buf, 0, n);
        } catch (IOException | RuntimeException e) {
            r.delete(uri, null, null);
            throw e;
        }
        v.clear();
        v.put(MediaStore.MediaColumns.IS_PENDING, 0);
        r.update(uri, v, null, null);
        return where;
    }

    static String commonType(List<Bridge.Incoming> files) {
        String type = files.get(0).mime;
        for (Bridge.Incoming f : files) {
            if (type.equals(f.mime)) continue;
            String top = type.substring(0, type.indexOf('/'));
            type = f.mime.startsWith(top + "/") ? top + "/*" : "*/*";
        }
        return type;
    }

    @Override
    public void share(List<Bridge.Incoming> files) {
        String authority = getPackageName() + ".files";
        ArrayList<Uri> uris = new ArrayList<>();
        for (Bridge.Incoming f : files) uris.add(FileProvider.getUriForFile(this, authority, f.file));
        Intent send;
        if (uris.size() == 1) {
            send = new Intent(Intent.ACTION_SEND).putExtra(Intent.EXTRA_STREAM, uris.get(0));
        } else {
            send = new Intent(Intent.ACTION_SEND_MULTIPLE).putParcelableArrayListExtra(Intent.EXTRA_STREAM, uris);
        }
        send.setType(commonType(files)).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        ClipData clip = ClipData.newRawUri(null, uris.get(0));
        for (int i = 1; i < uris.size(); i++) clip.addItem(new ClipData.Item(uris.get(i)));
        send.setClipData(clip);
        Intent chooser = Intent.createChooser(send, null)
                // Que no aparezca Steeky misma en el menú.
                .putExtra(Intent.EXTRA_EXCLUDE_COMPONENTS, new ComponentName[] {
                        new ComponentName(this, PacksActivity.class)});
        main.post(() -> {
            if (!isDestroyed()) startActivity(chooser);
        });
    }

    @Override
    public void packs(Bridge.Incoming bundle) throws IOException {
        File dir = new File(getCacheDir(), PacksActivity.INCOMING);
        if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("No se pudo crear " + dir);
        File dest = new File(dir, "paquete-" + System.currentTimeMillis() + ".png");
        if (!bundle.file.renameTo(dest)) throw new IOException("No se pudo pasar el paquete");
        Intent add = new Intent(this, PacksActivity.class)
                .setAction(PacksActivity.ACTION_ADD)
                .putExtra(PacksActivity.EXTRA_FILE, dest.getName());
        main.post(() -> {
            if (!isDestroyed()) startActivity(add);
        });
    }

    @Override
    public void showPacks() {
        main.post(() -> {
            if (!isDestroyed()) startActivity(new Intent(this, PacksActivity.class));
        });
    }
}
