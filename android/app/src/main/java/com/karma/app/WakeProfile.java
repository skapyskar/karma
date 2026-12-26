package com.karma.app;

/** Device-local wake phrase selection; only reviewed packaged profiles are accepted. */
final class WakeProfile {
    static final String DEFAULT_PHRASE = "kivo";
    static final String DEFAULT_SENSITIVITY = "balanced";
    private static final java.util.List<String> PHRASES = java.util.Arrays.asList("kivo", "zuno", "nova", "taviko", "mavelo", "taviro", "paviko", "zavelo", "kavuno", "raviko", "temaro", "naviko", "maviko", "tavuno", "kevano");
    final String phrase;
    final String sensitivity;

    private WakeProfile(String phrase, String sensitivity) {
        this.phrase = phrase;
        this.sensitivity = sensitivity;
    }

    static WakeProfile create(String phrase, String sensitivity) {
        if (!PHRASES.contains(phrase)) return null;
        if (!("balanced".equals(sensitivity) || "high".equals(sensitivity) || "conservative".equals(sensitivity))) return null;
        return new WakeProfile(phrase, sensitivity);
    }

    static WakeProfile defaults() { return create(DEFAULT_PHRASE, DEFAULT_SENSITIVITY); }

    String spokenPhrase() {
        return "Hey " + Character.toUpperCase(phrase.charAt(0)) + phrase.substring(1);
    }

    String keywordAsset() { return "nova-kws/keywords-" + phrase + "-" + sensitivity + ".txt"; }
}
