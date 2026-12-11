import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("org.jetbrains.kotlin.jvm")
    `java-library`
}

java {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
}
kotlin {
    compilerOptions { jvmTarget.set(JvmTarget.JVM_17) }
}

val ktorVersion: String by project
val serializationVersion: String by project
val sqliteJdbcVersion: String by project
val zxingVersion: String by project

dependencies {
    api("io.ktor:ktor-server-core:$ktorVersion")
    api("io.ktor:ktor-server-cio:$ktorVersion")
    api("io.ktor:ktor-server-websockets:$ktorVersion")
    api("org.jetbrains.kotlinx:kotlinx-serialization-json:$serializationVersion")
    // classes only: the PC runner adds the desktop natives, the Android app its own .so files
    api("org.xerial:sqlite-jdbc:$sqliteJdbcVersion:without-natives")
    implementation("com.google.zxing:core:$zxingVersion")
}
