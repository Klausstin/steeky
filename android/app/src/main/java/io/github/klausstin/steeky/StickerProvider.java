package io.github.klausstin.steeky;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.content.UriMatcher;
import android.content.res.AssetFileDescriptor;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;

import java.io.File;
import java.io.FileNotFoundException;
import java.util.Collections;
import java.util.List;

/**
 * Le muestra los paquetes a WhatsApp. Las rutas y los nombres de columnas son los que usa WhatsApp
 * (ver github.com/WhatsApp/stickers, StickerContentProvider): no cambiarlos.
 */
public class StickerProvider extends ContentProvider {
    static final String AUTHORITY_SUFFIX = ".stickers";
    static final String PUBLISHER = "Steeky";
    static final String WEBSITE = "https://klausstin.github.io/steeky/";
    // WhatsApp pide al menos un emoji por sticker; se usa para buscarlos.
    static final String EMOJI = "😀";

    private static final int METADATA = 1;
    private static final int METADATA_ONE = 2;
    private static final int STICKERS = 3;
    private static final int ASSET = 4;

    private final UriMatcher matcher = new UriMatcher(UriMatcher.NO_MATCH);

    static String authority(Context c) {
        return c.getPackageName() + AUTHORITY_SUFFIX;
    }

    static Uri metadataUri(Context c) {
        return new Uri.Builder().scheme("content").authority(authority(c)).appendPath("metadata").build();
    }

    @Override
    public boolean onCreate() {
        String authority = authority(getContext());
        matcher.addURI(authority, "metadata", METADATA);
        matcher.addURI(authority, "metadata/*", METADATA_ONE);
        matcher.addURI(authority, "stickers/*", STICKERS);
        matcher.addURI(authority, "stickers_asset/*/*", ASSET);
        return true;
    }

    @Override
    public Cursor query(Uri uri, String[] projection, String selection, String[] selectionArgs, String sortOrder) {
        Context c = getContext();
        switch (matcher.match(uri)) {
            case METADATA:
                return packCursor(uri, PackStore.list(c));
            case METADATA_ONE: {
                PackStore.Pack p = PackStore.get(c, uri.getLastPathSegment());
                return packCursor(uri, p == null ? Collections.emptyList() : Collections.singletonList(p));
            }
            case STICKERS:
                return stickerCursor(uri, PackStore.get(c, uri.getLastPathSegment()));
            default:
                throw new IllegalArgumentException("Ruta desconocida: " + uri);
        }
    }

    private Cursor packCursor(Uri uri, List<PackStore.Pack> packs) {
        MatrixCursor cursor = new MatrixCursor(new String[]{
                "sticker_pack_identifier",
                "sticker_pack_name",
                "sticker_pack_publisher",
                "sticker_pack_icon",
                "android_play_store_link",
                "ios_app_download_link",
                "sticker_pack_publisher_email",
                "sticker_pack_publisher_website",
                "sticker_pack_privacy_policy_website",
                "sticker_pack_license_agreement_website",
                "image_data_version",
                "whatsapp_will_not_cache_stickers",
                "animated_sticker_pack",
        });
        for (PackStore.Pack p : packs) {
            cursor.newRow()
                    .add(p.id)
                    .add(p.name)
                    .add(PUBLISHER)
                    .add(PackStore.TRAY)
                    .add("")
                    .add("")
                    .add("")
                    .add(WEBSITE)
                    .add("")
                    .add("")
                    .add(String.valueOf(p.version))
                    .add(0)
                    .add(p.animated ? 1 : 0);
        }
        cursor.setNotificationUri(getContext().getContentResolver(), uri);
        return cursor;
    }

    private Cursor stickerCursor(Uri uri, PackStore.Pack p) {
        MatrixCursor cursor = new MatrixCursor(new String[]{
                "sticker_file_name",
                "sticker_emoji",
                "sticker_accessibility_text",
        });
        if (p != null) {
            for (int i = 0; i < p.count; i++) {
                cursor.addRow(new Object[]{PackStore.Pack.stickerFile(i), EMOJI, null});
            }
        }
        cursor.setNotificationUri(getContext().getContentResolver(), uri);
        return cursor;
    }

    @Override
    public AssetFileDescriptor openAssetFile(Uri uri, String mode) throws FileNotFoundException {
        if (matcher.match(uri) != ASSET || !"r".equals(mode)) throw new FileNotFoundException(uri.toString());
        List<String> seg = uri.getPathSegments();
        File f = PackStore.file(getContext(), seg.get(1), seg.get(2));
        if (f == null) throw new FileNotFoundException(uri.toString());
        return new AssetFileDescriptor(ParcelFileDescriptor.open(f, ParcelFileDescriptor.MODE_READ_ONLY), 0, f.length());
    }

    @Override
    public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        return openAssetFile(uri, mode).getParcelFileDescriptor();
    }

    @Override
    public String getType(Uri uri) {
        String authority = authority(getContext());
        switch (matcher.match(uri)) {
            case METADATA:
                return "vnd.android.cursor.dir/vnd." + authority + ".metadata";
            case METADATA_ONE:
                return "vnd.android.cursor.item/vnd." + authority + ".metadata";
            case STICKERS:
                return "vnd.android.cursor.dir/vnd." + authority + ".stickers";
            case ASSET:
                return uri.getLastPathSegment().endsWith(".png") ? "image/png" : "image/webp";
            default:
                throw new IllegalArgumentException("Ruta desconocida: " + uri);
        }
    }

    @Override
    public Uri insert(Uri uri, ContentValues values) {
        throw new UnsupportedOperationException("No se puede escribir");
    }

    @Override
    public int delete(Uri uri, String selection, String[] selectionArgs) {
        throw new UnsupportedOperationException("No se puede escribir");
    }

    @Override
    public int update(Uri uri, ContentValues values, String selection, String[] selectionArgs) {
        throw new UnsupportedOperationException("No se puede escribir");
    }
}
