package com.greenhouse.iims.field.core;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;

import java.io.IOException;
import java.net.URLEncoder;
import java.util.ArrayList;
import java.util.List;

/**
 * Client side of the server's sync protocol v1 (server/src/routes/sync.js):
 * push the outbox first, then pull (or take a snapshot when there is no cursor or the server answers 410).
 * The engine only changes the local store; it never sends equipment commands (the server would refuse them).
 */
public final class SyncEngine {
    public static final int PROTOCOL = 1;
    static final String K_CURSOR = "sync.cursor", K_TABLES = "sync.tables", K_REGISTERED = "sync.registered", K_LAST = "sync.last_ok";
    private static final int PUSH_BATCH = 50, PAGE = 500;

    private final Store store;
    private final Transport api;

    public SyncEngine(Store store, Transport api) { this.store = store; this.api = api; }

    public static final class Result {
        public int pushed, applied, rejected, conflicts, pulled, snapshotRows;
        public boolean resnapshot;
        public long cursor;
        @Override public String toString() {
            return "pushed " + pushed + " (applied " + applied + ", rejected " + rejected + ", conflicts " + conflicts + "), pulled " + pulled + (snapshotRows > 0 ? ", snapshot rows " + snapshotRows : "") + ", at version " + cursor;
        }
    }

    /** Registers the device (once, or again after a sign-in). */
    public void register(String deviceUid, String name, String appVersion) throws IOException, ApiException {
        JsonObject b = new JsonObject();
        b.addProperty("device_uid", deviceUid);
        b.addProperty("name", name);
        b.addProperty("platform", "android");
        b.addProperty("app_version", appVersion);
        Transport.Response r = api.request("POST", "/sync/devices", b);
        if (!r.ok()) throw new ApiException(r.status, r.message());
        JsonObject o = r.body.getAsJsonObject();
        if (o.get("protocol").getAsInt() != PROTOCOL) throw new ApiException(400, "Server sync protocol " + o.get("protocol") + " is not supported by this app version");
        store.setMeta(K_TABLES, o.get("tables").toString());
        store.setMeta(K_REGISTERED, "1");
    }

    public Result sync() throws IOException, ApiException {
        Result res = new Result();
        push(res);
        pull(res);
        store.setMeta(K_LAST, String.valueOf(System.currentTimeMillis()));
        return res;
    }

    // ---------- push

    void push(Result res) throws IOException, ApiException {
        List<OutboxOp> pending = new ArrayList<>();
        for (OutboxOp o : store.ops()) if (OutboxOp.PENDING.equals(o.status)) pending.add(o);
        for (int i = 0; i < pending.size(); i += PUSH_BATCH) {
            List<OutboxOp> part = pending.subList(i, Math.min(pending.size(), i + PUSH_BATCH));
            JsonArray ops = new JsonArray();
            for (OutboxOp o : part) ops.add(o.toPush());
            JsonObject body = new JsonObject();
            body.add("ops", ops);
            Transport.Response r = api.request("POST", "/sync/push", body);
            if (!r.ok()) throw new ApiException(r.status, r.message());
            JsonArray results = r.body.getAsJsonObject().getAsJsonArray("results");
            for (JsonElement e : results) {
                JsonObject x = e.getAsJsonObject();
                String uid = x.has("client_uid") && !x.get("client_uid").isJsonNull() ? x.get("client_uid").getAsString() : null;
                OutboxOp op = find(part, uid);
                if (op == null) continue;
                String outcome = x.get("outcome").getAsString();
                res.pushed++;
                if ("applied".equals(outcome)) { op.status = OutboxOp.APPLIED; op.message = null; res.applied++; }
                else if ("conflict".equals(outcome)) { op.status = OutboxOp.CONFLICT; op.message = msg(x); res.conflicts++; }
                else { op.status = OutboxOp.REJECTED; op.message = msg(x); res.rejected++; }
                store.updateOp(op);
            }
        }
    }
    private static OutboxOp find(List<OutboxOp> l, String uid) { for (OutboxOp o : l) if (o.clientUid.equals(uid)) return o; return null; }
    private static String msg(JsonObject x) {
        JsonElement b = x.get("body");
        if (b != null && b.isJsonObject() && b.getAsJsonObject().has("message")) return b.getAsJsonObject().get("message").getAsString();
        return "HTTP " + (x.has("http_status") ? x.get("http_status").getAsInt() : 0);
    }

    // ---------- pull and snapshot

