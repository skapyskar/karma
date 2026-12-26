package com.karma.app;

import org.junit.Test;
import static com.karma.app.FocusAlarmCoordinator.Result.*;
import static com.karma.app.FocusAlarmCoordinator.Phase.RESERVED;
import static com.karma.app.FocusAlarmCoordinator.Phase.ARMED;
import static com.karma.app.FocusAlarmCoordinator.Phase.CONSUMED;

public final class FocusAlarmCoordinatorTest {
    private static final String A="a".repeat(64), B="b".repeat(64);
    private static final long NOW=1_800_000_000_000L, END=NOW+60_000;
    // Explicit checks also permit the pure JVM probe without an Android SDK.
    private static void check(boolean condition) { if (!condition) throw new AssertionError(); }
    private static final class Fixture implements FocusAlarmCoordinator.Store, FocusAlarmCoordinator.Alarm {
        FocusAlarmCoordinator.Entry state;
        String scope=A, scheduled;
        int deliveries, schedules, cancels, noticesCleared;
        boolean failWrite, failRead, failSchedule, failCancel, permitted=true;
        final Object lock=new Object();
        final FocusAlarmCoordinator core=new FocusAlarmCoordinator(this,this,()->scope,lock);
        @Override public FocusAlarmCoordinator.Entry read(){if(failRead) throw new IllegalStateException();return state;}
        @Override public boolean write(FocusAlarmCoordinator.Entry entry){if(failWrite)return false;state=entry;return true;}
        @Override public void schedule(String token,long deadline){if(failSchedule)throw new IllegalStateException();scheduled=token;schedules++;}
        @Override public void cancel(String token){if(failCancel)throw new IllegalStateException();cancels++;if(token.equals(scheduled))scheduled=null;}
        @Override public void clearNotice(){noticesCleared++;}
        @Override public boolean deliver(){if(!permitted)return false;deliveries++;return true;}
        String arm(){String t=core.reserve(A);check(t!=null);check(core.finish(A,t,END,NOW)==SCHEDULED);return t;}
    }
    @Test public void reservationInvalidatesOldAlarmBeforeTimerChange(){Fixture f=new Fixture();String old=f.arm();f.failCancel=true;String next=f.core.reserve(A);check(next!=null&&!next.equals(old));check(f.state.phase==RESERVED);check(f.core.fire(old,END)==STALE);check(f.deliveries==0);check(f.core.finish(A,next,0,NOW)==CANCELLED);}
    @Test public void duplicateBroadcastIsNotDeliveredTwice(){Fixture f=new Fixture();String t=f.arm();check(f.core.fire(t,END)==DELIVERED);check(f.state.phase==CONSUMED);check(f.core.fire(t,END+1)==STALE);check(f.deliveries==1);}
    @Test public void accountSwitchAndOldReservationAreFenced(){Fixture f=new Fixture();String old=f.arm();f.scope=B;check(f.core.fire(old,END)==STALE);check(f.core.reserve(A)==null);String next=f.core.reserve(B);check(next!=null);check(f.core.finish(A,old,END,NOW)==STALE);check(f.core.finish(B,next,END,NOW)==SCHEDULED);check(f.core.fire(next,END)==DELIVERED);}
    @Test public void onlyOneReservationAcrossInstances() throws Exception {Fixture f=new Fixture();FocusAlarmCoordinator other=new FocusAlarmCoordinator(f,f,()->f.scope,f.lock);String[] tokens=new String[2];Thread a=new Thread(()->tokens[0]=f.core.reserve(A)),b=new Thread(()->tokens[1]=other.reserve(A));a.start();b.start();a.join();b.join();check((tokens[0]==null)!=(tokens[1]==null));check(f.state.phase==RESERVED);}
    @Test public void failedReservationLeavesExistingAlarmAuthoritative(){Fixture f=new Fixture();String t=f.arm();f.failWrite=true;check(f.core.reserve(A)==null);check(t.equals(f.state.token)&&f.state.phase==ARMED);f.failWrite=false;check(f.core.fire(t,END)==DELIVERED);}
    @Test public void failedConsumptionDoesNotDeliver(){Fixture f=new Fixture();String t=f.arm();f.failWrite=true;check(f.core.fire(t,END)==UNCERTAIN);check(f.deliveries==0);f.failWrite=false;check(f.core.fire(t,END)==DELIVERED);}
    @Test public void interruptedSchedulingRequiresExactRepairEvidence(){Fixture f=new Fixture();String t=f.core.reserve(A);f.failSchedule=true;check(f.core.finish(A,t,END,NOW)==UNCERTAIN);check(f.state.phase==ARMED);f.failSchedule=false;check(f.core.repair(A,t,END+1,NOW)==STALE);check(f.core.repair(B,t,END,NOW)==STALE);check(f.core.repair(A,t,END,NOW)==SCHEDULED);check(f.core.fire(t,END)==DELIVERED);check(f.core.repair(A,t,END,NOW)==STALE);}
    @Test public void unknownTransactionStaysReservedUntilFencedRevocation(){Fixture f=new Fixture();String t=f.core.reserve(A);check(f.core.reserve(A)==null);check(f.core.fire(t,END)==STALE);check(f.core.revoke());check(f.state.phase==FocusAlarmCoordinator.Phase.CANCELLED);check(f.core.finish(A,t,END,NOW)==STALE);check(f.core.reserve(A)!=null);}
    @Test public void earlyCallbackRearmsWithoutNotification(){Fixture f=new Fixture();String t=f.arm();check(f.core.fire(t,NOW)==SCHEDULED);check(f.schedules==2&&f.deliveries==0);check(f.core.fire(t,END)==DELIVERED);}
    @Test public void lateAndDeniedDeliveryAreConsumedWithoutReplay(){Fixture f=new Fixture();String t=f.arm();check(f.core.fire(t,END+FocusAlarmCoordinator.MAX_LATE_MS+1)==SUPPRESSED);check(f.core.fire(t,END)==STALE);String u=f.arm();f.permitted=false;check(f.core.fire(u,END)==SUPPRESSED);f.permitted=true;check(f.core.fire(u,END+1)==STALE);check(f.deliveries==0);}
    @Test public void invalidEvidenceAndCorruptStorageFailClosed(){Fixture f=new Fixture();String t=f.core.reserve(A);check(f.core.finish(A,t,NOW+FocusAlarmCoordinator.MAX_FUTURE_MS+1,NOW)==UNCERTAIN);check(f.core.finish(A,"bad",END,NOW)==STALE);f.failRead=true;check(f.core.reserve(A)==null);check(f.core.fire(t,END)==UNCERTAIN);check(f.deliveries==0);}
    @Test public void restartPreservesConsumedState(){Fixture f=new Fixture();String t=f.arm();check(f.core.fire(t,END)==DELIVERED);FocusAlarmCoordinator after=new FocusAlarmCoordinator(f,f,()->f.scope,f.lock);check(after.fire(t,END)==STALE);check(f.deliveries==1);}
    @Test public void liveReservationCannotBeRecoveredByAnotherInstance(){Fixture f=new Fixture();String t=f.core.reserve(A);FocusAlarmCoordinator same=new FocusAlarmCoordinator(f,f,()->f.scope,f.lock);check(same.recoverOrphan(A)==null);check(t.equals(f.state.token));}
    @Test public void newProcessCanReplaceOnlyItsOwnScopeOrphan(){Fixture f=new Fixture();String old=f.core.reserve(A);FocusAlarmCoordinator restarted=new FocusAlarmCoordinator(f,f,()->f.scope,f.lock,java.util.UUID.randomUUID().toString());check(restarted.recoverOrphan(B)==null);String next=restarted.recoverOrphan(A);check(next!=null&&!next.equals(old));check(restarted.finish(A,old,END,NOW)==STALE);check(restarted.recoverOrphan(A)==null);check(restarted.finish(A,next,END,NOW)==SCHEDULED);}
    @Test public void committedIntentCanFinishAcrossProcessRestart(){Fixture f=new Fixture();String old=f.core.reserve(A);FocusAlarmCoordinator restarted=new FocusAlarmCoordinator(f,f,()->f.scope,f.lock,java.util.UUID.randomUUID().toString());check(restarted.finish(A,old,END,NOW)==SCHEDULED);check(restarted.recoverOrphan(A)==null);}
    @Test public void consumedOrUnknownOwnerCannotBeRecovered(){Fixture f=new Fixture();String t=f.arm();check(f.core.fire(t,END)==DELIVERED);FocusAlarmCoordinator restarted=new FocusAlarmCoordinator(f,f,()->f.scope,f.lock,java.util.UUID.randomUUID().toString());check(restarted.recoverOrphan(A)==null);f.state=new FocusAlarmCoordinator.Entry(A,t,RESERVED,0);check(restarted.recoverOrphan(A)==null);}
    @Test public void cancellationAcknowledgementIsIdempotent(){Fixture f=new Fixture();String t=f.core.reserve(A);check(f.core.finish(A,t,0,NOW)==CANCELLED);check(f.core.finish(A,t,0,NOW)==CANCELLED);check(f.core.finish(A,t,END,NOW)==STALE);}
    @Test public void failedOrphanReplacementLeavesOldReservation(){Fixture f=new Fixture();String old=f.core.reserve(A);FocusAlarmCoordinator restarted=new FocusAlarmCoordinator(f,f,()->f.scope,f.lock,java.util.UUID.randomUUID().toString());f.failWrite=true;check(restarted.recoverOrphan(A)==null);check(old.equals(f.state.token));}
}
