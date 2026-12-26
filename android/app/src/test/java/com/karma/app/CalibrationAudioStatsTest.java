package com.karma.app;
import org.junit.Test;
import static org.junit.Assert.*;
public class CalibrationAudioStatsTest {
    @Test public void emptyAndSilentFramesStayFinite() {
        CalibrationAudioStats stats = new CalibrationAudioStats();
        assertEquals(0, stats.snapshot().audioMs);
        stats.add(new short[1600],1600);
        assertEquals(100, stats.snapshot().audioMs);
        assertEquals(-90,stats.snapshot().rmsDbfs,0.01);
        assertEquals(0,stats.snapshot().clippedPercent,0.01);
    }
    @Test public void measuresBothSignedExtremesAndAccumulates() {
        CalibrationAudioStats stats = new CalibrationAudioStats();
        stats.add(new short[]{Short.MIN_VALUE,Short.MAX_VALUE,0,0},4);
        assertEquals(0,stats.snapshot().peakDbfs,0.01);
        assertEquals(50,stats.snapshot().clippedPercent,0.01);
        assertEquals(-3.01,stats.snapshot().rmsDbfs,0.01);
        stats.add(new short[4],4);
        assertEquals(25,stats.snapshot().clippedPercent,0.01);
        assertEquals(-90,stats.snapshot().frameDbfs,0.01);
    }
}
