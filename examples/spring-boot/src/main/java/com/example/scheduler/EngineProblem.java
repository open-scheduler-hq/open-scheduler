package com.example.scheduler;

/**
 * The engine refused a call: its status and the problem's {@code code} (RFC 9457, with Open Scheduler's {@code code}
 * member), such as 403 {@code permission.denied} or 409 {@code external_id.taken}.
 */
public class EngineProblem extends RuntimeException {

    private static final long serialVersionUID = 1L;

    private final int status;
    private final String code;

    public EngineProblem(String method, String path, int status, String code, String detail) {
        super(method + " " + path + " → " + status + " " + code + (detail.isEmpty() ? "" : ": " + detail));
        this.status = status;
        this.code = code;
    }

    public int status() {
        return status;
    }

    public String code() {
        return code;
    }
}
