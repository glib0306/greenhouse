package com.greenhouse.iims.field.core;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;

import org.junit.Before;
import org.junit.Test;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

/** SyncEngine against an in-memory server that follows protocol v1 (server/src/routes/sync.js). */
public class SyncEngineTest {

    /** Minimal protocol v1 server: one table "tasks", a change log, push with conflicts and an inbox. */
    static final class FakeServer implements Transport {
        final TreeMap<Long, JsonObject> tasks = new TreeMap<>();
        final List<long[]> log = new ArrayList<>(); // {seq, id, deleted, byDevice}
        final Map<String, JsonObject> inbox = new HashMap<>();
        final Set<String> seenPaths = new HashSet<>();
        long seq = 0, prunedUpto = 0, maxId = 0; // ids are never reused, like AUTO_INCREMENT
        boolean offline;

        void serverChange(long id, String notes) { maxId = Math.max(maxId, id); JsonObject t = new JsonObject(); t.addProperty("id", id); t.addProperty("notes", notes); tasks.put(id, t); log.add(new long[] { ++seq, id, 0, 0 }); }
        void serverDelete(long id) { tasks.remove(id); log.add(new long[] { ++seq, id, 1, 0 }); }

        public Response request(String method, String path, JsonElement body) throws java.io.IOException {
            if (offline) throw new java.io.IOException("offline");
            seenPaths.add(method + " " + path.replaceAll("\\?.*", ""));
            if (path.equals("/sync/devices")) { JsonObject o = new JsonObject(); o.addProperty("protocol", 1); JsonArray t = new JsonArray(); t.add(new com.google.gson.JsonPrimitive("tasks")); o.add("tables", t); return new Response(201, o); }
            Map<String, String> q = query(path);
            if (path.startsWith("/sync/snapshot")) {
                long after = Long.parseLong(q.get("after_id")); int limit = 2; // small pages to exercise paging
                JsonObject o = new JsonObject(); o.addProperty("seq", seq); JsonArray rows = new JsonArray();
                for (JsonObject t : tasks.tailMap(after, false).values()) { if (rows.size() == limit) break; rows.add(t); }
                o.add("rows", rows); o.addProperty("next_after_id", rows.size() > 0 ? rows.get(rows.size() - 1).getAsJsonObject().get("id").getAsLong() : after); o.addProperty("done", rows.size() < limit);
                return new Response(200, o);
            }
            if (path.startsWith("/sync/pull")) {
                long since = Long.parseLong(q.get("since"));
                if (since < prunedUpto || since > seq) { JsonObject e = new JsonObject(); e.addProperty("message", "resnapshot"); return new Response(410, e); }
                Map<Long, long[]> latest = new java.util.LinkedHashMap<>();
                for (long[] c : log) if (c[0] > since) { latest.remove(c[1]); latest.put(c[1], c); }
                JsonArray ch = new JsonArray(); long next = since;
                for (long[] c : latest.values()) { JsonObject x = new JsonObject(); x.addProperty("seq", c[0]); x.addProperty("table", "tasks"); x.addProperty("id", c[1]);
                    JsonObject row = tasks.get(c[1]); if (row == null) x.addProperty("op", "delete"); else { x.addProperty("op", "upsert"); x.add("row", row); } ch.add(x); next = Math.max(next, c[0]); }
                JsonObject o = new JsonObject(); o.add("changes", ch); o.addProperty("next", next); o.addProperty("has_more", false); o.addProperty("seq", seq);
                return new Response(200, o);
            }
            if (path.equals("/sync/push")) {
                JsonArray res = new JsonArray();
                for (JsonElement e : body.getAsJsonObject().getAsJsonArray("ops")) {
                    JsonObject op = e.getAsJsonObject(); String uid = op.get("client_uid").getAsString();
                    if (inbox.containsKey(uid)) { JsonObject r = inbox.get(uid); r.addProperty("replayed", true); res.add(r); continue; }
                    JsonObject r = new JsonObject(); r.addProperty("client_uid", uid);
                    String p = op.get("path").getAsString();
                    if (op.get("method").getAsString().equals("PUT")) {
                        long id = Long.parseLong(p.substring(p.lastIndexOf('/') + 1)); long base = op.get("base_seq").getAsLong();
                        boolean later = false; for (long[] c : log) if (c[1] == id && c[0] > base && c[3] == 0) later = true;
                        if (later) { r.addProperty("outcome", "conflict"); JsonObject b = new JsonObject(); b.addProperty("message", "changed on the server"); r.add("body", b); }
                        else { JsonObject t = tasks.get(id); for (Map.Entry<String, JsonElement> f : op.getAsJsonObject("body").entrySet()) t.add(f.getKey(), f.getValue()); log.add(new long[] { ++seq, id, 0, 1 }); r.addProperty("outcome", "applied"); }
                    } else if (p.equals("/forbidden")) { r.addProperty("outcome", "rejected"); JsonObject b = new JsonObject(); b.addProperty("message", "Not a pushable operation"); r.add("body", b); }
                    else { long id = ++maxId; JsonObject t = op.getAsJsonObject("body"); t.addProperty("id", id); tasks.put(id, t); log.add(new long[] { ++seq, id, 0, 1 }); r.addProperty("outcome", "applied"); }
                    inbox.put(uid, r); res.add(r);
                }
                JsonObject o = new JsonObject(); o.add("results", res); return new Response(200, o);
            }
            return new Response(404, null);
        }
        static Map<String, String> query(String path) {
            Map<String, String> m = new HashMap<>(); int i = path.indexOf('?'); if (i < 0) return m;
            for (String kv : path.substring(i + 1).split("&")) { String[] p = kv.split("=", 2); m.put(p[0], p.length > 1 ? p[1] : ""); }
            return m;
        }
    }

