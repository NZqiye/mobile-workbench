package cc.qiyeonline.workbench;

import android.content.Context;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import java.security.KeyStore;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import org.json.JSONObject;

final class BookCredentials {
    private static final String ALIAS = "qiye-zlibrary-credentials";
    private static SecretKey key() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (!store.containsAlias(ALIAS)) {
            KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
            generator.init(new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
            return generator.generateKey();
        }
        return ((KeyStore.SecretKeyEntry) store.getEntry(ALIAS, null)).getSecretKey();
    }
    static JSONObject handle(Context context, JSONObject input) throws Exception {
        String owner = input.getString("owner");
        if (!owner.equals("personal-workbench") && !owner.equals("test-workbench")) throw new Exception("账号无效");
        android.content.SharedPreferences prefs = context.getSharedPreferences("book-credentials", Context.MODE_PRIVATE);
        String operation = input.getString("operation");
        if (operation.equals("delete")) {
            if (!prefs.edit().remove(owner).commit()) throw new Exception("清除失败，请重试");
            return new JSONObject();
        }
        if (operation.equals("put")) {
            String email = input.getString("email"), password = input.getString("password");
            if (email.length() > 200 || password.length() > 512 || password.isEmpty()) throw new Exception("账号或密码格式无效");
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, key());
            cipher.updateAAD(owner.getBytes("UTF-8"));
            byte[] encrypted = cipher.doFinal(new JSONObject().put("email", email).put("password", password).toString().getBytes("UTF-8"));
            String saved = Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP) + "." + Base64.encodeToString(encrypted, Base64.NO_WRAP);
            if (!prefs.edit().putString(owner, saved).commit()) throw new Exception("密码保存失败，请重试");
            return new JSONObject();
        }
        if (!operation.equals("get")) throw new Exception("操作无效");
        String saved = prefs.getString(owner, "");
        if (saved.isEmpty()) return new JSONObject();
        String[] parts = saved.split("\\.", 2);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, Base64.decode(parts[0], Base64.NO_WRAP)));
        cipher.updateAAD(owner.getBytes("UTF-8"));
        return new JSONObject(new String(cipher.doFinal(Base64.decode(parts[1], Base64.NO_WRAP)), "UTF-8"));
    }
}
