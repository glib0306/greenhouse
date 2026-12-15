package com.greenhouse.iims.field;

import android.content.Intent;
import android.os.Bundle;
import android.view.Gravity;
import android.view.Menu;
import android.view.View;
import android.view.ViewGroup;
import android.widget.CheckBox;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.Spinner;
import android.widget.TextView;

import androidx.appcompat.app.AlertDialog;
import androidx.appcompat.app.AppCompatActivity;

import com.google.android.material.bottomnavigation.BottomNavigationView;
import com.google.gson.JsonObject;
import com.greenhouse.iims.field.core.OutboxOp;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

import static com.greenhouse.iims.field.App.L;
import static com.greenhouse.iims.field.Ui.num;
import static com.greenhouse.iims.field.Ui.str;

/** Tasks, scouting, harvest and sync. Every change goes to the outbox first, so the app works without a network. */
public final class MainActivity extends AppCompatActivity implements App.Listener {
    private static final int TASKS = 1, SCOUT = 2, HARVEST = 3, SYNC = 4;
    private App app;
    private TextView statusBar;
    private FrameLayout content;
    private int tab = TASKS;
    private final Runnable periodic = new Runnable() { public void run() { app.syncNow(); app.ui.postDelayed(this, 5 * 60 * 1000); } };

    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        app = App.self;
        if (!app.signedIn()) { startActivity(new Intent(this, ConnectActivity.class)); finish(); return; }
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(Ui.BG);
        statusBar = Ui.text(this, "", 13, Ui.DIM, false);
        int p = Ui.dp(this, 10); statusBar.setPadding(p * 2, p, p * 2, p);
        statusBar.setBackgroundColor(0xFFFFFFFF);
        statusBar.setOnClickListener(v -> app.syncNow());
        root.addView(statusBar);
        content = new FrameLayout(this);
        root.addView(content, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1));
        BottomNavigationView nav = new BottomNavigationView(this);
        Menu m = nav.getMenu();
        m.add(Menu.NONE, TASKS, 1, L("Tasks", "作业")).setIcon(R.drawable.ic_tasks);
        m.add(Menu.NONE, SCOUT, 2, L("Scouting", "巡查")).setIcon(R.drawable.ic_scout);
        m.add(Menu.NONE, HARVEST, 3, L("Harvest", "采收")).setIcon(R.drawable.ic_harvest);
        m.add(Menu.NONE, SYNC, 4, L("Sync", "同步")).setIcon(R.drawable.ic_sync);
        nav.setBackgroundColor(0xFFFFFFFF);
        nav.setOnNavigationItemSelectedListener(item -> { tab = item.getItemId(); render(); return true; });
        root.addView(nav);
        setContentView(root);
        setTitle(L("Greenhouse IIMS Field", "温室现场"));
    }

    @Override protected void onResume() {
        super.onResume();
        if (app.engine == null) return;
        app.addListener(this);
        render();
        app.ui.removeCallbacks(periodic);
        app.ui.post(periodic);
    }
    @Override protected void onPause() { super.onPause(); app.removeListener(this); app.ui.removeCallbacks(periodic); }

    @Override public void onSyncChanged() {
        if (app.needsSignIn || app.revoked) { startActivity(new Intent(this, ConnectActivity.class)); return; }
        render();
    }

    private void updateStatus() {
        int pend = app.pending();
        String s;
        if (app.syncing) s = L("Syncing…", "正在同步…");
        else if (app.lastError != null) s = "⚠ " + app.lastError;
        else s = L("Synced ", "已同步 ") + Ui.time(app.engine.lastOk());
        s += "   ·   " + (pend == 0 ? L("nothing to send", "无待上传") : pend + L(" waiting to send", " 条待上传")) + "   ·   " + L("tap to sync", "点击同步");
        statusBar.setText(s);
        statusBar.setTextColor(app.lastError != null && !app.syncing ? Ui.WARN : Ui.DIM);
    }

    private void render() {
        if (statusBar == null) return;
        updateStatus();
        content.removeAllViews();
        LinearLayout col = Ui.column(this);
        switch (tab) {
            case TASKS: tasks(col); break;
            case SCOUT: scouting(col); break;
            case HARVEST: harvest(col); break;
            default: sync(col);
        }
        ScrollView sv = new ScrollView(this); sv.addView(col); content.addView(sv);
    }

    // ---------- lookups in the local copy
    private String ghCode(long id) { JsonObject g = app.store.get("greenhouses", id); return g == null ? "?" : str(g, "code"); }
    private List<Ui.Item> greenhouses() { List<Ui.Item> l = new ArrayList<>(); for (JsonObject g : app.store.all("greenhouses")) l.add(new Ui.Item(num(g, "id"), str(g, "code") + " · " + (App.zh() && !str(g, "name_zh").isEmpty() ? str(g, "name_zh") : str(g, "name")))); return l; }
    private String cropName(long id) { JsonObject c = app.store.get("crops", id); return c == null ? "" : (App.zh() && !str(c, "name_zh").isEmpty() ? str(c, "name_zh") : str(c, "name_en")); }
    private List<Ui.Item> activeBatches(long gh) {
        List<Ui.Item> l = new ArrayList<>();
        for (JsonObject b : app.store.all("batches")) if ("in_progress".equals(str(b, "status")) && (gh < 0 || num(b, "greenhouse_id") == gh)) l.add(new Ui.Item(num(b, "id"), str(b, "batch_no") + " · " + cropName(num(b, "crop_id")) + " · " + ghCode(num(b, "greenhouse_id"))));
        return l;
    }
    private boolean pendingFor(String path) { for (OutboxOp o : app.store.ops()) if (OutboxOp.PENDING.equals(o.status) && o.path.equals(path)) return true; return false; }
    private void queued(String what) { app.notifyChanged(); app.syncNow(); android.widget.Toast.makeText(this, what + L(" saved: sent when connected", " 已保存：联网后上传"), android.widget.Toast.LENGTH_SHORT).show(); }

    // ---------- Tasks
    private void tasks(LinearLayout col) {
        col.addView(Ui.title(this, L("Open tasks", "待办作业")));
        List<JsonObject> rows = new ArrayList<>();
        for (JsonObject t : app.store.all("operation_tasks")) { String st = str(t, "status"); if (st.equals("pending") || st.equals("in_progress") || st.equals("delayed")) rows.add(t); }
        Collections.sort(rows, (a, b) -> str(a, "plan_start").compareTo(str(b, "plan_start")));
        if (rows.isEmpty()) col.addView(Ui.text(this, app.store.count("operation_tasks") == 0 ? L("No data yet: tap the bar above to sync.", "尚无数据：点击上方状态栏同步。") : L("No open tasks.", "没有待办作业。"), 14, Ui.DIM, false));
        for (JsonObject t : rows) {
            LinearLayout c = Ui.card(this);
            LinearLayout head = new LinearLayout(this); head.setOrientation(LinearLayout.HORIZONTAL); head.setGravity(Gravity.CENTER_VERTICAL);
            TextView no = Ui.text(this, str(t, "task_no"), 15, Ui.TEXT, true);
            head.addView(no, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
            String st = str(t, "status");
            head.addView(Ui.pill(this, statusText(st), st.equals("delayed") ? Ui.BAD : st.equals("in_progress") ? Ui.GREEN : Ui.WARN));
            c.addView(head);
            c.addView(Ui.text(this, str(t, "title"), 14, Ui.TEXT, false));
            c.addView(Ui.text(this, ghCode(num(t, "greenhouse_id")) + " · " + str(t, "task_type") + " · " + str(t, "plan_start").replace('T', ' ').substring(0, Math.min(16, str(t, "plan_start").length())), 12, Ui.DIM, false));
            if (pendingFor("/operation-tasks/" + num(t, "id"))) c.addView(Ui.text(this, L("⟳ change waiting to send", "⟳ 修改待上传"), 12, Ui.WARN, false));
            c.setOnClickListener(v -> taskDialog(t));
            col.addView(c);
        }
    }
    private static String statusText(String st) {
        switch (st) { case "pending": return L("Pending", "待开始"); case "in_progress": return L("In progress", "进行中"); case "delayed": return L("Delayed", "延误"); case "completed": return L("Completed", "已完成"); default: return st; }
    }
    private void taskDialog(JsonObject t) {
        long id = num(t, "id");
        LinearLayout f = Ui.column(this);
        f.addView(Ui.text(this, str(t, "title"), 15, Ui.TEXT, true));
        f.addView(Ui.label(this, L("Labour hours (when completing)", "工时（完成时填写）")));
        EditText hours = Ui.edit(this, L("e.g. 2.5", "如 2.5"), true); f.addView(hours);
        f.addView(Ui.label(this, L("Notes", "备注")));
        EditText notes = Ui.edit(this, "", false); notes.setText(str(t, "notes")); f.addView(notes);
        AlertDialog.Builder d = new AlertDialog.Builder(this).setTitle(str(t, "task_no")).setView(f).setNeutralButton(L("Close", "关闭"), null);
        if (!"in_progress".equals(str(t, "status"))) d.setNegativeButton(L("Start", "开始"), (x, w) -> queueTask(id, t, "in_progress", hours, notes));
        d.setPositiveButton(L("Complete", "完成"), (x, w) -> queueTask(id, t, "completed", hours, notes));
        d.show();
    }
    private void queueTask(long id, JsonObject t, String status, EditText hours, EditText notes) {
        JsonObject ch = new JsonObject();
        ch.addProperty("status", status);
        String h = hours.getText().toString().trim();
        if ("completed".equals(status) && !h.isEmpty()) { try { ch.addProperty("labor_hours", Double.parseDouble(h)); } catch (NumberFormatException e) { /* left out */ } }
        String n = notes.getText().toString().trim();
        if (!n.equals(str(t, "notes"))) ch.addProperty("notes", n);
        app.engine.queueUpdate("operation_tasks", id, "/operation-tasks/" + id, ch, str(t, "task_no") + " → " + statusText(status));
        queued(str(t, "task_no"));
    }

    // ---------- Scouting
    private void scouting(LinearLayout col) {
        col.addView(Ui.title(this, L("Scouting record", "巡查记录")));
        LinearLayout c = Ui.card(this);
        List<Ui.Item> ghs = greenhouses();
        c.addView(Ui.label(this, L("Greenhouse", "温室")));
        Spinner gh = Ui.spinner(this, ghs); c.addView(gh);
        c.addView(Ui.label(this, L("Pest or disease", "病虫害")));
        List<Ui.Item> pests = new ArrayList<>(); List<String> codes = new ArrayList<>();
        for (JsonObject p : app.store.all("pests")) { if (num(p, "is_active") == 0) continue; pests.add(new Ui.Item(pests.size(), App.zh() && !str(p, "name_zh").isEmpty() ? str(p, "name_zh") : str(p, "name_en"))); codes.add(str(p, "code")); }
        Spinner pest = Ui.spinner(this, pests); c.addView(pest);
        c.addView(Ui.label(this, L("Severity (0 none – 4 severe)", "严重程度（0 无 – 4 严重）")));
        List<Ui.Item> sev = new ArrayList<>(); for (int i = 0; i <= 4; i++) sev.add(new Ui.Item(i, String.valueOf(i)));
        Spinner severity = Ui.spinner(this, sev); severity.setSelection(1); c.addView(severity);
        c.addView(Ui.label(this, L("Plants affected (%)", "受害株率 (%)")));
        EditText inc = Ui.edit(this, "0–100", true); c.addView(inc);
        c.addView(Ui.label(this, L("Trap count", "诱捕数量")));
        EditText trap = Ui.edit(this, "", true); c.addView(trap);
        c.addView(Ui.label(this, L("Notes", "备注")));
        EditText notes = Ui.edit(this, "", false); c.addView(notes);
        c.addView(Ui.button(this, L("Save scouting record", "保存巡查记录"), true, v -> {
            if (ghs.isEmpty() || pests.isEmpty()) return;
            JsonObject b = new JsonObject();
            b.addProperty("greenhouse_id", Ui.selectedId(gh));
            b.addProperty("observed_on", Ui.today());
            b.addProperty("pest_code", codes.get((int) Ui.selectedId(pest)));
            b.addProperty("severity", Ui.selectedId(severity));
            Double i = Ui.parse(inc); if (i != null) b.addProperty("incidence_pct", i);
            Double tc = Ui.parse(trap); if (tc != null) b.addProperty("trap_count", (int) Math.round(tc));
            String n = notes.getText().toString().trim(); if (!n.isEmpty()) b.addProperty("notes", n);
            app.engine.queueInsert("/scouting-records", b, L("Scouting ", "巡查 ") + ghCode(Ui.selectedId(gh)) + " · " + pest.getSelectedItem());
            queued(L("Scouting record", "巡查记录"));
            render();
        }));
        col.addView(c);
        List<JsonObject> recent = app.store.all("scouting_records");
        Collections.sort(recent, (a, b) -> str(b, "observed_on").compareTo(str(a, "observed_on")));
        if (!recent.isEmpty()) col.addView(Ui.label(this, L("Recent records", "最近记录")));
        for (int k = 0; k < Math.min(8, recent.size()); k++) {
            JsonObject r = recent.get(k);
            col.addView(Ui.text(this, str(r, "observed_on") + " · " + ghCode(num(r, "greenhouse_id")) + " · " + str(r, "pest_code") + " · " + L("severity ", "等级 ") + str(r, "severity"), 13, Ui.TEXT, false));
        }
    }

    // ---------- Harvest
    private void harvest(LinearLayout col) {
        col.addView(Ui.title(this, L("Record harvest", "登记采收")));
        LinearLayout c = Ui.card(this);
        List<Ui.Item> batches = activeBatches(-1);
        c.addView(Ui.label(this, L("Batch", "批次")));
        Spinner batch = Ui.spinner(this, batches); c.addView(batch);
        TextView phi = Ui.text(this, "", 13, Ui.BAD, true); c.addView(phi);
        batch.setOnItemSelectedListener(new android.widget.AdapterView.OnItemSelectedListener() {
            public void onItemSelected(android.widget.AdapterView<?> a, View v, int pos, long id) { phi.setText(phiWarning(Ui.selectedId(batch))); }
            public void onNothingSelected(android.widget.AdapterView<?> a) { }
        });
        c.addView(Ui.label(this, L("Quantity (kg)", "数量 (kg)")));
        EditText kg = Ui.edit(this, "", true); c.addView(kg);
        c.addView(Ui.label(this, L("Grade", "等级")));
        List<Ui.Item> grades = new ArrayList<>(); String[] g = { "A", "B", "C", "Rejected" };
        for (int i = 0; i < g.length; i++) grades.add(new Ui.Item(i, g[i]));
        Spinner grade = Ui.spinner(this, grades); c.addView(grade);
        CheckBox fin = new CheckBox(this); fin.setText(L("Last harvest of this batch", "该批次最后一次采收")); c.addView(fin);
        c.addView(Ui.label(this, L("Notes", "备注")));
        EditText notes = Ui.edit(this, "", false); c.addView(notes);
        c.addView(Ui.button(this, L("Save harvest", "保存采收"), true, v -> {
            Double q = Ui.parse(kg);
            if (batches.isEmpty() || q == null || q < 0) { kg.setError(L("Enter the quantity", "请输入数量")); return; }
            JsonObject b = new JsonObject();
            b.addProperty("batch_id", Ui.selectedId(batch));
            b.addProperty("harvested_on", Ui.today()); // the day it happened, not the day it is synced
            b.addProperty("quantity_kg", q);
            b.addProperty("grade", g[(int) Ui.selectedId(grade)]);
            if (fin.isChecked()) b.addProperty("final", true);
            String n = notes.getText().toString().trim(); if (!n.isEmpty()) b.addProperty("notes", n);
            app.engine.queueInsert("/harvest/records", b, L("Harvest ", "采收 ") + q + " kg · " + batch.getSelectedItem());
            queued(L("Harvest", "采收"));
            render();
        }));
        col.addView(c);
        col.addView(Ui.text(this, L("The server checks pre-harvest intervals and batch status when the record arrives; a refused record shows its reason on the Sync tab.", "记录到达服务器时会检查安全间隔期与批次状态；被拒绝的记录会在“同步”页显示原因。"), 12, Ui.DIM, false));
    }
    /** Local hint from the copied pesticide treatments; the server makes the binding check. */
    private String phiWarning(long batchId) {
        JsonObject b = app.store.get("batches", batchId);
        if (b == null) return "";
        String today = Ui.today(), until = "";
        for (JsonObject t : app.store.all("pest_treatments")) {
            if ("cancelled".equals(str(t, "status"))) continue;
            boolean hits = num(t, "batch_id") == batchId || (num(t, "batch_id") < 0 && num(t, "greenhouse_id") == num(b, "greenhouse_id"));
            String p = str(t, "phi_until"); if (p.length() >= 10) p = p.substring(0, 10);
            if (hits && !p.isEmpty() && p.compareTo(today) > 0 && p.compareTo(until) > 0) until = p;
        }
        return until.isEmpty() ? "" : L("⚠ Pre-harvest interval until " + until + ": the server will refuse this harvest.", "⚠ 安全间隔期至 " + until + "：服务器将拒绝此采收。");
    }

    // ---------- Sync
    private void sync(LinearLayout col) {
        col.addView(Ui.title(this, L("Sync", "同步")));
        LinearLayout c = Ui.card(this);
        c.addView(Ui.text(this, app.prefs.getString("display_name", "") + " (" + app.prefs.getString("username", "") + ")", 15, Ui.TEXT, true));
        c.addView(Ui.text(this, app.api == null ? "" : app.api.base() + (app.api.base().startsWith("https://") ? L("  · encrypted, server CA pinned", "  · 已加密，服务器 CA 已固定") : L("  · NOT encrypted (http)", "  · 未加密 (http)")), 12, app.api != null && app.api.base().startsWith("https://") ? Ui.GREEN : Ui.WARN, false));
        c.addView(Ui.text(this, L("Device ", "设备 ") + app.deviceName() + " · " + app.deviceUid().substring(0, 16) + "…", 12, Ui.DIM, false));
        c.addView(Ui.text(this, L("Data version ", "数据版本 ") + (app.engine.cursor() == null ? "—" : app.engine.cursor()) + " · " + L("last sync ", "上次同步 ") + Ui.time(app.engine.lastOk()), 12, Ui.DIM, false));
        StringBuilder counts = new StringBuilder();
        for (String t : new String[] { "operation_tasks", "batches", "greenhouses", "pests", "scouting_records", "pest_treatments" }) counts.append(t).append(' ').append(app.store.count(t)).append("   ");
        c.addView(Ui.text(this, counts.toString(), 11, Ui.DIM, false));
        LinearLayout row = new LinearLayout(this); row.setOrientation(LinearLayout.HORIZONTAL);
        row.addView(Ui.button(this, app.syncing ? L("Syncing…", "同步中…") : L("Sync now", "立即同步"), true, v -> app.syncNow()));
        row.addView(Ui.button(this, L("Reload all data", "重新下载数据"), false, v -> new AlertDialog.Builder(this).setMessage(L("Download a fresh copy of all data? Changes waiting to send are kept.", "重新下载全部数据？待上传的修改会保留。"))
            .setPositiveButton(L("Reload", "重新下载"), (d, w) -> { app.engine.reset(); app.syncNow(); }).setNegativeButton(L("Cancel", "取消"), null).show()));
        row.addView(Ui.button(this, L("Sign out", "退出"), false, v -> { app.prefs.edit().remove("token").apply(); try { app.rebuildClient(); } catch (Exception e) { /* ignore */ } startActivity(new Intent(this, ConnectActivity.class)); finish(); }));
        c.addView(row);
        col.addView(c);
        col.addView(Ui.label(this, L("Changes made on this phone", "本机所做的修改")));
        List<OutboxOp> ops = app.store.ops();
        Collections.reverse(ops);
        if (ops.isEmpty()) col.addView(Ui.text(this, L("None yet.", "暂无。"), 13, Ui.DIM, false));
        for (OutboxOp o : ops) {
            LinearLayout oc = Ui.card(this);
            LinearLayout h = new LinearLayout(this); h.setOrientation(LinearLayout.HORIZONTAL); h.setGravity(Gravity.CENTER_VERTICAL);
            h.addView(Ui.text(this, o.label == null ? o.method + " " + o.path : o.label, 14, Ui.TEXT, true), new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
            int color = OutboxOp.APPLIED.equals(o.status) ? Ui.GREEN : OutboxOp.PENDING.equals(o.status) ? Ui.WARN : Ui.BAD;
            String st = OutboxOp.APPLIED.equals(o.status) ? L("Sent", "已上传") : OutboxOp.PENDING.equals(o.status) ? L("Waiting", "待上传") : OutboxOp.CONFLICT.equals(o.status) ? L("For review", "待审核") : L("Refused", "被拒绝");
            h.addView(Ui.pill(this, st, color));
            oc.addView(h);
            oc.addView(Ui.text(this, Ui.time(o.createdAt), 12, Ui.DIM, false));
            if (OutboxOp.CONFLICT.equals(o.status)) oc.addView(Ui.text(this, L("Someone changed this record on the server meanwhile. An administrator decides which version to keep.", "此期间服务器上的记录已被他人修改，由管理员决定保留哪个版本。"), 12, Ui.WARN, false));
            else if (o.message != null) oc.addView(Ui.text(this, o.message, 12, Ui.BAD, false));
            if (!OutboxOp.APPLIED.equals(o.status)) oc.setOnLongClickListener(v -> { new AlertDialog.Builder(this).setMessage(L("Discard this change? It will not be sent.", "丢弃此修改？它将不会上传。"))
                .setPositiveButton(L("Discard", "丢弃"), (d, w) -> { app.store.deleteOp(o.clientUid); render(); }).setNegativeButton(L("Keep", "保留"), null).show(); return true; });
            col.addView(oc);
        }
        if (!ops.isEmpty()) col.addView(Ui.text(this, L("Long-press a change that is waiting or refused to discard it.", "长按待上传或被拒绝的修改可将其丢弃。"), 12, Ui.DIM, false));
    }
}
