package com.greenhouse.iims.field.core;

import com.google.gson.JsonObject;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;

/** In-memory Store (PC tests). Not thread-safe. */
public final class MemoryStore implements Store {
    private final Map<String, String> meta = new HashMap<>();
    private final Map<String, TreeMap<Long, JsonObject>> rows = new HashMap<>();
    private final Map<String, Long> seqs = new HashMap<>();
    private final LinkedHashMap<String, OutboxOp> ops = new LinkedHashMap<>();

    private static JsonObject copy(JsonObject o) { return new com.google.gson.JsonParser().parse(o.toString()).getAsJsonObject(); }

    public String meta(String k) { return meta.get(k); }
    public void setMeta(String k, String v) { if (v == null) meta.remove(k); else meta.put(k, v); }
    public void upsert(String t, long id, JsonObject row, long seq) { rows.computeIfAbsent(t, x -> new TreeMap<>()).put(id, copy(row)); seqs.put(t + ":" + id, seq); }
    public void delete(String t, long id) { TreeMap<Long, JsonObject> m = rows.get(t); if (m != null) m.remove(id); seqs.remove(t + ":" + id); }
    public JsonObject get(String t, long id) { TreeMap<Long, JsonObject> m = rows.get(t); JsonObject r = m == null ? null : m.get(id); return r == null ? null : copy(r); }
    public long seqOf(String t, long id) { Long s = seqs.get(t + ":" + id); return s == null ? 0 : s; }
    public List<JsonObject> all(String t) { List<JsonObject> out = new ArrayList<>(); TreeMap<Long, JsonObject> m = rows.get(t); if (m != null) for (JsonObject r : m.values()) out.add(copy(r)); return out; }
    public int count(String t) { TreeMap<Long, JsonObject> m = rows.get(t); return m == null ? 0 : m.size(); }
    public void clearRows() { rows.clear(); seqs.clear(); }
    public void addOp(OutboxOp op) { ops.put(op.clientUid, op); }
    public void updateOp(OutboxOp op) { ops.put(op.clientUid, op); }
    public void deleteOp(String uid) { ops.remove(uid); }
    public List<OutboxOp> ops() { return new ArrayList<>(ops.values()); }
    public void inTransaction(Runnable work) { work.run(); }
}
