package io.github.klausstin.steeky;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;

/**
 * Cómo se habla con WhatsApp (y WhatsApp Business): saber si un paquete ya está agregado y pedir agregarlo.
 * Sigue el ejemplo oficial de github.com/WhatsApp/stickers (WhitelistCheck y AddStickerPackActivity).
 */
final class WhatsApp {
    static final String CONSUMER = "com.whatsapp";
    static final String BUSINESS = "com.whatsapp.w4b";
    private static final String ADD_ACTION = "com.whatsapp.intent.action.ENABLE_STICKER_PACK";

    enum Status { NO_WHATSAPP, ADDED, NOT_ADDED }

    private WhatsApp() {
    }

    static boolean installed(PackageManager pm, String pkg) {
        try {
            ApplicationInfo info = pm.getApplicationInfo(pkg, 0);
            return info.enabled;
        } catch (PackageManager.NameNotFoundException e) {
            return false;
        }
    }

    /** null si no se puede saber (WhatsApp viejo o no instalado). */
    private static Boolean addedIn(Context c, String pkg, String packId) {
        PackageManager pm = c.getPackageManager();
        if (!installed(pm, pkg)) return null;
        String authority = pkg + ".provider.sticker_whitelist_check";
        if (pm.resolveContentProvider(authority, 0) == null) return null;
        Uri uri = new Uri.Builder().scheme("content").authority(authority).appendPath("is_whitelisted")
                .appendQueryParameter("authority", StickerProvider.authority(c))
                .appendQueryParameter("identifier", packId).build();
        try (Cursor cursor = c.getContentResolver().query(uri, null, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                return cursor.getInt(cursor.getColumnIndexOrThrow("result")) == 1;
            }
        } catch (RuntimeException e) {
            return null;
        }
        return null;
    }

    static Status status(Context c, String packId) {
        PackageManager pm = c.getPackageManager();
        boolean consumer = installed(pm, CONSUMER);
        boolean business = installed(pm, BUSINESS);
        if (!consumer && !business) return Status.NO_WHATSAPP;
        if (consumer && !Boolean.TRUE.equals(addedIn(c, CONSUMER, packId))) return Status.NOT_ADDED;
        if (business && !Boolean.TRUE.equals(addedIn(c, BUSINESS, packId))) return Status.NOT_ADDED;
        return Status.ADDED;
    }

    /**
     * Abre la ventanita de WhatsApp que pregunta si agregar el paquete. Si hay WhatsApp y WhatsApp Business,
     * y no está en ninguno, Android pregunta en cuál.
     *
     * @return false si no hay un WhatsApp que lo pueda recibir.
     */
    static boolean add(Activity a, PackStore.Pack pack, int requestCode) {
        PackageManager pm = a.getPackageManager();
        boolean consumer = installed(pm, CONSUMER);
        boolean business = installed(pm, BUSINESS);
        if (!consumer && !business) return false;
        boolean inConsumer = consumer && Boolean.TRUE.equals(addedIn(a, CONSUMER, pack.id));
        boolean inBusiness = business && Boolean.TRUE.equals(addedIn(a, BUSINESS, pack.id));
        Intent intent = new Intent(ADD_ACTION)
                .putExtra("sticker_pack_id", pack.id)
                .putExtra("sticker_pack_authority", StickerProvider.authority(a))
                .putExtra("sticker_pack_name", pack.name);
        try {
            if (consumer && business && !inConsumer && !inBusiness) {
                a.startActivityForResult(Intent.createChooser(intent, a.getString(R.string.add_to_whatsapp)), requestCode);
            } else {
                intent.setPackage(consumer && !inConsumer ? CONSUMER : BUSINESS);
                a.startActivityForResult(intent, requestCode);
            }
            return true;
        } catch (ActivityNotFoundException e) {
            return false;
        }
    }
}
