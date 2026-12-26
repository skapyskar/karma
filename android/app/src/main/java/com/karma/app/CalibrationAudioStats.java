package com.karma.app;

/** Scalar measurements only. PCM is neither retained nor copied. */
final class CalibrationAudioStats {
    private long samples, clipped;
    private double energy;
    private int peak;
    private double frameDbfs = -90;
    synchronized void add(short[] buffer, int count) {
        if (count <= 0 || count > buffer.length) return;
        double sum = 0;
        for (int i = 0; i < count; i++) {
            int magnitude = Math.abs((int) buffer[i]);
            peak = Math.max(peak, magnitude);
            if (magnitude >= 32760) clipped++;
            double normalized = magnitude / 32768.0;
            sum += normalized * normalized;
        }
        samples += count;
        energy += sum;
        frameDbfs = db(Math.sqrt(sum / count));
    }
    private static double db(double value) {
        return Math.max(-90, 20 * Math.log10(Math.max(value, 0.000001)));
    }
    static final class Snapshot {
        final long audioMs;
        final double rmsDbfs, peakDbfs, clippedPercent, frameDbfs;
        Snapshot(long audioMs, double rmsDbfs, double peakDbfs, double clippedPercent, double frameDbfs) {
            this.audioMs = audioMs; this.rmsDbfs = rmsDbfs; this.peakDbfs = peakDbfs;
            this.clippedPercent = clippedPercent; this.frameDbfs = frameDbfs;
        }
    }
    synchronized Snapshot snapshot() {
        return new Snapshot(samples * 1000 / 16000, db(samples == 0 ? 0 : Math.sqrt(energy / samples)),
            db(peak / 32768.0), samples == 0 ? 0 : 100.0 * clipped / samples, frameDbfs);
    }
}
