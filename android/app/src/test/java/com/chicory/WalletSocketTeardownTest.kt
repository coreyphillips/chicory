package com.chicory

import com.asterinet.react.tcpsocket.TcpEventListener
import com.asterinet.react.tcpsocket.TcpSocketServer
import com.asterinet.react.tcpsocket.TcpSocketModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReadableMap
import java.net.InetAddress
import java.net.ServerSocket
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.mockito.Mockito.*

class WalletSocketTeardownTest {
    @Test fun walletRetirementCanClearSocketsDuringDequeuedClientAndServerCloses() {
        val entered = CountDownLatch(2)
        val resume = CompletableFuture<Unit>()
        val sockets = object : ConcurrentHashMap<Int, Any>() {
            override fun get(key: Int): Any? {
                entered.countDown()
                resume.join()
                return super.get(key)
            }
        }
        sockets[1] = mock(Class.forName("com.asterinet.react.tcpsocket.TcpSocketClient"))
        sockets[2] = mock(TcpSocketServer::class.java)
        val module = TcpSocketModule(mock(ReactApplicationContext::class.java))
        val type = TcpSocketModule::class.java
        type.getDeclaredField("socketMap").apply { isAccessible = true }.set(module, sockets)
        val pool = type.getDeclaredField("executorService").apply { isAccessible = true }.get(module) as ThreadPoolExecutor
        val errors = CopyOnWriteArrayList<Throwable>()
        val threads = CopyOnWriteArrayList<Thread>()
        pool.setThreadFactory { work ->
            Thread(work).also { worker ->
                worker.setUncaughtExceptionHandler { _, cause -> errors.add(cause) }
                threads.add(worker)
            }
        }
        try {
            module.end(1)
            module.close(2)
            assertTrue("Both workers reached their socket lookup", entered.await(5, TimeUnit.SECONDS))
            module.invalidate()
            assertTrue(sockets.isEmpty())
            resume.complete(Unit)
            for (worker in threads) {
                worker.join(5000)
                assertFalse(worker.isAlive)
            }
            assertEquals(emptyList<Throwable>(), errors)
            val options = mock(ReadableMap::class.java)
            module.connect(3, "127.0.0.1", 1, options)
            module.listen(4, options)
            module.end(3)
            module.destroy(3)
            module.close(4)
        } finally {
            resume.complete(Unit)
            module.invalidate()
        }
    }

    @Test fun submittingASocketOperationAcrossShutdownReturnsWithoutStartingIt() {
        val entered = CountDownLatch(1)
        val resume = CompletableFuture<Unit>()
        val pool = object : ThreadPoolExecutor(1, 1, 0, TimeUnit.SECONDS, LinkedBlockingQueue()) {
            override fun execute(command: Runnable) {
                entered.countDown()
                resume.join()
                super.execute(command)
            }
        }
        val module = TcpSocketModule(mock(ReactApplicationContext::class.java))
        TcpSocketModule::class.java.getDeclaredField("executorService").apply { isAccessible = true }.set(module, pool)
        try {
            val caller = CompletableFuture.runAsync { module.end(1) }
            assertTrue(entered.await(5, TimeUnit.SECONDS))
            module.invalidate()
            resume.complete(Unit)
            caller.get(5, TimeUnit.SECONDS)
            assertEquals(0L, pool.completedTaskCount)
        } finally {
            resume.complete(Unit)
            module.invalidate()
        }
    }

    @Test fun invalidLiveSocketIdsReportAnErrorToTheirOwnRuntime() {
        mockConstruction(TcpEventListener::class.java).use { events ->
            val wallet = TcpSocketModule(mock(ReactApplicationContext::class.java))
            wallet.initialize()
            try {
                wallet.end(86)
                wallet.close(87)
                val errors = org.mockito.ArgumentCaptor.forClass(Exception::class.java)
                val listener = events.constructed().single()
                verify(listener, timeout(5000)).onError(eq(86), errors.capture())
                verify(listener, timeout(5000)).onError(eq(87), errors.capture())
                assertEquals(listOf("No socket with id 86", "No server socket with id 87"), errors.allValues.map { it.message })
            } finally {
                wallet.invalidate()
            }
        }
    }

    @Test fun invalidatingTheWalletDisconnectsOnlyItsOwnConnections() {
        val host = "127.0.0.1"
        val address = InetAddress.getByName(host)
        val options = mock(ReadableMap::class.java)
        mockConstruction(TcpEventListener::class.java).use { events ->
            val wallet = TcpSocketModule(mock(ReactApplicationContext::class.java))
            val app = TcpSocketModule(mock(ReactApplicationContext::class.java))
            wallet.initialize()
            app.initialize()
            try {
                ServerSocket(0, 2, address).use { listener ->
                    listener.soTimeout = 5000
                    wallet.connect(1, host, listener.localPort, options)
                    listener.accept().use { walletPeer ->
                        app.connect(1, host, listener.localPort, options)
                        listener.accept().use { appPeer ->
                            wallet.invalidate()
                            walletPeer.soTimeout = 5000
                            assertEquals(-1, walletPeer.getInputStream().read())
                            appPeer.getOutputStream().write(42)
                            verify(events.constructed()[1], timeout(5000)).onData(1, byteArrayOf(42))
                        }
                    }
                }
            } finally {
                wallet.invalidate()
                app.invalidate()
            }
        }
    }
}
