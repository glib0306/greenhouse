package com.greenhouse.iims.field.core;

/** A server answer that stops a sync (signed out, device revoked, protocol error). */
public final class ApiException extends Exception {
    public final int status;
    public ApiException(int status, String message) { super(message); this.status = status; }
    /** The sign-in expired or the password changed: sign in again (the outbox is kept). */
    public boolean needsSignIn() { return status == 401; }
    /** An administrator revoked this device. */
    public boolean revoked() { return status == 403; }
}
