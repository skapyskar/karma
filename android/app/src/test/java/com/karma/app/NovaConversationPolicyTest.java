package com.karma.app;
import org.junit.Test;
import static org.junit.Assert.*;
public final class NovaConversationPolicyTest {
    @Test public void continuesOnlyTerminalSuccessWhenEnabled() {
        for (String status : new String[]{"completed", "recited", "online_status"}) assertTrue(NovaConversationPolicy.mayContinue(status,true,1,1000));
        for (String status : new String[]{"cancelled", "timeout", "unsupported", "recite_failed", "authorization_denied", "conversation_ended"}) assertFalse(NovaConversationPolicy.mayContinue(status,true,1,1000));
        assertFalse(NovaConversationPolicy.mayContinue("completed",false,1,1000));
    }
    @Test public void boundedSessionNeverContinuesPastLimit() {
        assertTrue(NovaConversationPolicy.mayContinue("completed",true,7,299999));
        assertFalse(NovaConversationPolicy.mayContinue("completed",true,8,299999));
        assertFalse(NovaConversationPolicy.mayContinue("completed",true,1,300000));
        assertFalse(NovaConversationPolicy.mayContinue("completed",true,1,-1));
    }
    @Test public void stopCommandMustBeExactAndSilenceIsQuiet() {
        assertTrue(NovaConversationPolicy.stopCommand(" End conversation! "));
        assertTrue(NovaConversationPolicy.stopCommand(" Stop! "));
        assertFalse(NovaConversationPolicy.stopCommand("stop the timer"));
        assertTrue(NovaConversationPolicy.stopCommand("STOP   LISTENING"));
        assertFalse(NovaConversationPolicy.stopCommand("create a task called stop listening"));
        assertFalse(NovaConversationPolicy.stopCommand("sorry"));
        assertTrue(NovaConversationPolicy.quietEnd("no-speech"));
        assertFalse(NovaConversationPolicy.quietEnd("Microphone permission denied"));
    }
    @Test public void onlyRecognizedRejectionsAreSavedAndCanContinue() {
        for (String status : new String[] {"unsupported", "command_failed", "authorization_network", "online_unavailable"}) assertTrue(NovaConversationPolicy.shouldSaveRejection(status));
        for (String status : new String[] {"duplicate", "journal_invalid", "timeout", "recite_complete", "status_complete", "create_complete", "binding_mismatch"}) assertFalse(NovaConversationPolicy.shouldSaveRejection(status));
        assertTrue(NovaConversationPolicy.mayContinue("clarification", true, 1, 1000));
        assertFalse(NovaConversationPolicy.mayContinue("clarification", false, 1, 1000));
    }
}
