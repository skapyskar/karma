package com.karma.app;

/** Short deterministic-purpose, locally varied control announcements. No chat entries. */
final class NovaVoicePrompt {
    private NovaVoicePrompt() {}
    static String choose(String kind) {
        String[] choices = switch (kind == null ? "listen" : kind) {
            case "sorry" -> new String[]{"You wanted to say something?", "Of course. Go ahead.", "Yes, what would you like to add?"};
            case "stop" -> new String[]{"Listening is off.", "Conversation ended. Call me again when you need me.", "All right, I will wait for your next call."};
            case "followup" -> new String[]{"Anything else?", "Go ahead.", "What else can I help with?"};
            case "answer" -> new String[]{"Your reply is ready.", "I have an answer for you.", "You can view my reply now."};
            default -> new String[]{"Yes, what can I help you with?", "I am here. How can I help?", "Go ahead. What do you need?"};
        };
        return choices[java.util.concurrent.ThreadLocalRandom.current().nextInt(choices.length)];
    }
}
