package dev.klac.mobile;

import android.content.ContentResolver;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.widget.Toast;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.RandomAccessFile;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import org.json.JSONException;

@CapacitorPlugin(name = "PDFShare")
public final class PdfSharePlugin extends Plugin {
    private static final int CHUNK_SIZE = 512 * 1024;
    private static final int MAX_SIZE = 32 * 1024 * 1024;

    @Override
    protected void handleOnNewIntent(Intent intent) {
        if (!Intent.ACTION_SEND.equals(intent.getAction()) || !"application/pdf".equals(intent.getType())) return;
        Uri uri = Build.VERSION.SDK_INT >= 33
            ? intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri.class)
            : intent.getParcelableExtra(Intent.EXTRA_STREAM);
        if (uri == null && intent.getClipData() != null) uri = intent.getClipData().getItemAt(0).getUri();
        if (uri == null || !ContentResolver.SCHEME_CONTENT.equals(uri.getScheme())) return;

        Uri sharedUri = uri;
        getBridge().execute(() -> {
            try {
                stage(sharedUri);
                notifyListeners("pdfShareReceived", new JSObject());
            } catch (IOException | RuntimeException error) {
                getActivity().runOnUiThread(() -> Toast.makeText(
                    getContext(), R.string.pdf_share_error, Toast.LENGTH_LONG
                ).show());
            }
        });
    }

    @PluginMethod
    public void pending(PluginCall call) {
        JSArray files = new JSArray();
        File[] receipts = inbox().listFiles();
        if (receipts != null) {
            for (File receipt : receipts) {
                if (!isReceiptId(receipt.getName())) continue;
                try {
                    JSObject file = metadata(receipt);
                    file.put("size", new File(receipt, "pdf").length());
                    files.put(file);
                } catch (IOException | JSONException ignored) {
                    // A receipt deleted by the user is no longer pending.
                }
            }
        }
        call.resolve(new JSObject().put("files", files));
    }

    @PluginMethod
    public void read(PluginCall call) {
        String id = call.getString("id");
        Integer offset = call.getInt("offset");
        if (!isReceiptId(id) || offset == null || offset < 0) {
            call.reject("Invalid PDF receipt or offset");
            return;
        }

        try (RandomAccessFile input = new RandomAccessFile(new File(new File(inbox(), id), "pdf"), "r")) {
            if (offset > input.length()) {
                call.reject("Invalid PDF offset");
                return;
            }
            input.seek(offset);
            byte[] chunk = new byte[(int) Math.min(CHUNK_SIZE, input.length() - offset)];
            input.readFully(chunk);
            call.resolve(new JSObject()
                .put("base64", Base64.encodeToString(chunk, Base64.NO_WRAP))
                .put("done", input.getFilePointer() == input.length()));
        } catch (IOException error) {
            call.reject("Shared PDF is unavailable", error);
        }
    }

    @PluginMethod
    public void remove(PluginCall call) {
        String id = call.getString("id");
        if (!isReceiptId(id)) {
            call.reject("Invalid PDF receipt");
            return;
        }
        File receipt = new File(inbox(), id);
        if (receipt.exists() && !deleteReceipt(receipt)) {
            call.reject("Could not remove shared PDF");
            return;
        }
        call.resolve();
    }

    private void stage(Uri uri) throws IOException {
        File parent = inbox();
        if (!parent.isDirectory() && !parent.mkdirs()) throw new IOException("Could not create inbox");
        String id = UUID.randomUUID().toString();
        File temporary = new File(parent, "." + id);
        if (!temporary.mkdir()) throw new IOException("Could not create receipt");
        try {
            ContentResolver resolver = getContext().getContentResolver();
            String name = "Document.pdf";
            try (Cursor row = resolver.query(uri, new String[] {OpenableColumns.DISPLAY_NAME}, null, null, null)) {
                if (row != null && row.moveToFirst() && row.getString(0) != null && !row.getString(0).trim().isEmpty()) {
                    name = row.getString(0);
                }
            }

            try (InputStream source = resolver.openInputStream(uri)) {
                if (source == null) throw new IOException("No PDF stream");
                copyPdf(source, new File(temporary, "pdf"));
            }

            try (FileOutputStream output = new FileOutputStream(new File(temporary, "metadata"))) {
                output.write(new JSObject().put("id", id).put("name", name).toString().getBytes(StandardCharsets.UTF_8));
            }
            if (!temporary.renameTo(new File(parent, id))) throw new IOException("Could not publish receipt");
        } finally {
            if (temporary.exists()) deleteReceipt(temporary);
        }
    }

    private static void copyPdf(InputStream source, File destination) throws IOException {
        try (BufferedInputStream input = new BufferedInputStream(source);
             FileOutputStream output = new FileOutputStream(destination)) {
            byte[] chunk = new byte[CHUNK_SIZE];
            input.mark(5);
            for (byte expected : "%PDF-".getBytes(StandardCharsets.US_ASCII)) {
                if (input.read() != expected) throw new IOException("Invalid PDF header");
            }
            input.reset();
            int size = 0;
            int count;
            while ((count = input.read(chunk)) != -1) {
                size += count;
                if (size > MAX_SIZE) throw new IOException("PDF exceeds 32 MiB");
                output.write(chunk, 0, count);
            }
        }
    }

    private static JSObject metadata(File receipt) throws IOException, JSONException {
        try (RandomAccessFile input = new RandomAccessFile(new File(receipt, "metadata"), "r")) {
            byte[] bytes = new byte[(int) input.length()];
            input.readFully(bytes);
            return new JSObject(new String(bytes, StandardCharsets.UTF_8));
        }
    }

    private File inbox() {
        return new File(getContext().getNoBackupFilesDir(), "pdf-share");
    }

    private static boolean isReceiptId(String id) {
        return id != null && id.matches("[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}");
    }

    private static boolean deleteReceipt(File receipt) {
        File[] files = receipt.listFiles();
        if (files == null) return false;
        for (File file : files) {
            if (!file.delete()) return false;
        }
        return receipt.delete();
    }
}
