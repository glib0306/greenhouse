package com.greenhouse.iims.field;

import android.content.Intent;
import android.os.Bundle;
import android.text.InputType;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import androidx.appcompat.app.AlertDialog;
import androidx.appcompat.app.AppCompatActivity;

import com.google.gson.JsonObject;
import com.greenhouse.iims.field.core.ApiClient;
import com.greenhouse.iims.field.core.ApiException;
import com.greenhouse.iims.field.core.Transport;

import static com.greenhouse.iims.field.App.L;

/**
 * First start and sign-in. With an https:// address the server's own CA certificate is downloaded once and its
 * fingerprint shown: the user compares it with Settings -> Network & Sync on the server before it is trusted.
 */
public final class ConnectActivity extends AppCompatActivity {
    private EditText server, user, pass;
    private TextView status;
    private Button go;

    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        App app = App.self;
        LinearLayout col = Ui.column(this);
        col.setBackgroundColor(Ui.BG);
        col.addView(Ui.text(this, "Greenhouse IIMS", 24, Ui.TEXT, true));
        col.addView(Ui.text(this, L("Field app · works offline, syncs when connected", "现场应用 · 离线可用，联网时自动同步"), 14, Ui.GREEN, true));
        LinearLayout card = Ui.card(this);
        card.addView(Ui.label(this, L("Server address", "服务器地址")));
        server = Ui.edit(this, "https://192.168.1.20:48621", false);
        server.setInputType(InputType.TYPE_TEXT_VARIATION_URI);
        server.setText(app.prefs.getString("server", ""));
        card.addView(server);
        card.addView(Ui.text(this, L("Use the https:// address shown on the server under Settings → Network & Sync.", "请使用服务器“系统设置 → 网络与同步”中显示的 https:// 地址。"), 12, Ui.DIM, false));
        card.addView(Ui.label(this, L("Username", "用户名")));
        user = Ui.edit(this, "", false); user.setText(app.prefs.getString("username", "")); card.addView(user);
        card.addView(Ui.label(this, L("Password", "密码")));
        pass = Ui.edit(this, "", false); pass.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD); card.addView(pass);
        go = Ui.button(this, L("Sign in", "登录"), true, v -> start());
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, Ui.dp(this, 48)); lp.topMargin = Ui.dp(this, 14);
        card.addView(go, lp);
        status = Ui.text(this, "", 13, Ui.BAD, false); status.setPadding(0, Ui.dp(this, 10), 0, 0);
        card.addView(status);
        col.addView(card);
        if (app.revoked) status.setText(L("This device was revoked by an administrator.", "此设备已被管理员吊销。"));
        else if (app.needsSignIn) status.setText(L("Your sign-in has expired. Changes waiting on this phone are kept.", "登录已过期。本机待上传的修改会保留。"));
        ScrollView sv = new ScrollView(this); sv.addView(col); sv.setBackgroundColor(Ui.BG);
        setContentView(sv);
    }

    private void busy(boolean b, String msg) { go.setEnabled(!b); status.setTextColor(b ? Ui.DIM : Ui.BAD); status.setText(msg); }

    private void start() {
        final String url = ApiClient.normalise(server.getText().toString());
        final String u = user.getText().toString().trim(), p = pass.getText().toString();
        if (u.isEmpty() || p.isEmpty()) { status.setText(L("Enter username and password.", "请输入用户名和密码。")); return; }
        App app = App.self;
        String prevUser = app.prefs.getString("username", null);
        if (prevUser != null && !prevUser.equalsIgnoreCase(u) && app.pending() > 0) {
            status.setText(L(app.pending() + " changes by " + prevUser + " have not been sent yet. Sign in as " + prevUser + " to send them, or discard them on the Sync tab first.",
                prevUser + " 的 " + app.pending() + " 条修改尚未上传。请以 " + prevUser + " 登录上传，或先在“同步”页丢弃。"));
            return;
        }
        busy(true, L("Connecting…", "正在连接…"));
        final boolean sameServer = url.equals(app.prefs.getString("server", null)) && app.prefs.getString("ca_pem", null) != null;
        app.worker.execute(() -> {
            try {
                if (url.startsWith("https://") && !sameServer) {
                    String pem = ApiClient.fetchCaUnverified(url);
                    String fp = ApiClient.fingerprint(ApiClient.parsePem(pem));
                    runOnUiThread(() -> confirmCa(url, pem, fp, u, p));
                } else signIn(url, url.startsWith("https://") ? app.prefs.getString("ca_pem", null) : null, u, p);
            } catch (Exception e) { runOnUiThread(() -> busy(false, L("Cannot reach the server: ", "无法连接服务器：") + e.getMessage())); }
        });
    }

    private void confirmCa(String url, String pem, String fp, String u, String p) {
        new AlertDialog.Builder(this)
            .setTitle(L("Trust this server?", "信任此服务器？"))
            .setMessage(L("Compare this fingerprint with the one shown on the server under Settings → Network & Sync → CA fingerprint. Only continue if they are identical.\n\n",
                "请将以下指纹与服务器“系统设置 → 网络与同步 → CA 指纹”比对，完全一致才可继续。\n\n") + fp)
            .setPositiveButton(L("They match", "完全一致"), (d, w) -> App.self.worker.execute(() -> signIn(url, pem, u, p)))
            .setNegativeButton(L("Cancel", "取消"), (d, w) -> busy(false, L("Not connected.", "未连接。")))
            .setCancelable(false).show();
    }

    private void signIn(String url, String pem, String u, String p) {
        App app = App.self;
        try {
            ApiClient api = new ApiClient(url, pem);
            JsonObject body = new JsonObject(); body.addProperty("username", u); body.addProperty("password", p);
            Transport.Response r = api.request("POST", "/auth/login", body);
            if (!r.ok()) throw new ApiException(r.status, r.message());
            JsonObject o = r.body.getAsJsonObject();
            String token = o.get("token").getAsString();
            JsonObject usr = o.getAsJsonObject("user");
            boolean serverChanged = !url.equals(app.prefs.getString("server", null));
            app.prefs.edit().putString("server", url).putString("ca_pem", pem).putString("token", token).putString("username", u)
                .putString("display_name", usr.get("display_name").getAsString()).apply();
            app.rebuildClient();
            if (serverChanged) app.engine.reset();
            app.engine.register(app.deviceUid(), app.deviceName(), app.appVersion());
            app.needsSignIn = false; app.revoked = false;
            runOnUiThread(() -> { startActivity(new Intent(this, MainActivity.class)); finish(); });
        } catch (ApiException e) {
            runOnUiThread(() -> busy(false, e.status == 401 ? L("Wrong username or password.", "用户名或密码错误。") : e.getMessage()));
        } catch (Exception e) {
            runOnUiThread(() -> busy(false, L("Connection failed: ", "连接失败：") + e.getMessage()));
        }
    }
}
