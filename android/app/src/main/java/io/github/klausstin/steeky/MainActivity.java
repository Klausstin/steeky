package io.github.klausstin.steeky;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.view.LayoutInflater;
import android.view.View;
import android.widget.Button;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;

import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** La lista de paquetes. También recibe lo que comparte Steeky y abre la ventanita de WhatsApp. */
public class MainActivity extends Activity {
    private static final String TAG = "SteekyPaquetes";
    private static final int ADD_PACK = 200;
    private static final String STATE_ADDING = "adding";

    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private final Handler main = new Handler(Looper.getMainLooper());

    private LinearLayout packsView;
    private View emptyView;
    private View moreView;
    private TextView notice;
    private boolean receiving;
    private String addingId;
    private String addingName;

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        setContentView(R.layout.activity_main);
        packsView = findViewById(R.id.packs);
        emptyView = findViewById(R.id.empty);
        moreView = findViewById(R.id.more);
        notice = findViewById(R.id.notice);
        findViewById(R.id.open_steeky).setOnClickListener(v -> openSteeky());
        if (saved != null) {
            addingId = saved.getString(STATE_ADDING);
        } else if (isShare(getIntent())) {
            receive(getIntent());
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (isShare(intent)) receive(intent);
    }

    @Override
    protected void onResume() {
        super.onResume();
        // Al volver de WhatsApp (o de cualquier lado), el estado de cada paquete puede haber cambiado.
        if (!receiving) refresh(null);
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        out.putString(STATE_ADDING, addingId);
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        io.shutdown();
    }

    // ---------- Recibir el paquete que comparte Steeky ----------

    private static boolean isShare(Intent intent) {
        return intent != null && Intent.ACTION_SEND.equals(intent.getAction());
    }

