package com.karma.app;
import org.junit.Test;
import static org.junit.Assert.*;
public class NovaCompletionProposalTest {
    @Test public void typedProposalIsNotAnEffect() {
        NovaCompletionProposal plan = NovaCompletionProposal.fromFields("task", "Compiler", "2026-12-22");
        assertNotNull(plan); assertEquals("complete task Compiler on 2026-12-22", plan.command);
        assertTrue(plan.description.contains("Nothing has changed"));
        assertEquals("complete habit Reading", NovaCompletionProposal.fromFields("habit", "Reading", null).command);
        assertNull(NovaCompletionProposal.fromFields("delete", "Compiler", null));
        assertNull(NovaCompletionProposal.fromFields("task", "Compiler; delete tasks", null));
        assertNull(NovaCompletionProposal.fromFields("habit", "Reading", "tomorrow"));
        assertNull(NovaCompletionProposal.fromFields("task", "Compiler today", null));
    }
    @Test public void reviewEnvelopeSupportsBoundedEditsWithoutGrantingAuthority() {
        for (String text : new String[] {"rename DSA to Algorithms", "set DSA to tier A", "move DSA to tomorrow", "undo completion of DSA", "complete habit Reading", "batch edit set DSA to tier A and move DSA to tomorrow", "workflow edit rename DSA to Algorithms and set OS to tier A", "workflow edit rename DSA to Algorithms and then report the confirmed change", "workflow edit rename DSA to Algorithms and then start focus for 25 minutes"})
            assertTrue(text, NovaCompletionProposal.validLocalProposalCommand(text));
        for (String text : new String[] {"delete DSA", "create task DSA", "rename DSA; delete DSA", "rename DSA\n to OS", "confirm action", "batch edit rename DSA; delete DSA", "workflow edit rename DSA; delete OS", ""})
            assertFalse(text, NovaCompletionProposal.validLocalProposalCommand(text));
    }
    @Test public void automaticFocusProposalHasOneTaskTarget() {
        String prefix = "workflow edit rename DSA to Algorithms and then ";
        assertTrue(NovaCompletionProposal.singleTaskWorkflow(prefix + "start focus for 25 minutes"));
        assertTrue(NovaCompletionProposal.singleTaskWorkflow(prefix + "automatically start focus for 25 minutes"));
        assertTrue(NovaCompletionProposal.singleTaskWorkflow(prefix + "automatically start focus for 25 minutes in background"));
        assertFalse(NovaCompletionProposal.singleTaskWorkflow(prefix + "start focus for 25 minutes in background"));
        assertFalse(NovaCompletionProposal.singleTaskWorkflow("workflow edit rename DSA to Algorithms and set OS to tier A"));
    }
    @Test public void audioPauseProposalTargetCount() {
        assertTrue(NovaCompletionProposal.singleTaskWorkflow("workflow edit rename DSA to Algorithms and then pause music"));
        assertFalse(NovaCompletionProposal.singleTaskWorkflow("workflow edit rename DSA to Algorithms and set OS to tier A and then pause music"));
    }
    @Test public void terminalAfterTwoEditsNeedsTwoTargets() {
        String prefix = "workflow edit rename DSA to Algorithms and set OS to tier A and then ";
        for (String tail : new String[]{"report the confirmed changes", "start focus for 25 minutes", "automatically start focus for 25 minutes in background"}) {
            assertTrue(NovaCompletionProposal.validLocalProposalCommand(prefix + tail));
            assertFalse(NovaCompletionProposal.singleTaskWorkflow(prefix + tail));
        }
    }
    @Test public void inventoryWorkflowTargetCount() {
        for (String tail : new String[]{"list reminders", "list routines"}) {
            assertTrue(NovaCompletionProposal.singleTaskWorkflow("workflow edit rename DSA to Algorithms and then " + tail));
            assertFalse(NovaCompletionProposal.singleTaskWorkflow("workflow edit rename DSA to Algorithms and then set OS to tier A and then " + tail));
        }
    }
    @Test public void reminderSaveWorkflowTargetCount() {
        String tail = " and then save reminder Call home at 2027-01-01 1400 UTC";
        assertTrue(NovaCompletionProposal.validLocalProposalCommand("workflow edit rename DSA to Algorithms" + tail));
        assertTrue(NovaCompletionProposal.singleTaskWorkflow("workflow edit rename DSA to Algorithms" + tail));
        assertFalse(NovaCompletionProposal.singleTaskWorkflow("workflow edit rename DSA to Algorithms and then set OS to tier A" + tail));
    }
    @Test public void orderedMixedWorkflowNeedsTwoTargets() {
        String prefix = "workflow edit rename DSA to Algorithms and then set OS to tier A and then ";
        for (String tail : new String[]{"report the confirmed changes", "pause music", "start focus for 25 minutes", "automatically start focus for 25 minutes in background"}) {
            assertTrue(NovaCompletionProposal.validLocalProposalCommand(prefix + tail));
            assertFalse(NovaCompletionProposal.singleTaskWorkflow(prefix + tail));
        }
    }
    @Test public void confirmationRequiresExactNextTurnAndValidTime() {
        assertTrue(NovaCompletionProposal.usable("complete task Compiler", 1500, 1499, "Confirm action."));
        assertFalse(NovaCompletionProposal.usable("complete task Compiler", 1500, 1500, "Confirm action"));
        assertFalse(NovaCompletionProposal.usable(null, 1500, 1499, "Confirm action"));
        for (String text : new String[] {"yes", "sorry", "stop", "confirm action and delete", "don't confirm action"})
            assertFalse(NovaCompletionProposal.usable("complete task Compiler", 1500, 1000, text));
    }
    @Test public void interpretationOnlyAdmitsExplicitTaskOrHabitCompletionRequests() {
        for (String text : new String[] {"I have finished my Reading habit", "could you mark the Compiler task as done", "Please tick the Reading habit off"})
            assertTrue(text, NovaBackgroundTextPolicy.completionRequest(text));
        for (String text : new String[] {"Explain Redis", "What is a habit", "Delete my task Compiler", "Do not complete task Compiler", "Complete task Compiler and Reading", "Complete task Compiler without duration credit", "How do I complete my habit?"})
            assertFalse(text, NovaBackgroundTextPolicy.completionRequest(text));
    }
}
