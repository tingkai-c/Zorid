package dev.klac.mobile;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyStore;
import java.util.Arrays;
import javax.crypto.AEADBadTagException;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

final class NativeSessionStore {
    private static final String KEY_ALIAS = "dev.klac.mobile.auth.session";
    private static final String TRANSFORMATION = "AES/GCM/NoPadding";
    private static final int IV_BYTES = 12;
    private static final int TAG_BITS = 128;

    private final SharedPreferences preferences;
    private final String origin;

    NativeSessionStore(Context context, String origin) {
        preferences = context.getSharedPreferences("zorid-native-auth", Context.MODE_PRIVATE);
        this.origin = origin;
    }

    void save(String token) throws GeneralSecurityException, IOException {
        Cipher cipher = Cipher.getInstance(TRANSFORMATION);
        cipher.init(Cipher.ENCRYPT_MODE, key(true));
        cipher.updateAAD(origin.getBytes(StandardCharsets.UTF_8));
        byte[] encrypted = cipher.doFinal(token.getBytes(StandardCharsets.UTF_8));
        byte[] stored = Arrays.copyOf(cipher.getIV(), IV_BYTES + encrypted.length);
        System.arraycopy(encrypted, 0, stored, IV_BYTES, encrypted.length);
        if (!preferences.edit().putString(origin, Base64.encodeToString(stored, Base64.NO_WRAP)).commit()) {
            throw new IOException("Unable to persist native session");
        }
    }

    String read() throws GeneralSecurityException, IOException {
        String value = preferences.getString(origin, null);
        if (value == null) return null;
        SecretKey key = key(false);
        if (key == null) {
            clear();
            return null;
        }
        try {
            byte[] stored = Base64.decode(value, Base64.NO_WRAP);
            Cipher cipher = Cipher.getInstance(TRANSFORMATION);
            cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(TAG_BITS, stored, 0, IV_BYTES));
            cipher.updateAAD(origin.getBytes(StandardCharsets.UTF_8));
            return new String(
                cipher.doFinal(stored, IV_BYTES, stored.length - IV_BYTES),
                StandardCharsets.UTF_8
            );
        } catch (AEADBadTagException | IllegalArgumentException error) {
            clear();
            return null;
        }
    }

    void clear() throws IOException {
        if (!preferences.edit().remove(origin).commit()) {
            throw new IOException("Unable to remove native session");
        }
    }

    private SecretKey key(boolean create) throws GeneralSecurityException, IOException {
        KeyStore keyStore = KeyStore.getInstance("AndroidKeyStore");
        keyStore.load(null);
        SecretKey key = (SecretKey) keyStore.getKey(KEY_ALIAS, null);
        if (key != null || !create) return key;

        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(
            KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build());
        return generator.generateKey();
    }
}