    FakeServer srv; MemoryStore store; SyncEngine eng;

    @Before public void setUp() throws Exception {
        srv = new FakeServer(); store = new MemoryStore(); eng = new SyncEngine(store, srv);
        for (long i = 1; i <= 5; i++) srv.serverChange(i, "task " + i);
        eng.register("test-device-0001", "Test phone", "1.0.0");
    }
    static JsonObject obj(String k, String v) { JsonObject o = new JsonObject(); o.addProperty(k, v); return o; }

    @Test public void firstSyncTakesPagedSnapshot() throws Exception {
        SyncEngine.Result r = eng.sync();
        assertEquals(5, store.count("tasks"));
        assertEquals(5, r.snapshotRows);
        assertEquals("5", eng.cursor());
    }

    @Test public void pullAppliesUpsertsAndDeletes() throws Exception {
        eng.sync();
        srv.serverChange(2, "changed on server");
        srv.serverDelete(4);
        srv.serverChange(6, "new on server");
        SyncEngine.Result r = eng.sync();
        assertEquals(3, r.pulled);
        assertEquals("changed on server", store.get("tasks", 2).get("notes").getAsString());
        assertNull(store.get("tasks", 4));
        assertNotNull(store.get("tasks", 6));
        assertEquals(srv.seq, Long.parseLong(eng.cursor()));
    }

    @Test public void offlineUpdateIsAppliedLocallyThenOnServer() throws Exception {
        eng.sync();
        srv.offline = true;
        eng.queueUpdate("tasks", 3, "/operation-tasks/3", obj("notes", "done in the field"), "task 3");
        assertEquals("done in the field", store.get("tasks", 3).get("notes").getAsString()); // visible at once
        try { eng.sync(); } catch (java.io.IOException expected) { /* no network */ }
        assertEquals(1, eng.pendingCount());
        srv.offline = false;
        SyncEngine.Result r = eng.sync();
        assertEquals(1, r.applied);
        assertEquals(0, eng.pendingCount());
        assertEquals("done in the field", srv.tasks.get(3L).get("notes").getAsString());
    }

    @Test public void staleUpdateBecomesConflict() throws Exception {
        eng.sync();
        eng.queueUpdate("tasks", 1, "/operation-tasks/1", obj("notes", "device"), "task 1");
        srv.serverChange(1, "server");
        SyncEngine.Result r = eng.sync();
        assertEquals(1, r.conflicts);
        assertEquals(OutboxOp.CONFLICT, store.ops().get(0).status);
        assertEquals("server", store.get("tasks", 1).get("notes").getAsString()); // server version kept locally
    }

    @Test public void insertQueuedOfflineArrivesOnceWithRetries() throws Exception {
        eng.sync();
        OutboxOp op = eng.queueInsert("/scouting-records", obj("notes", "aphids"), "scouting");
        eng.sync();
        OutboxOp again = store.ops().get(0);
        again.status = OutboxOp.PENDING; store.updateOp(again); // e.g. the answer was lost and the app retries
        eng.sync();
        assertEquals(6, srv.tasks.size());
        assertEquals(OutboxOp.APPLIED, store.ops().get(0).status);
        assertEquals(op.clientUid, store.ops().get(0).clientUid);
    }

    @Test public void rejectedOperationKeepsServerMessage() throws Exception {
        eng.sync();
        eng.queueInsert("/forbidden", obj("x", "y"), "x");
        SyncEngine.Result r = eng.sync();
        assertEquals(1, r.rejected);
        assertEquals("Not a pushable operation", store.ops().get(0).message);
    }

    @Test public void prunedLogForcesNewSnapshotAndKeepsOutbox() throws Exception {
        eng.sync();
        srv.offline = true;
        eng.queueInsert("/scouting-records", obj("notes", "late"), "late");
        srv.offline = false;
        srv.serverDelete(5); srv.prunedUpto = srv.seq + 0; srv.serverChange(2, "after prune"); srv.prunedUpto = srv.seq;
        store.setMeta(SyncEngine.K_CURSOR, "1"); // device was away long
        SyncEngine.Result r = eng.sync();
        assertTrue(r.resnapshot);
        assertNull(store.get("tasks", 5));
        assertEquals("after prune", store.get("tasks", 2).get("notes").getAsString());
        assertEquals(OutboxOp.APPLIED, store.ops().get(0).status);
    }

    @Test public void restoredServerForcesNewSnapshot() throws Exception {
        eng.sync();
        store.setMeta(SyncEngine.K_CURSOR, String.valueOf(srv.seq + 100)); // cursor ahead of the server
        assertTrue(eng.sync().resnapshot);
    }

    @Test public void neverSendsAnythingButSyncCalls() throws Exception {
        eng.sync();
        eng.queueUpdate("tasks", 2, "/operation-tasks/2", obj("notes", "x"), "x");
        eng.sync();
        for (String p : srv.seenPaths) assertTrue(p, p.contains("/sync/"));
    }
}