    void pull(Result res) throws IOException, ApiException {
        String c = store.meta(K_CURSOR);
        if (c == null) { snapshot(res); c = store.meta(K_CURSOR); }
        long since = Long.parseLong(c);
        while (true) {
            Transport.Response r = api.request("GET", "/sync/pull?since=" + since + "&limit=" + PAGE, null);
            if (r.status == 410) {
                // log pruned or server restored from a backup: start again from a snapshot (the outbox is kept)
                if (res.resnapshot) throw new ApiException(410, r.message());
                res.resnapshot = true;
                snapshot(res);
                since = Long.parseLong(store.meta(K_CURSOR));
                continue;
            }
            if (!r.ok()) throw new ApiException(r.status, r.message());
            final JsonObject o = r.body.getAsJsonObject();
            final JsonArray changes = o.getAsJsonArray("changes");
            final long next = o.get("next").getAsLong();
            store.inTransaction(() -> {
                for (JsonElement e : changes) {
                    JsonObject ch = e.getAsJsonObject();
                    String t = ch.get("table").getAsString();
                    long id = ch.get("id").getAsLong();
                    if ("delete".equals(ch.get("op").getAsString())) store.delete(t, id);
                    else store.upsert(t, id, ch.getAsJsonObject("row"), ch.get("seq").getAsLong());
                }
                store.setMeta(K_CURSOR, String.valueOf(next));
            });
            res.pulled += changes.size();
            since = next;
            if (!o.get("has_more").getAsBoolean()) break;
        }
        res.cursor = since;
    }

    /** Full copy of every table the user may read. The cursor is the lowest version seen at the start of any page. */
    void snapshot(Result res) throws IOException, ApiException {
        List<String> tables = tables();
        store.inTransaction(store::clearRows);
        long cursor = Long.MAX_VALUE;
        for (String t : tables) {
            long after = 0;
            while (true) {
                Transport.Response r = api.request("GET", "/sync/snapshot?table=" + URLEncoder.encode(t, "UTF-8") + "&after_id=" + after + "&limit=" + PAGE, null);
                if (r.status == 403) break; // permission removed since registration: skip the table
                if (!r.ok()) throw new ApiException(r.status, r.message());
                final JsonObject o = r.body.getAsJsonObject();
                final long seq = o.get("seq").getAsLong();
                cursor = Math.min(cursor, seq);
                final JsonArray rows = o.getAsJsonArray("rows");
                store.inTransaction(() -> {
                    for (JsonElement e : rows) { JsonObject row = e.getAsJsonObject(); store.upsert(t, row.get("id").getAsLong(), row, seq); }
                });
                res.snapshotRows += rows.size();
                after = o.get("next_after_id").getAsLong();
                if (o.get("done").getAsBoolean()) break;
            }
        }
        store.setMeta(K_CURSOR, String.valueOf(cursor == Long.MAX_VALUE ? 0 : cursor));
    }

    List<String> tables() {
        List<String> out = new ArrayList<>();
        String j = store.meta(K_TABLES);
        if (j == null) return out;
        for (JsonElement e : new com.google.gson.JsonParser().parse(j).getAsJsonArray()) out.add(e.getAsString());
        return out;
    }

    // ---------- local changes

    /** Queues an update and applies it to the local copy at once (the server version replaces it on the next pull). */
    public OutboxOp queueUpdate(String table, long id, String path, JsonObject changes, String label) {
        long base = store.seqOf(table, id);
        OutboxOp op = OutboxOp.create("PUT", path, changes, Math.max(0, base), label);
        store.inTransaction(() -> {
            store.addOp(op);
            JsonObject row = store.get(table, id);
            if (row != null) { for (java.util.Map.Entry<String, JsonElement> e : changes.entrySet()) row.add(e.getKey(), e.getValue()); store.upsert(table, id, row, base); }
        });
        return op;
    }
    /** Queues a new record (it appears in the tables after the server has accepted it and the next pull). */
    public OutboxOp queueInsert(String path, JsonObject body, String label) {
        OutboxOp op = OutboxOp.create("POST", path, body, -1, label);
        store.addOp(op);
        return op;
    }
    public int pendingCount() { int n = 0; for (OutboxOp o : store.ops()) if (OutboxOp.PENDING.equals(o.status)) n++; return n; }
    public String cursor() { return store.meta(K_CURSOR); }
    public long lastOk() { String s = store.meta(K_LAST); return s == null ? 0 : Long.parseLong(s); }
    /** Forgets the local copy; the next sync takes a new snapshot. */
    public void reset() { store.inTransaction(() -> { store.clearRows(); store.setMeta(K_CURSOR, null); }); }
}
