package com.ironicxsoft.qrmenu.jvm

import com.ironicxsoft.qrmenu.server.Backup
import com.ironicxsoft.qrmenu.server.DirWebFiles
import com.ironicxsoft.qrmenu.server.QrMenuServer
import com.ironicxsoft.qrmenu.server.ServerConfig
import java.io.File
import java.util.concurrent.CountDownLatch

/**
 * Runs the Android host's server on a PC, for the contract tests and CI:
 *
 *   QRMENU_DATA_DIR=/tmp/qr QRMENU_PORT=8095 QRMENU_TEST_API=1 ./gradlew -PjvmOnly=true :jvm:run
 *
 * Environment: QRMENU_DATA_DIR, QRMENU_PORT (0 = any free port), QRMENU_HOST, QRMENU_WEB_DIR
 * (packages/web/dist), QRMENU_FONTS_DIR, QRMENU_TEST_API=1, QRMENU_PORT_FILE (the port is
 * written there once the server listens).
 */
fun main() {
    val env = System.getenv()
    val dataDir = File(env["QRMENU_DATA_DIR"] ?: "qrmenu-data").absoluteFile
    val fonts = env["QRMENU_FONTS_DIR"]?.let { File(it) }
    val config = ServerConfig(
        dataDir = dataDir,
        host = env["QRMENU_HOST"] ?: "0.0.0.0",
        port = env["QRMENU_PORT"]?.toIntOrNull() ?: 8080,
        web = env["QRMENU_WEB_DIR"]?.takeIf { it.isNotEmpty() }?.let { DirWebFiles(File(it)) },
        testApi = env["QRMENU_TEST_API"] == "1",
        logger = env["QRMENU_QUIET"] != "1",
        version = env["QRMENU_VERSION"] ?: "0.1.0",
        fontsDir = fonts,
    )
    Backup.hostName = "jvm"
    val server = QrMenuServer(config, JvmPlatform(fonts))
    val port = server.start()
    env["QRMENU_PORT_FILE"]?.let { File(it).writeText("$port\n") }
    println("[qrmenu] Kotlin host listening on http://${config.host}:$port (data: $dataDir, test API: ${config.testApi})")
    val done = CountDownLatch(1)
    Runtime.getRuntime().addShutdownHook(
        Thread {
            server.close()
            done.countDown()
        },
    )
    done.await()
}
