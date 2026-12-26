package com.karma.app;

import java.net.URI;
import java.util.Locale;

/** Allows cleartext API access only to loopback in debuggable builds. */
final class KarmaApiOriginPolicy {
    private KarmaApiOriginPolicy() {}

    /** Only canonical API route paths enter the queue classifier. Encoded query values
     * remain unrestricted; route segments in the mobile API are ASCII identifiers. */
    static URI resolveTarget(String originValue, String path, boolean debuggable) {
        if (originValue == null || path == null || !path.startsWith("/api/")) return null;
        try {
            URI origin = URI.create(originValue);
            URI relative = URI.create(path);
            if (!isAllowed(origin, debuggable) || relative.isAbsolute() || relative.getRawAuthority() != null ||
                relative.getRawFragment() != null || !relative.getRawPath().matches("/api/[A-Za-z0-9_./-]+") ||
                relative.getRawPath().contains("//")) return null;
            for (String segment : relative.getRawPath().split("/")) {
                if (".".equals(segment) || "..".equals(segment)) return null;
            }
            URI target = origin.resolve(relative).normalize();
            if (!origin.getAuthority().equals(target.getAuthority()) || !origin.getScheme().equals(target.getScheme()) ||
                !target.getRawPath().equals(relative.getRawPath())) return null;
            return target;
        } catch (IllegalArgumentException error) { return null; }
    }

    static boolean isAllowed(URI origin, boolean debuggable) {
        if (origin == null || origin.getHost() == null || origin.getAuthority() == null ||
            origin.getUserInfo() != null || origin.getQuery() != null || origin.getFragment() != null) return false;

        if ("https".equalsIgnoreCase(origin.getScheme())) return true;
        if (!debuggable || !"http".equalsIgnoreCase(origin.getScheme())) return false;

        String host = origin.getHost().toLowerCase(Locale.ROOT);
        return "localhost".equals(host) || "127.0.0.1".equals(host);
    }
}