    private static Uri sharedUri(Intent intent) {
        Uri uri;
        if (Build.VERSION.SDK_INT >= 33) {
            uri = intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri.class);
        } else {
            uri = intent.getParcelableExtra(Intent.EXTRA_STREAM);
        }
        if (uri == null) {
            ClipData clip = intent.getClipData();
            if (clip != null && clip.getItemCount() > 0) uri = clip.getItemAt(0).getUri();
        }
        return uri;
    }

    private void receive(Intent intent) {
        Uri uri = sharedUri(intent);
        // Que no se vuelva a importar si la pantalla se recrea.
        setIntent(new Intent(this, MainActivity.class));
        if (uri == null) {
            showNotice(getString(R.string.not_steeky), true);
            return;
        }
        receiving = true;
        showNotice(getString(R.string.receiving), false);
        io.execute(() -> {
            BundleReader.Result result = null;
            String error = null;
            try (InputStream in = getContentResolver().openInputStream(uri)) {
                if (in == null) throw new IOException("Sin datos");
                result = BundleReader.read(this, in);
                getContentResolver().notifyChange(StickerProvider.metadataUri(this), null);
            } catch (BundleReader.NotSteekyException e) {
                error = getString(R.string.not_steeky);
            } catch (IOException | RuntimeException e) {
                Log.e(TAG, "No se pudo leer el paquete", e);
                error = getString(R.string.read_error);
            }
            List<Row> rows = loadRows();
            BundleReader.Result done = result;
            String fail = error;
            main.post(() -> {
                receiving = false;
                if (isFinishing() || isDestroyed()) return;
                render(rows);
                if (fail != null) {
                    showNotice(fail, true);
                } else {
                    afterReceive(done, rows);
                }
            });
        });
    }

    private void afterReceive(BundleReader.Result result, List<Row> rows) {
        List<PackStore.Pack> toAdd = new ArrayList<>();
        boolean noWhatsApp = false;
        StringBuilder msg = new StringBuilder();
        for (BundleReader.Received r : result.packs) {
            WhatsApp.Status st = statusOf(rows, r.pack.id);
            if (st == WhatsApp.Status.ADDED) {
                append(msg, getString(r.changed ? R.string.pack_updated : R.string.pack_same, r.pack.name));
            } else {
                toAdd.add(r.pack);
                if (st == WhatsApp.Status.NO_WHATSAPP) noWhatsApp = true;
            }
        }
        if (toAdd.size() == 1) {
            append(msg, getString(R.string.pack_ready, toAdd.get(0).name));
        } else if (toAdd.size() > 1) {
            append(msg, getString(R.string.packs_ready, toAdd.size()));
        }
        if (noWhatsApp) append(msg, getString(R.string.no_whatsapp_long));
        for (String p : result.problems) append(msg, p);
        if (result.packs.isEmpty() && result.problems.isEmpty()) append(msg, getString(R.string.read_error));
        boolean bad = result.packs.isEmpty();
        if (msg.length() > 0) showNotice(msg.toString(), bad);
        else hideNotice();
        // Con un solo paquete nuevo, se abre directo la ventanita de WhatsApp.
        // Con varios, cada uno tiene su botón: WhatsApp pide que se agreguen de a uno.
        if (toAdd.size() == 1 && !noWhatsApp) addToWhatsApp(toAdd.get(0));
    }

    private static void append(StringBuilder sb, String line) {
        if (sb.length() > 0) sb.append("\n\n");
        sb.append(line);
    }

    // ---------- Lista ----------

    private static final class Row {
        final PackStore.Pack pack;
        final WhatsApp.Status status;
        final Bitmap tray;

        Row(PackStore.Pack pack, WhatsApp.Status status, Bitmap tray) {
            this.pack = pack;
            this.status = status;
            this.tray = tray;
        }
    }

    private static WhatsApp.Status statusOf(List<Row> rows, String id) {
        for (Row r : rows) {
            if (r.pack.id.equals(id)) return r.status;
        }
        return WhatsApp.Status.NOT_ADDED;
    }

    /** En segundo plano: lee los paquetes, sus íconos y si ya están en WhatsApp. */
    private List<Row> loadRows() {
        List<Row> rows = new ArrayList<>();
        for (PackStore.Pack p : PackStore.list(this)) {
            File tray = PackStore.file(this, p.id, PackStore.TRAY);
            Bitmap bmp = tray == null ? null : BitmapFactory.decodeFile(tray.getPath());
            rows.add(new Row(p, WhatsApp.status(this, p.id), bmp));
        }
        return rows;
    }

    private void refresh(Runnable then) {
        io.execute(() -> {
            List<Row> rows = loadRows();
            main.post(() -> {
                if (isFinishing() || isDestroyed()) return;
                render(rows);
                if (then != null) then.run();
            });
        });
    }

    private void render(List<Row> rows) {
        packsView.removeAllViews();
        LayoutInflater inflater = getLayoutInflater();
        for (Row r : rows) {
            View item = inflater.inflate(R.layout.item_pack, packsView, false);
            ((ImageView) item.findViewById(R.id.tray)).setImageBitmap(r.tray);
            ((TextView) item.findViewById(R.id.name)).setText(r.pack.name);
            ((TextView) item.findViewById(R.id.detail)).setText(getString(
                    r.pack.animated ? R.string.pack_detail_animated : R.string.pack_detail_static, r.pack.count));
            Button add = item.findViewById(R.id.add);
            TextView status = item.findViewById(R.id.status);
            if (r.status == WhatsApp.Status.ADDED) {
                add.setVisibility(View.GONE);
                status.setVisibility(View.VISIBLE);
                status.setText(R.string.in_whatsapp);
            } else {
                add.setContentDescription(getString(R.string.add_to_whatsapp) + ": " + r.pack.name);
                add.setOnClickListener(v -> addToWhatsApp(r.pack));
            }
            item.setOnClickListener(v -> askDelete(r.pack));
            packsView.addView(item);
        }
        boolean none = rows.isEmpty();
        emptyView.setVisibility(none ? View.VISIBLE : View.GONE);
        moreView.setVisibility(none ? View.GONE : View.VISIBLE);
    }

    // ---------- WhatsApp ----------

    private void addToWhatsApp(PackStore.Pack pack) {
        addingId = pack.id;
        addingName = pack.name;
        if (!WhatsApp.add(this, pack, ADD_PACK)) {
            addingId = null;
            showNotice(getString(R.string.no_whatsapp_long), true);
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != ADD_PACK) return;
        String name = addingName;
        if (name == null && addingId != null) {
            PackStore.Pack p = PackStore.get(this, addingId);
            name = p == null ? "" : p.name;
        }
        addingId = null;
        if (resultCode == RESULT_OK) {
            showNotice(getString(R.string.added_ok, name), false);
        } else if (data != null && data.getStringExtra("validation_error") != null) {
            String why = data.getStringExtra("validation_error");
            Log.e(TAG, "WhatsApp no aceptó el paquete: " + why);
            showNotice(getString(R.string.not_added_detail, why), true);
        }
        refresh(null);
    }

    // ---------- Borrar ----------

    private void askDelete(PackStore.Pack pack) {
        String detail = getString(pack.animated ? R.string.pack_detail_animated : R.string.pack_detail_static, pack.count);
        new AlertDialog.Builder(this)
                .setTitle(pack.name)
                .setMessage(getString(R.string.delete_message, detail))
                .setNegativeButton(R.string.close, null)
                .setPositiveButton(R.string.delete, (d, w) -> io.execute(() -> {
                    PackStore.delete(this, pack.id);
                    getContentResolver().notifyChange(StickerProvider.metadataUri(this), null);
                    main.post(() -> showNotice(getString(R.string.deleted, pack.name), false));
                    refresh(null);
                }))
                .show();
    }

    // ---------- Varios ----------

    private void openSteeky() {
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(StickerProvider.WEBSITE)));
        } catch (ActivityNotFoundException e) {
            Log.w(TAG, "No hay navegador", e);
        }
    }

    private void showNotice(String text, boolean error) {
        notice.setText(text);
        notice.setBackgroundResource(error ? R.drawable.notice_error : R.drawable.notice_info);
        notice.setTextColor(getColor(error ? R.color.error_ink : R.color.info_ink));
        notice.setVisibility(View.VISIBLE);
    }

    private void hideNotice() {
        notice.setVisibility(View.GONE);
    }
}
