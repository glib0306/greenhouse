package com.greenhouse.iims.field.core;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;

import org.junit.Assume;
import org.junit.Before;
import org.junit.Test;

import java.security.cert.X509Certificate;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

/**
 * The app's own HTTP, certificate and sync code against a real Greenhouse IIMS server.
 * Skipped unless started with: gradle test -Pghn.url=https://127.0.0.1:48703 -Pghn.user=admin -Pghn.password=...
 */
public class LiveServerTest {
    String url, user, password;

    @Before public void need() {
        url = System.getProperty("ghn.url"); user = System.getProperty("ghn.user", "admin"); password = System.getProperty("ghn.password");
        Assume.assumeTrue("set -Pghn.url and -Pghn.password to run against a server", url != null && password != null);
    }

    ApiClient signedIn(String caPem) throws Exception {
        ApiClient api = new ApiClient(url, caPem);
        JsonObject b = new JsonObject(); b.addProperty("username", user); b.addProperty("password", password);
        Transport.Response r = api.request("POST", "/auth/login", b);
        assertEquals(r.message(), 200, r.status);
        api.setToken(r.body.getAsJsonObject().get("token").getAsString());
        return api;
    }

    @Test public void caIsPinnedAndOtherCertificatesRefused() throws Exception {
        Assume.assumeTrue(url.startsWith("https://"));
        String pem = ApiClient.fetchCaUnverified(url);
        X509Certificate ca = ApiClient.parsePem(pem);
        assertTrue(ApiClient.fingerprint(ca).matches("([0-9A-F]{2}:){31}[0-9A-F]{2}"));
        assertEquals(200, new ApiClient(url, pem).request("GET", "/health", null).status);
        // a different, real CA (the first one in the JDK trust store) must not be accepted for this server
        java.security.KeyStore ks = java.security.KeyStore.getInstance(java.security.KeyStore.getDefaultType());
        try (java.io.FileInputStream in = new java.io.FileInputStream(System.getProperty("java.home") + "/lib/security/cacerts")) { ks.load(in, "changeit".toCharArray()); }
        X509Certificate foreign = (X509Certificate) ks.getCertificate(ks.aliases().nextElement());
        String other = "-----BEGIN CERTIFICATE-----\n" + java.util.Base64.getMimeEncoder(64, new byte[] { 10 }).encodeToString(foreign.getEncoded()) + "\n-----END CERTIFICATE-----\n";
        try { new ApiClient(url, other).request("GET", "/health", null); fail("connection with a foreign CA must fail"); }
        catch (javax.net.ssl.SSLException expected) { /* refused */ }
    }

    @Test public void fullSyncRoundTrip() throws Exception {
        String pem = url.startsWith("https://") ? ApiClient.fetchCaUnverified(url) : null;
        ApiClient api = signedIn(pem);
        String uid = "live-test-" + System.currentTimeMillis();
        api.setDeviceId(uid);
        MemoryStore store = new MemoryStore();
        SyncEngine eng = new SyncEngine(store, api);
        eng.register(uid, "JVM live test", "test");
        SyncEngine.Result r1 = eng.sync();
        assertTrue("snapshot rows", r1.snapshotRows > 0);
        assertTrue(store.count("operation_tasks") > 0);
        for (JsonObject e : store.all("employees")) assertTrue("pay rate must not reach the device", !e.has("hourly_rate"));

        JsonObject task = store.all("operation_tasks").get(0);
        long id = task.get("id").getAsLong();
        String note = "live test " + uid;
        JsonObject ch = new JsonObject(); ch.addProperty("notes", note);
        eng.queueUpdate("operation_tasks", id, "/operation-tasks/" + id, ch, "live");
        JsonObject batch = store.all("batches").get(0);
        JsonObject ev = new JsonObject(); ev.addProperty("stage", "quality"); ev.addProperty("description", "Checked by " + uid);
        eng.queueInsert("/batches/" + batch.get("id").getAsLong() + "/events", ev, "event");
        SyncEngine.Result r2 = eng.sync();
        assertEquals(r2.toString(), 2, r2.applied);
        assertEquals(note, store.get("operation_tasks", id).get("notes").getAsString());
        Transport.Response t = api.request("GET", "/operation-tasks/" + id, null);
        assertEquals(note, t.body.getAsJsonObject().get("notes").getAsString());
        boolean found = false;
        for (JsonObject e : store.all("batch_events")) if (("Checked by " + uid).equals(e.get("description").getAsString())) found = true;
        assertTrue("inserted batch event pulled back", found);

        // someone changes the task on the server; an update based on the old version becomes a conflict
        JsonObject srv = new JsonObject(); srv.addProperty("notes", "server " + uid);
        assertEquals(200, api.request("PUT", "/operation-tasks/" + id, srv).status);
        store.upsert("operation_tasks", id, store.get("operation_tasks", id), store.seqOf("operation_tasks", id)); // device has not pulled yet
        JsonObject stale = new JsonObject(); stale.addProperty("notes", "stale " + uid);
        eng.queueUpdate("operation_tasks", id, "/operation-tasks/" + id, stale, "stale");
        SyncEngine.Result r3 = eng.sync();
        assertEquals(r3.toString(), 1, r3.conflicts);
        assertEquals("server " + uid, store.get("operation_tasks", id).get("notes").getAsString());
        JsonElement me = api.request("GET", "/auth/me", null).body;
        assertNotNull(me);
    }
}
