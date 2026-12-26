package com.karma.app;

import org.junit.Test;
import static org.junit.Assert.*;

public class NovaBackgroundTextPolicyTest {
    @Test public void followupRequiresExplicitPrefix() {
        assertEquals("How does it work?", NovaBackgroundTextPolicy.followup("follow up: How does it work?"));
        assertEquals("why", NovaBackgroundTextPolicy.followup("Follow-up why"));
        assertEquals("", NovaBackgroundTextPolicy.followup("follow up"));
        assertNull(NovaBackgroundTextPolicy.followup("Explain follow up questions"));
    }
    @Test public void onlyExplicitOnlineQuestionsAreAdmitted() {
        assertEquals("Explain Redis", NovaBackgroundTextPolicy.question("Ask AI Explain Redis"));
        assertEquals("Explain Redis", NovaBackgroundTextPolicy.question("ASK ONLINE AI:Explain Redis"));
        assertEquals("What is Kafka?", NovaBackgroundTextPolicy.question("ask A I, What is Kafka?"));
        for (String text : new String[] {null, "Ask AI", "ask AI: ", "Ask Aisha a question", "Explain Redis", "Delete my tasks", "Recite", "Show my tasks", "Create a task called X", "please ask AI question", "Ask AI " + "x".repeat(4000)}) {
            assertNull(text, NovaBackgroundTextPolicy.question(text));
        }
    }
    @Test public void reviewPrefixPreservesOriginalInstruction() {
        assertEquals("change the name of DSA to Algorithms", NovaBackgroundTextPolicy.reviewQuestion("Review action: change the name of DSA to Algorithms"));
        assertEquals("postpone DSA until tomorrow", NovaBackgroundTextPolicy.reviewQuestion("REVIEW ACTION postpone DSA until tomorrow"));
        for (String text : new String[] {null, "review action", "review action:", "Ask AI change DSA", "explain review action", "review action " + "x".repeat(4000)}) {
            String result = NovaBackgroundTextPolicy.reviewQuestion(text);
            assertTrue(result == null || result.isEmpty());
        }
    }
    @Test public void generalQuestionFallbackIsNarrow() {
        for (String text : new String[] {"Explain Redis", "What is Kafka?", "How does a compiler work?", "Tell me about Java"}) assertEquals(text, NovaBackgroundTextPolicy.naturalQuestion(text));
        for (String text : new String[] {null, "Complete task Reading", "Delete tasks", "What are my tasks", "How do I complete a habit?", "Recite", "Show my tasks", "Ask AI explain Redis", "Explain my calendar"}) assertNull(text, NovaBackgroundTextPolicy.naturalQuestion(text));
    }
}
