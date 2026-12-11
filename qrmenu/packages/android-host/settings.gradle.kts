// IronicXsoft QR Menu - Version A host (Kotlin + Ktor inside an Android app)
//   :server  the whole HTTP/WebSocket server, plain Kotlin/JVM (same API contract as server-node)
//   :jvm     runs :server on a PC (tests, CI contract tests, local development)
//   :app     the Android host app (foreground service, Bluetooth printing, backups)
// Build only the JVM parts (no Android SDK needed):  ./gradlew -PjvmOnly=true :jvm:test
pluginManagement {
    repositories {
        gradlePluginPortal()
        mavenCentral()
        google()
    }
}
dependencyResolutionManagement {
    repositories {
        mavenCentral()
        google()
    }
}
rootProject.name = "qrmenu-android-host"
include(":server", ":jvm")
if (providers.gradleProperty("jvmOnly").orNull != "true") include(":app")
// local compile check of the app code without the Android SDK (see appcheck/build.gradle.kts)
if (providers.gradleProperty("appCheck").orNull == "true") include(":appcheck")
