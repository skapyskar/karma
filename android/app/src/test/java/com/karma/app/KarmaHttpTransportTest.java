package com.karma.app;

import org.junit.Test;
import static org.junit.Assert.*;
import okhttp3.Call;
import okhttp3.Request;
import java.net.ServerSocket;
import java.net.Socket;
import java.io.IOException;
import java.util.concurrent.*;

public class KarmaHttpTransportTest {
    @Test(timeout=10000) public void totalDeadlineBoundsAStalledResponse() throws Exception {
        try (ServerSocket server=new ServerSocket(0)) {
            ExecutorService executor=Executors.newSingleThreadExecutor();
            CountDownLatch release=new CountDownLatch(1);
            try {
                executor.submit(()->{try(Socket socket=server.accept()){release.await();} return null;});
                Call call=KarmaHttpTransport.newCall(new Request.Builder().url("http://127.0.0.1:"+server.getLocalPort()+"/").build(),300);
                long start=System.nanoTime();
                try {call.execute().close();fail("stalled response should time out");} catch(IOException expected) { }
                assertTrue(TimeUnit.NANOSECONDS.toMillis(System.nanoTime()-start)<3000);
            } finally {release.countDown();executor.shutdownNow();}
        }
    }
    @Test(timeout=10000) public void cancellationReleasesBlockedReadAndWritesAreOneShot() throws Exception {
        assertTrue(KarmaHttpTransport.oneShotBody(new byte[]{1}).isOneShot());
        try(ServerSocket server=new ServerSocket(0)) {
            ExecutorService executor=Executors.newFixedThreadPool(2);
            CountDownLatch accepted=new CountDownLatch(1),release=new CountDownLatch(1);
            try {
                executor.submit(()->{try(Socket socket=server.accept()){accepted.countDown();release.await();} return null;});
                Call call=KarmaHttpTransport.newCall(new Request.Builder().url("http://127.0.0.1:"+server.getLocalPort()+"/").build(),30_000);
                Future<Boolean> result=executor.submit(()->{try{call.execute().close();return false;}catch(IOException expected){return true;}});
                assertTrue(accepted.await(3,TimeUnit.SECONDS));call.cancel();assertTrue(result.get(3,TimeUnit.SECONDS));
            }finally{release.countDown();executor.shutdownNow();}
        }
    }
}
